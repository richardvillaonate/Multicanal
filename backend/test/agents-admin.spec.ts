import request from 'supertest';
import { io } from 'socket.io-client';
import {
  AGENT_PASSWORD,
  TestApp,
  accept,
  agentToken,
  apiWith,
  attemptCounts,
  connectAgent,
  connectMonitor,
  createAgent,
  createTestApp,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Gestión de agentes desde el administrador', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const anon = () => request(t.app.getHttpServer());
  const login = (username: string, password: string) =>
    anon().post('/api/auth/agent/login').send({ username, password });
  const patch = (id: string, body: object) => t.api.patch(`/api/agents/${id}`).send(body);

  describe('editar', () => {
    it('cambia nombre, teléfono, campañas y productos', async () => {
      const a = await createAgent(t);
      const res = await patch(a.id, {
        name: 'Nombre nuevo',
        phone: '+13055550199',
        campaigns: ['SALUD-TX', 'AUTO-FL'],
        products: ['SALUD'],
      }).expect(200);
      expect(res.body).toMatchObject({
        name: 'Nombre nuevo',
        phone: '+13055550199',
        campaigns: ['SALUD-TX', 'AUTO-FL'],
        products: ['SALUD'],
      });
    });

    it('cambia el usuario: entra con el nuevo y ya no con el anterior', async () => {
      const a = await createAgent(t);
      await patch(a.id, { username: 'usuario.nuevo' }).expect(200);
      await login('usuario.nuevo', AGENT_PASSWORD).expect(200);
      await login(a.username, AGENT_PASSWORD).expect(401);
    });

    it('restablece la contraseña: la anterior deja de servir', async () => {
      const a = await createAgent(t);
      await patch(a.id, { password: 'clave-nueva-1' }).expect(200);
      await login(a.username, 'clave-nueva-1').expect(200);
      await login(a.username, AGENT_PASSWORD).expect(401);
    });

    it('rechaza usuario repetido, datos inválidos y catálogo inexistente', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t);
      const dup = await patch(a.id, { username: b.username });
      expect(dup.status).toBe(409);
      expect(dup.body.outcome).toBe('USERNAME_TAKEN');
      await patch(a.id, { username: 'MAYUS' }).expect(400);
      await patch(a.id, { password: '123' }).expect(400);
      await patch(a.id, { phone: '555' }).expect(400);
      await patch(a.id, { campaigns: ['NO-EXISTE'] }).expect(400);
      await patch(a.id, { products: ['NADA'] }).expect(400);
      await patch('00000000-0000-4000-8000-000000000000', { name: 'x' }).expect(404);
    });

    it('un agente solo cambia su propio estado: no su nombre, usuario, contraseña ni si está activo', async () => {
      const a = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      const res = await agentApi
        .patch(`/api/agents/${a.id}`)
        .send({ status: 'BUSY', name: 'Hackeado', username: 'hackeado', password: 'hackeado1', active: false })
        .expect(200);
      expect(res.body).toMatchObject({ status: 'BUSY', name: a.name, username: a.username, active: true });
      await login(a.username, AGENT_PASSWORD).expect(200); // la contraseña sigue igual
    });
  });

  describe('activar y desactivar', () => {
    it('desactivar deja al agente desconectado y sin poder entrar', async () => {
      const a = await createAgent(t);
      const res = await patch(a.id, { active: false }).expect(200);
      expect(res.body).toMatchObject({ active: false, status: 'DISCONNECTED' });

      const ok = await login(a.username, AGENT_PASSWORD);
      expect(ok.status).toBe(401);
      expect(ok.body.message).toContain('desactivado'); // se lo dice a quien conoce la contraseña
      const wrong = await login(a.username, 'mala');
      expect(wrong.body.message).toBe('Usuario o contraseña incorrectos'); // sin revelar nada a los demás
    });

    it('la sesión que ya tenía deja de servir de inmediato', async () => {
      const a = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      await agentApi.get(`/api/agents/${a.id}`).expect(200);

      await patch(a.id, { active: false }).expect(200);

      const res = await agentApi.get(`/api/agents/${a.id}`);
      expect(res.status).toBe(401);
      expect(res.body.message).toContain('desactivado');
    });

    it('cierra su consola abierta, le quita lo que le sonaba y la llamada sigue para los demás', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t);
      const ca = await connectAgent(t, a.id);
      const { call } = await inboundCall(t);
      await waitFor(() => ca.has('call:ringing'));

      await patch(a.id, { active: false }).expect(200);

      await waitFor(() => !ca.socket.connected);
      expect(await attemptCounts(t, call.id)).toEqual({ MISSED: 1, RINGING: 1 });
      expect((await getCall(t, call.id)).status).toBe('RINGING');
      expect((await accept(t, call.id, b.id)).status).toBe(200);
    });

    it('no recibe llamadas nuevas mientras está desactivado y no puede conectarse por WebSocket', async () => {
      const a = await createAgent(t);
      const token = await agentToken(t, a.id);
      await patch(a.id, { active: false }).expect(200);

      const { call } = await inboundCall(t);
      expect(call.status).toBe('QUEUED'); // nadie elegible
      const refused = await new Promise<boolean>((resolve) => {
        const s = io(t.url, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
        t.sockets.push(s);
        s.on('error:auth', () => resolve(true));
        setTimeout(() => resolve(false), 1500);
      });
      expect(refused).toBe(true);
      expect((await getAgent(t, a.id)).status).toBe('DISCONNECTED');
    });

    it('no se puede ponerlo disponible a mano mientras está desactivado', async () => {
      const a = await createAgent(t);
      await patch(a.id, { active: false }).expect(200);
      const res = await patch(a.id, { status: 'AVAILABLE' });
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('AGENT_INACTIVE');
    });

    it('no se puede desactivar a quien está en una llamada', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t);
      await accept(t, call.id, a.id).expect(200);

      const res = await patch(a.id, { active: false });
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('AGENT_ON_CALL');

      await hangup(t, call.id, 'agent').expect(200);
      await patch(a.id, { active: false }).expect(200); // terminada la llamada, sí
    });

    it('al reactivarlo puede volver a entrar y queda disponible al abrir su consola', async () => {
      const a = await createAgent(t);
      await patch(a.id, { active: false }).expect(200);
      expect((await patch(a.id, { active: true }).expect(200)).body.active).toBe(true);

      await login(a.username, AGENT_PASSWORD).expect(200);
      await connectAgent(t, a.id);
      await waitFor(async () => (await getAgent(t, a.id)).status === 'AVAILABLE');
    });

    it('reactivar o activar con un estado a la vez funciona: activo + disponible', async () => {
      const a = await createAgent(t, { status: 'DISCONNECTED' });
      await patch(a.id, { active: false }).expect(200);
      const res = await patch(a.id, { active: true, status: 'AVAILABLE' }).expect(200);
      expect(res.body).toMatchObject({ active: true, status: 'AVAILABLE' });
    });
  });

  describe('eliminar', () => {
    it('elimina a un agente sin historial; su sesión y su consola dejan de servir', async () => {
      const a = await createAgent(t);
      const ca = await connectAgent(t, a.id);
      const token = await agentToken(t, a.id);
      const monitor = await connectMonitor(t);

      await t.api.delete(`/api/agents/${a.id}`).expect(204);

      await t.api.get(`/api/agents/${a.id}`).expect(404);
      expect((await t.api.get('/api/agents')).body.map((x: any) => x.id)).not.toContain(a.id);
      await waitFor(() => !ca.socket.connected);
      expect((await apiWith(t.app.getHttpServer(), token).get(`/api/agents/${a.id}`)).status).toBe(401);
      await login(a.username, AGENT_PASSWORD).expect(401);
      // el panel de monitoreo se entera
      await waitFor(() => monitor.received.some((r) => r.event === 'agent:removed' && r.payload.id === a.id));
    });

    it('no elimina a quien ya recibió llamadas: hay que desactivarlo', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t);
      await accept(t, call.id, a.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);

      const res = await t.api.delete(`/api/agents/${a.id}`);
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('HAS_HISTORY');
      expect(res.body.message).toContain('Desactívalo');
      await patch(a.id, { active: false }).expect(200);
      expect((await t.api.get(`/api/agents/${a.id}`).expect(200)).body.callsAccepted).toBe(1); // el historial sigue
    });

    it('tampoco elimina a quien solo recibió una llamada sin aceptarla (también cuenta como historial)', async () => {
      const a = await createAgent(t);
      await inboundCall(t); // le suena
      const res = await t.api.delete(`/api/agents/${a.id}`);
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('HAS_HISTORY');
    });

    it('un usuario eliminado se puede volver a crear con el mismo nombre de usuario', async () => {
      const a = await createAgent(t);
      await t.api.delete(`/api/agents/${a.id}`).expect(204);
      await t.api
        .post('/api/agents')
        .send({ name: 'Otra vez', username: a.username, password: '123456' })
        .expect(201);
    });
  });

  describe('acciones sobre varios agentes', () => {
    it('elimina los que se puede y explica por qué no los demás', async () => {
      const limpios = [await createAgent(t, { campaigns: ['SALUD-TX'] }), await createAgent(t, { campaigns: ['SALUD-TX'] })];
      const conHistorial = await createAgent(t);
      const { call } = await inboundCall(t);
      await accept(t, call.id, conHistorial.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);

      const res = await t.api
        .post('/api/agents/bulk')
        .send({ ids: [...limpios.map((a) => a.id), conHistorial.id], action: 'delete' })
        .expect(200);

      expect(res.body.done).toBe(2);
      expect(res.body.skipped).toHaveLength(1);
      expect(res.body.skipped[0]).toMatchObject({ id: conHistorial.id, name: conHistorial.name });
      expect(res.body.skipped[0].reason).toContain('Desactívalo');
      const left = (await t.api.get('/api/agents')).body.map((x: any) => x.id);
      expect(left).toEqual([conHistorial.id]);
    });

    it('desactiva y activa varios a la vez', async () => {
      const agents = [await createAgent(t), await createAgent(t), await createAgent(t)];
      const ids = agents.map((a) => a.id);

      const off = await t.api.post('/api/agents/bulk').send({ ids, action: 'disable' }).expect(200);
      expect(off.body).toMatchObject({ done: 3, skipped: [] });
      expect((await t.api.get('/api/agents')).body.every((a: any) => !a.active && a.status === 'DISCONNECTED')).toBe(true);

      const on = await t.api.post('/api/agents/bulk').send({ ids, action: 'enable' }).expect(200);
      expect(on.body).toMatchObject({ done: 3, skipped: [] });
      expect((await t.api.get('/api/agents')).body.every((a: any) => a.active)).toBe(true);
    });

    it('no desactiva a quien está en llamada y sigue con los demás', async () => {
      const enLlamada = await createAgent(t);
      const libre = await createAgent(t, { campaigns: ['SALUD-TX'] });
      const { call } = await inboundCall(t);
      await accept(t, call.id, enLlamada.id).expect(200);

      const res = await t.api.post('/api/agents/bulk').send({ ids: [enLlamada.id, libre.id], action: 'disable' }).expect(200);
      expect(res.body.done).toBe(1);
      expect(res.body.skipped[0]).toMatchObject({ id: enLlamada.id });
      expect((await getAgent(t, libre.id)).active).toBe(false);
      expect((await getAgent(t, enLlamada.id)).active).toBe(true);
    });

    it('valida la petición y es solo para administradores', async () => {
      const a = await createAgent(t);
      await t.api.post('/api/agents/bulk').send({ ids: ['no-es-uuid'], action: 'delete' }).expect(400);
      await t.api.post('/api/agents/bulk').send({ ids: [a.id], action: 'explotar' }).expect(400);
      await t.api.post('/api/agents/bulk').send({ ids: [a.id, a.id], action: 'disable' }).expect(400); // repetidos
      await anon().post('/api/agents/bulk').send({ ids: [a.id], action: 'delete' }).expect(401);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      await agentApi.post('/api/agents/bulk').send({ ids: [a.id], action: 'delete' }).expect(403);
      await agentApi.delete(`/api/agents/${a.id}`).expect(403);
    });
  });
});
