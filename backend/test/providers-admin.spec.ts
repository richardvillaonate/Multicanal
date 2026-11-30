import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import {
  TestApp,
  accept,
  activateProvider,
  agentToken,
  apiWith,
  createAgent,
  createProvider,
  createTestApp,
  hangup,
  inboundCall,
  resetData,
} from './helpers';

const URL_BASE = 'https://ecomfy.example';
const SECRET = 'super-secreto-12345678';

describe('Gestión de proveedores telefónicos desde el administrador', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const twilioBody = (over: Record<string, string> = {}) => ({
    type: 'twilio',
    name: 'Twilio producción',
    config: { publicBaseUrl: URL_BASE, accountSid: 'ACabc123', authToken: SECRET, ...over },
  });
  const list = async () => (await t.api.get('/api/providers').expect(200)).body as any[];

  describe('catálogo de tipos y listado', () => {
    it('al arrancar solo existe «Simulado», activo, y los tipos describen sus campos', async () => {
      const providers = await list();
      expect(providers).toHaveLength(1);
      expect(providers[0]).toMatchObject({ slug: 'simulated', type: 'simulated', active: true, system: true, ready: true });

      const types = (await t.api.get('/api/providers/types').expect(200)).body as any[];
      expect(types.map((x) => x.type).sort()).toEqual(['simulated', 'telnyx', 'twilio']);
      const twilio = types.find((x) => x.type === 'twilio');
      expect(twilio.fields.map((f: any) => f.key)).toEqual(['publicBaseUrl', 'accountSid', 'authToken', 'apiBase']);
      expect(twilio.fields.find((f: any) => f.key === 'authToken')).toMatchObject({ secret: true, required: true });
      expect(twilio.requiresAgentPhone).toBe(true);
    });
  });

  describe('crear', () => {
    it('crea un proveedor inactivo, con identificador generado a partir del nombre y sus webhooks', async () => {
      const res = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      expect(res.body).toMatchObject({
        slug: 'twilio-produccion',
        type: 'twilio',
        name: 'Twilio producción',
        active: false,
        system: false,
        ready: true,
        missing: [],
      });
      expect(res.body.webhooks).toEqual([
        `${URL_BASE}/api/webhooks/twilio-produccion/voice`,
        `${URL_BASE}/api/webhooks/twilio-produccion/status`,
      ]);
      expect(res.body.config.apiBase).toBe('https://api.twilio.com'); // valor por defecto
    });

    it('permite guardarlo incompleto (borrador) y dice qué le falta', async () => {
      const res = await t.api.post('/api/providers').send({ type: 'telnyx', name: 'Telnyx' }).expect(201);
      expect(res.body.ready).toBe(false);
      expect(res.body.missing).toEqual(['URL pública del backend', 'API Key', 'Clave pública de webhooks']);
    });

    it('permite varias cuentas del mismo tipo, cada una con su identificador', async () => {
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'twilio-a' }).expect(201);
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'twilio-b' }).expect(201);
      expect((await list()).filter((p) => p.type === 'twilio')).toHaveLength(2);
    });

    it('genera identificadores distintos si dos nombres coinciden', async () => {
      const a = await t.api.post('/api/providers').send({ type: 'telnyx', name: 'Telnyx' }).expect(201);
      const b = await t.api.post('/api/providers').send({ type: 'telnyx', name: 'Telnyx' }).expect(201);
      expect(a.body.slug).toBe('telnyx');
      expect(b.body.slug).toBe('telnyx-2');
    });

    it('rechaza identificador repetido, tipo desconocido, campos desconocidos y valores inválidos', async () => {
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'mi-twilio' }).expect(201);
      const dup = await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'mi-twilio' });
      expect(dup.status).toBe(409);
      expect(dup.body.outcome).toBe('SLUG_TAKEN');

      await t.api.post('/api/providers').send({ type: 'vonage', name: 'X' }).expect(400);
      await t.api.post('/api/providers').send({ ...twilioBody(), config: { inventado: 'x' } }).expect(400);
      await t.api.post('/api/providers').send({ ...twilioBody({ publicBaseUrl: 'no-es-url' }) }).expect(400);
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'A_B' }).expect(400);
      await t.api.post('/api/providers').send({ type: 'twilio' }).expect(400); // sin nombre
      await t.api.post('/api/providers').send({ ...twilioBody(), config: { accountSid: 123 } }).expect(400);
    });

    it('quita la barra final de las URL', async () => {
      const res = await t.api.post('/api/providers').send(twilioBody({ publicBaseUrl: `${URL_BASE}///` })).expect(201);
      expect(res.body.config.publicBaseUrl).toBe(URL_BASE);
    });
  });

  describe('credenciales', () => {
    it('nunca se devuelven: la API solo dice si están puestas y una pista de los últimos 4 caracteres', async () => {
      const created = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      expect(created.body.secrets.authToken).toEqual({ set: true, hint: '••••5678' });
      expect(created.body.config.authToken).toBeUndefined();

      const everything = JSON.stringify([created.body, await list(), (await t.api.get(`/api/providers/${created.body.id}`)).body]);
      expect(everything).not.toContain(SECRET);
    });

    it('se guardan cifradas en la base de datos', async () => {
      await t.api.post('/api/providers').send(twilioBody()).expect(201);
      const { rows } = await t.db.query(`SELECT config, secrets FROM telephony_providers WHERE slug = 'twilio-produccion'`);
      expect(JSON.stringify(rows[0])).not.toContain(SECRET);
      expect(rows[0].secrets.authToken.startsWith('v1:')).toBe(true);
      expect(rows[0].config.accountSid).toBe('ACabc123'); // lo no secreto va en claro
    });

    it('cada cifrado es distinto aunque el secreto sea el mismo', async () => {
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'tw-uno' }).expect(201);
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'tw-dos' }).expect(201);
      const { rows } = await t.db.query(`SELECT secrets->>'authToken' AS s FROM telephony_providers WHERE slug IN ('tw-uno','tw-dos')`);
      expect(rows[0].s).not.toBe(rows[1].s);
    });

    it('si no se puede descifrar (cambió la llave), el proveedor aparece incompleto en vez de romper', async () => {
      await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await t.db.query(`UPDATE telephony_providers SET secrets = '{"authToken":"v1:AAAA:BBBB:CCCC"}' WHERE slug = 'twilio-produccion'`);
      const p = (await list()).find((x) => x.slug === 'twilio-produccion');
      expect(p.ready).toBe(false);
      expect(p.problems[0]).toContain('No se pudo descifrar');
    });
  });

  describe('editar', () => {
    it('cambia solo lo que se envía y deja intactas las credenciales si el campo viene vacío', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);

      const res = await t.api
        .patch(`/api/providers/${body.id}`)
        .send({ name: 'Twilio nuevo', config: { accountSid: 'ACnuevo', authToken: '' } })
        .expect(200);

      expect(res.body).toMatchObject({ name: 'Twilio nuevo', slug: 'twilio-produccion' });
      expect(res.body.config.accountSid).toBe('ACnuevo');
      expect(res.body.config.publicBaseUrl).toBe(URL_BASE);
      expect(res.body.secrets.authToken).toEqual({ set: true, hint: '••••5678' }); // el secreto sigue igual
    });

    it('un secreto nuevo reemplaza al anterior', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      const res = await t.api.patch(`/api/providers/${body.id}`).send({ config: { authToken: 'otro-token-9999' } }).expect(200);
      expect(res.body.secrets.authToken.hint).toBe('••••9999');
    });

    it('el identificador y el tipo no se pueden cambiar', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      const res = await t.api.patch(`/api/providers/${body.id}`).send({ name: 'x', slug: 'otro', type: 'telnyx' }).expect(200);
      expect(res.body).toMatchObject({ slug: 'twilio-produccion', type: 'twilio' });
    });

    it('rechaza valores inválidos y proveedores que no existen', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await t.api.patch(`/api/providers/${body.id}`).send({ config: { apiBase: 'ftp://x' } }).expect(400);
      await t.api.patch(`/api/providers/${body.id}`).send({ config: { desconocido: 'x' } }).expect(400);
      await t.api.patch('/api/providers/00000000-0000-4000-8000-000000000000').send({ name: 'x' }).expect(404);
    });

    it('el proveedor activo no puede quedar incompleto al editarlo', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await activateProvider(t, body.id);

      const res = await t.api.patch(`/api/providers/${body.id}`).send({ config: { accountSid: '' } });
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('WOULD_BREAK_ACTIVE');
      expect((await list()).find((p) => p.id === body.id).config.accountSid).toBe('ACabc123'); // no cambió

      await t.api.patch(`/api/providers/${body.id}`).send({ config: { accountSid: 'ACotro' } }).expect(200); // sí si sigue completo
    });

    it('editar el activo surte efecto de inmediato', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await activateProvider(t, body.id);
      await t.api.patch(`/api/providers/${body.id}`).send({ config: { publicBaseUrl: 'https://nuevo.example' } }).expect(200);
      const status = (await t.api.get('/api/integrations/status')).body;
      expect(status.providers.find((p: any) => p.name === 'twilio-produccion').webhooks[0]).toBe(
        'https://nuevo.example/api/webhooks/twilio-produccion/voice',
      );
    });
  });

  describe('activar', () => {
    it('cambia el proveedor activo; el anterior queda inactivo y solo hay uno', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      const res = await t.api.post(`/api/providers/${body.id}/activate`).send({}).expect(200);

      expect(res.body.provider).toMatchObject({ slug: 'twilio-produccion', active: true });
      const providers = await list();
      expect(providers.filter((p) => p.active).map((p) => p.slug)).toEqual(['twilio-produccion']);
      expect((await t.api.get('/api/integrations/status')).body.active).toBe('twilio-produccion');
    });

    it('un proveedor incompleto no se puede activar', async () => {
      const { body } = await t.api.post('/api/providers').send({ type: 'telnyx', name: 'Telnyx' }).expect(201);
      const res = await t.api.post(`/api/providers/${body.id}/activate`).send({});
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('NOT_READY');
      expect(res.body.missing).toContain('API Key');
      expect((await list()).find((p) => p.slug === 'simulated').active).toBe(true);
    });

    it('con llamadas en curso pide confirmación; con force=true lo hace igual', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t); // suena: hay una llamada en curso
      expect(call.status).toBe('RINGING');
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);

      const blocked = await t.api.post(`/api/providers/${body.id}/activate`).send({});
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({ outcome: 'CALLS_IN_PROGRESS', callsInProgress: 1 });
      expect((await list()).find((p) => p.slug === 'simulated').active).toBe(true);

      const forced = await t.api.post(`/api/providers/${body.id}/activate`).send({ force: true }).expect(200);
      expect(forced.body.provider.active).toBe(true);
      expect(forced.body.warnings.callsInProgress).toBe(1);

      // se termina la llamada que quedó en curso
      await accept(t, call.id, a.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);
    });

    it('avisa cuántos agentes no tienen teléfono si el proveedor lo necesita', async () => {
      await createAgent(t);
      await createAgent(t);
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      const res = await t.api.post(`/api/providers/${body.id}/activate`).send({}).expect(200);
      expect(res.body.warnings.agentsWithoutPhone).toBe(2);

      // volver al simulador no exige teléfonos
      const sim = (await list()).find((p) => p.slug === 'simulated');
      const back = await t.api.post(`/api/providers/${sim.id}/activate`).send({}).expect(200);
      expect(back.body.warnings.agentsWithoutPhone).toBe(0);
    });

    it('activar el que ya está activo no cambia nada', async () => {
      const sim = (await list())[0];
      const res = await t.api.post(`/api/providers/${sim.id}/activate`).send({}).expect(200);
      expect(res.body.provider.active).toBe(true);
    });

    it('dos activaciones a la vez dejan exactamente un proveedor activo', async () => {
      const a = await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'tw-a' }).expect(201);
      const b = await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'tw-b' }).expect(201);
      const results = await Promise.all([
        t.api.post(`/api/providers/${a.body.id}/activate`).send({}),
        t.api.post(`/api/providers/${b.body.id}/activate`).send({}),
      ]);
      expect(results.every((r) => [200, 409].includes(r.status))).toBe(true);
      expect((await list()).filter((p) => p.active)).toHaveLength(1);
    });
  });

  describe('eliminar', () => {
    it('elimina un proveedor inactivo', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await t.api.delete(`/api/providers/${body.id}`).expect(204);
      expect((await list()).map((p) => p.slug)).toEqual(['simulated']);
      await t.api.get(`/api/providers/${body.id}`).expect(404);
    });

    it('no elimina el activo ni el Simulado del sistema', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await activateProvider(t, body.id);
      const active = await t.api.delete(`/api/providers/${body.id}`);
      expect(active.status).toBe(409);
      expect(active.body.outcome).toBe('ACTIVE_PROVIDER');

      const sim = (await list()).find((p) => p.slug === 'simulated');
      const system = await t.api.delete(`/api/providers/${sim.id}`);
      expect(system.status).toBe(409);
      expect(system.body.outcome).toBe('SYSTEM_PROVIDER');
    });

    it('el identificador de uno eliminado se puede volver a usar', async () => {
      const { body } = await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'reusable' }).expect(201);
      await t.api.delete(`/api/providers/${body.id}`).expect(204);
      await t.api.post('/api/providers').send({ ...twilioBody(), slug: 'reusable' }).expect(201);
    });
  });

  describe('probar conexión', () => {
    let fake: { url: string; requests: { url: string; auth?: string }[]; status: number; close: () => Promise<void> };

    beforeAll(async () => {
      const requests: { url: string; auth?: string }[] = [];
      const state = { status: 200 };
      const server = http.createServer((req, res) => {
        requests.push({ url: req.url!, auth: req.headers.authorization });
        res.statusCode = state.status;
        res.end('{}');
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      fake = {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        requests,
        get status() { return state.status; },
        set status(v: number) { state.status = v; },
        close: () => new Promise((r) => server.close(() => r())),
      };
    });
    afterAll(() => fake.close());
    beforeEach(() => {
      fake.requests.length = 0;
      fake.status = 200;
    });

    it('Twilio: consulta la cuenta con las credenciales y dice si las aceptó', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody({ apiBase: fake.url })).expect(201);

      const ok = await t.api.post(`/api/providers/${body.id}/test`).send({}).expect(200);
      expect(ok.body).toEqual({ ok: true, message: 'Twilio aceptó las credenciales' });
      expect(fake.requests[0].url).toBe('/2010-04-01/Accounts/ACabc123.json');
      expect(fake.requests[0].auth).toBe(`Basic ${Buffer.from(`ACabc123:${SECRET}`).toString('base64')}`);

      fake.status = 401;
      const bad = await t.api.post(`/api/providers/${body.id}/test`).send({}).expect(200);
      expect(bad.body.ok).toBe(false);
      expect(bad.body.message).toContain('rechazó');
    });

    it('Telnyx: consulta con la API key', async () => {
      const { body } = await t.api
        .post('/api/providers')
        .send({ type: 'telnyx', name: 'Telnyx', config: { publicBaseUrl: URL_BASE, apiKey: 'KEY1', publicKey: 'abc', apiBase: fake.url } })
        .expect(201);
      const ok = await t.api.post(`/api/providers/${body.id}/test`).send({}).expect(200);
      expect(ok.body.ok).toBe(true);
      expect(fake.requests[0].auth).toBe('Bearer KEY1');
    });

    it('un proveedor incompleto o inalcanzable da un resultado claro, no un error', async () => {
      const draft = await t.api.post('/api/providers').send({ type: 'telnyx', name: 'Borrador' }).expect(201);
      const r1 = await t.api.post(`/api/providers/${draft.body.id}/test`).send({}).expect(200);
      expect(r1.body).toMatchObject({ ok: false });
      expect(r1.body.message).toContain('Falta configurar');

      const down = await t.api.post('/api/providers').send(twilioBody({ apiBase: 'http://127.0.0.1:1' })).expect(201);
      const r2 = await t.api.post(`/api/providers/${down.body.id}/test`).send({}).expect(200);
      expect(r2.body.ok).toBe(false);
      expect(r2.body.message).toContain('No se pudo conectar');
    });

    it('el Simulado siempre pasa la prueba', async () => {
      const sim = (await list())[0];
      expect((await t.api.post(`/api/providers/${sim.id}/test`).send({}).expect(200)).body.ok).toBe(true);
    });
  });

  describe('historial de cambios', () => {
    it('registra qué se hizo y sobre qué proveedor, nunca los valores de las credenciales', async () => {
      const { body } = await t.api.post('/api/providers').send(twilioBody()).expect(201);
      await t.api.patch(`/api/providers/${body.id}`).send({ name: 'Renombrado', config: { authToken: 'secreto-nuevo-0000' } }).expect(200);
      await activateProvider(t, body.id);
      await t.api.post(`/api/providers/${body.id}/test`).send({}).expect(200);
      const sim = (await list()).find((p) => p.slug === 'simulated');
      await activateProvider(t, sim.id);
      await t.api.delete(`/api/providers/${body.id}`).expect(204);

      const changes = (await t.api.get('/api/providers/changes').expect(200)).body as any[];
      expect(changes.map((c) => `${c.action}:${c.providerSlug}`).reverse()).toEqual([
        'seeded:simulated',
        'created:twilio-produccion',
        'updated:twilio-produccion',
        'activated:twilio-produccion',
        'tested:twilio-produccion',
        'activated:simulated',
        'deleted:twilio-produccion',
      ]);
      const activated = changes.find((c) => c.action === 'activated' && c.providerSlug === 'twilio-produccion');
      expect(activated.detail).toMatchObject({ from: 'simulated', forced: false });
      const updated = changes.find((c) => c.action === 'updated');
      expect(updated.detail).toMatchObject({ name: true, fields: ['authToken'] });
      expect(JSON.stringify(changes)).not.toContain(SECRET);
      expect(JSON.stringify(changes)).not.toContain('secreto-nuevo-0000');
    });
  });

  describe('permisos', () => {
    it('solo el administrador: sin sesión 401 y un agente 403 en todas las rutas', async () => {
      const a = await createAgent(t);
      const sim = (await list())[0];
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      const anon = () => request(t.app.getHttpServer());

      await anon().get('/api/providers').expect(401);
      await anon().post('/api/providers').send(twilioBody()).expect(401);
      await anon().post(`/api/providers/${sim.id}/activate`).send({}).expect(401);

      await agentApi.get('/api/providers').expect(403);
      await agentApi.get('/api/providers/types').expect(403);
      await agentApi.get('/api/providers/changes').expect(403);
      await agentApi.post('/api/providers').send(twilioBody()).expect(403);
      await agentApi.patch(`/api/providers/${sim.id}`).send({ name: 'x' }).expect(403);
      await agentApi.post(`/api/providers/${sim.id}/activate`).send({}).expect(403);
      await agentApi.post(`/api/providers/${sim.id}/test`).send({}).expect(403);
      await agentApi.get(`/api/providers/${sim.id}`).expect(403);
    });
  });
});
