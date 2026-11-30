import request from 'supertest';
import {
  TestApp,
  accept,
  agentToken,
  apiWith,
  createAgent,
  createTestApp,
  hangup,
  inboundCall,
  resetData,
} from './helpers';

describe('Gestión de campañas y productos desde el administrador', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const inbound = (over: Record<string, string> = {}) =>
    t.api.post('/api/calls/inbound').send({
      providerCallId: `CAT-${Math.random().toString(36).slice(2)}`,
      from: '+13055550100',
      campaignId: 'AUTO-FL',
      product: 'AUTO',
      ...over,
    });

  // Las mismas reglas para campañas y productos: se prueba cada una con sus datos.
  describe.each([
    { kind: 'campaigns', path: '/api/campaigns', nuevo: { id: 'TX-FL', name: 'Texas Florida' }, seed: 'AUTO-FL', agentField: 'campaigns' },
    { kind: 'products', path: '/api/products', nuevo: { id: 'DENTAL', name: 'Dental' }, seed: 'AUTO', agentField: 'products' },
  ])('$kind', ({ path, nuevo, seed, agentField }) => {
    const list = async () => (await t.api.get(path).expect(200)).body as any[];

    it('lista el catálogo inicial con su uso', async () => {
      const items = await list();
      expect(items.length).toBeGreaterThanOrEqual(3);
      const item = items.find((i) => i.id === seed);
      expect(item).toMatchObject({ active: true, usage: { agents: 0, calls: 0 } });
      expect(item.usage.numbers).toBeGreaterThanOrEqual(1);
    });

    it('crea uno nuevo, activo, con su código', async () => {
      const res = await t.api.post(path).send(nuevo).expect(201);
      expect(res.body).toMatchObject({ ...nuevo, active: true, usage: { agents: 0, calls: 0, numbers: 0 } });
      expect((await list()).map((i) => i.id)).toContain(nuevo.id);
    });

    it('puede crearse ya desactivado', async () => {
      const res = await t.api.post(path).send({ ...nuevo, active: false }).expect(201);
      expect(res.body.active).toBe(false);
    });

    it('rechaza códigos repetidos, mal formados y nombres vacíos', async () => {
      await t.api.post(path).send(nuevo).expect(201);
      const dup = await t.api.post(path).send(nuevo);
      expect(dup.status).toBe(409);
      expect(dup.body.outcome).toBe('CODE_TAKEN');
      await t.api.post(path).send({ id: 'minus', name: 'x' }).expect(400);
      await t.api.post(path).send({ id: 'A', name: 'x' }).expect(400);
      await t.api.post(path).send({ id: 'CON ESPACIO', name: 'x' }).expect(400);
      await t.api.post(path).send({ id: 'OK-1', name: '' }).expect(400);
      await t.api.post(path).send({ id: 'OK-2' }).expect(400);
    });

    it('edita el nombre y activa o desactiva; el código no cambia', async () => {
      await t.api.post(path).send(nuevo).expect(201);
      const renamed = await t.api.patch(`${path}/${nuevo.id}`).send({ name: 'Nuevo nombre', id: 'OTRO' }).expect(200);
      expect(renamed.body).toMatchObject({ id: nuevo.id, name: 'Nuevo nombre', active: true });
      expect((await t.api.patch(`${path}/${nuevo.id}`).send({ active: false }).expect(200)).body.active).toBe(false);
      expect((await t.api.patch(`${path}/${nuevo.id}`).send({ active: true }).expect(200)).body.active).toBe(true);
      await t.api.patch(`${path}/${nuevo.id}`).send({ name: '' }).expect(400);
      await t.api.patch(`${path}/NO-EXISTE`).send({ name: 'x' }).expect(404);
    });

    it('cuenta en cuántos agentes se usa', async () => {
      await t.api.post(path).send(nuevo).expect(201);
      const a = await t.api.post('/api/agents').send({
        name: 'Con catálogo', username: 'con.catalogo', password: '123456',
        campaigns: agentField === 'campaigns' ? [nuevo.id] : ['AUTO-FL'],
        products: agentField === 'products' ? [nuevo.id] : ['AUTO'],
      });
      expect(a.status).toBe(201);
      const item = (await list()).find((i) => i.id === nuevo.id);
      expect(item.usage.agents).toBe(1);
    });

    it('elimina uno sin historial y lo quita de los agentes que lo tenían', async () => {
      await t.api.post(path).send(nuevo).expect(201);
      const agent = (
        await t.api.post('/api/agents').send({
          name: 'Ana', username: 'ana.cat', password: '123456',
          campaigns: agentField === 'campaigns' ? [nuevo.id, 'AUTO-FL'] : ['AUTO-FL'],
          products: agentField === 'products' ? [nuevo.id, 'AUTO'] : ['AUTO'],
        }).expect(201)
      ).body;

      await t.api.delete(`${path}/${nuevo.id}`).expect(204);

      expect((await list()).map((i) => i.id)).not.toContain(nuevo.id);
      const after = (await t.api.get(`/api/agents/${agent.id}`).expect(200)).body;
      expect(after[agentField]).not.toContain(nuevo.id);
      expect(after[agentField].length).toBe(1); // conserva el otro
      await t.api.delete(`${path}/${nuevo.id}`).expect(404);
    });

    it('no elimina uno con llamadas: hay que desactivarlo', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t);
      await accept(t, call.id, a.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);

      const res = await t.api.delete(`${path}/${seed}`);
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('HAS_HISTORY');
      expect(res.body.message).toMatch(/Desact/);
      await t.api.patch(`${path}/${seed}`).send({ active: false }).expect(200); // desactivar sí se puede
      expect((await list()).find((i) => i.id === seed).usage.calls).toBe(1);
    });

    it('al eliminarlo se borran los números publicados que apuntaban a él', async () => {
      await t.api.post(path).send(nuevo).expect(201);
      await t.db.query(
        `INSERT INTO phone_numbers (number, campaign_id, product) VALUES ('+19990001111', $1, $2)`,
        [kind(path) === 'campaigns' ? nuevo.id : 'AUTO-FL', kind(path) === 'campaigns' ? 'AUTO' : nuevo.id],
      );
      await t.api.delete(`${path}/${nuevo.id}`).expect(204);
      const { rows } = await t.db.query(`SELECT 1 FROM phone_numbers WHERE number = '+19990001111'`);
      expect(rows).toHaveLength(0);
    });

    it('solo el administrador: sin sesión 401 y un agente 403', async () => {
      const a = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      await request(t.app.getHttpServer()).get(path).expect(401);
      await agentApi.get(path).expect(403);
      await agentApi.post(path).send(nuevo).expect(403);
      await agentApi.patch(`${path}/${seed}`).send({ name: 'x' }).expect(403);
      await agentApi.delete(`${path}/${seed}`).expect(403);
    });
  });

  const kind = (path: string) => (path.endsWith('campaigns') ? 'campaigns' : 'products');

  describe('qué cambia al desactivar', () => {
    it('una campaña desactivada no acepta llamadas nuevas, pero las que ya estaban siguen', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t);
      await t.api.patch('/api/campaigns/AUTO-FL').send({ active: false }).expect(200);

      const res = await inbound();
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('desactivada');
      // la llamada que ya estaba sonando se puede aceptar y terminar normalmente
      await accept(t, call.id, a.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);

      await t.api.patch('/api/campaigns/AUTO-FL').send({ active: true }).expect(200);
      expect((await inbound()).status).toBe(201);
    });

    it('un producto desactivado tampoco acepta llamadas nuevas', async () => {
      await t.api.patch('/api/products/AUTO').send({ active: false }).expect(200);
      const res = await inbound();
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('desactivado');
    });

    it('una campaña o producto inexistente se rechaza con un mensaje claro', async () => {
      expect((await inbound({ campaignId: 'NO-EXISTE' })).body.message).toContain('Campaña inexistente');
      expect((await inbound({ product: 'NADA' })).body.message).toContain('Producto inexistente');
    });

    it('el selector del simulador (catálogo) solo ofrece lo activo', async () => {
      await t.api.patch('/api/campaigns/SALUD-TX').send({ active: false }).expect(200);
      await t.api.patch('/api/products/VIDA').send({ active: false }).expect(200);
      const cat = (await t.api.get('/api/catalog').expect(200)).body;
      expect(cat.campaigns.map((c: any) => c.id)).not.toContain('SALUD-TX');
      expect(cat.products.map((p: any) => p.id)).not.toContain('VIDA');
      expect(cat.campaigns.map((c: any) => c.id)).toContain('AUTO-FL');
      expect(cat.products[0]).toHaveProperty('name');
    });

    it('un número publicado cuya campaña o producto está desactivado ya no enruta', async () => {
      const { NumberRoutingService } = await import('../src/integrations/number-routing.service');
      const routing = t.app.get(NumberRoutingService);
      expect(await routing.resolve('+13055550001')).toEqual({ campaignId: 'AUTO-FL', product: 'AUTO' });
      await t.api.patch('/api/campaigns/AUTO-FL').send({ active: false }).expect(200);
      expect(await routing.resolve('+13055550001')).toBeNull();
      await t.api.patch('/api/campaigns/AUTO-FL').send({ active: true }).expect(200);
      await t.api.patch('/api/products/AUTO').send({ active: false }).expect(200);
      expect(await routing.resolve('+13055550001')).toBeNull();
    });
  });

  describe('agentes y catálogo', () => {
    it('un agente solo puede tener campañas y productos que existen', async () => {
      const body = { name: 'X', username: 'x.agente', password: '123456' };
      const c = await t.api.post('/api/agents').send({ ...body, campaigns: ['NO-EXISTE'] });
      expect(c.status).toBe(400);
      expect(c.body.message).toContain('Campañas inexistentes');
      const p = await t.api.post('/api/agents').send({ ...body, products: ['NADA'] });
      expect(p.status).toBe(400);
      expect(p.body.message).toContain('Productos inexistentes');
    });

    it('una campaña nueva se puede asignar a agentes y recibir llamadas de punta a punta', async () => {
      await t.api.post('/api/campaigns').send({ id: 'NUEVA', name: 'Campaña nueva' }).expect(201);
      await t.api.post('/api/products').send({ id: 'MASCOTAS', name: 'Mascotas' }).expect(201);
      const agent = await createAgent(t, { campaigns: ['NUEVA'], products: ['MASCOTAS'] });

      const res = await inbound({ campaignId: 'NUEVA', product: 'MASCOTAS' });
      expect(res.status).toBe(201);
      expect(res.body.call.status).toBe('RINGING');
      await accept(t, res.body.call.id, agent.id).expect(200);
    });
  });

  describe('catálogo inicial', () => {
    it('se siembra una sola vez: lo que se elimina no vuelve a aparecer', async () => {
      await t.api.delete('/api/campaigns/MEDICARE-NAT').expect(204);
      await t.db.seedCatalog(); // es lo que ocurre en cada arranque
      expect((await t.api.get('/api/campaigns').expect(200)).body.map((c: any) => c.id)).not.toContain('MEDICARE-NAT');
    });
  });
});
