import request from 'supertest';
import { config } from '../src/config';
import {
  TestApp,
  accept,
  agentToken,
  apiWith,
  connectAgent,
  connectMonitor,
  createAgent,
  createTestApp,
  eventTypes,
  expireNow,
  hangup,
  inboundCall,
  reject,
  resetData,
  waitFor,
} from './helpers';

const PROSPECT = '+13055559999';

describe('Devolución de llamada', () => {
  let t: TestApp;
  const saved = { ttl: config.callbackTtlMs, queue: config.queueTimeoutMs };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));
  afterEach(() => {
    config.callbackTtlMs = saved.ttl;
    config.queueTimeoutMs = saved.queue;
  });

  const callbacks = async () => (await t.api.get('/api/callbacks').expect(200)).body as any[];
  const one = async () => {
    const list = await callbacks();
    expect(list).toHaveLength(1);
    return list[0];
  };
  const agentApi = async (id: string) => apiWith(t.app.getHttpServer(), await agentToken(t, id));

  /** Una llamada que nadie atiende porque todos los agentes están ocupados y la cola vence. */
  async function lostCall(overrides: Parameters<typeof inboundCall>[1] = {}) {
    const { call } = await inboundCall(t, { from: PROSPECT, ...overrides });
    expect(call.status).toBe('QUEUED');
    await t.db.query(`UPDATE calls SET queue_deadline = clock_timestamp() - interval '1 second' WHERE id = $1`, [call.id]);
    await t.distribution.sweep();
    return call;
  }

  describe('nacen cuando se pierde un prospecto', () => {
    it('sin agentes: al vencer la cola queda una devolución pendiente', async () => {
      await createAgent(t, { status: 'BUSY' });
      const call = await lostCall();
      const cb = await one();
      expect(cb).toMatchObject({ callId: call.id, from: PROSPECT, reason: 'NO_AGENTS', status: 'PENDING', campaignId: 'AUTO-FL', product: 'AUTO' });
    });

    it('con la cola desactivada, también', async () => {
      config.queueTimeoutMs = 0;
      await inboundCall(t, { from: PROSPECT });
      expect((await one()).reason).toBe('NO_AGENTS');
    });

    it('nadie contestó en el tiempo de timbrado', async () => {
      await createAgent(t);
      const { call } = await inboundCall(t, { from: PROSPECT });
      await expireNow(t, call.id);
      await t.distribution.sweep();
      expect((await one()).reason).toBe('NO_ANSWER');
    });

    it('todos los agentes rechazaron', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t, { from: PROSPECT });
      await reject(t, call.id, a.id).expect(200);
      expect((await one()).reason).toBe('NO_ANSWER');
    });

    it('el prospecto colgó mientras sonaba o esperaba', async () => {
      await createAgent(t);
      const { call } = await inboundCall(t, { from: PROSPECT });
      await hangup(t, call.id, 'prospect').expect(200);
      expect((await one()).reason).toBe('ABANDONED');
    });

    it('una llamada que sí se atendió no deja devolución', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t, { from: PROSPECT });
      await accept(t, call.id, a.id).expect(200);
      await hangup(t, call.id, 'agent').expect(200);
      expect(await callbacks()).toHaveLength(0);
    });

    it('cada llamada deja a lo sumo una devolución', async () => {
      await createAgent(t, { status: 'BUSY' });
      const call = await lostCall();
      await t.distribution.sweep();
      await t.distribution.sweep();
      expect((await callbacks()).filter((c) => c.callId === call.id)).toHaveLength(1);
    });

    it('con CALLBACK_TTL_MS=0 las devoluciones están apagadas', async () => {
      config.callbackTtlMs = 0;
      await createAgent(t, { status: 'BUSY' });
      await lostCall();
      expect(await callbacks()).toHaveLength(0);
    });
  });

  describe('tomarla: gana uno solo', () => {
    it('un agente que atiende esa campaña y producto la toma', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      const res = await (await agentApi(a.id)).post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);
      expect(res.body).toMatchObject({ status: 'CLAIMED', agentId: a.id });
    });

    it.each([2, 5])('%i agentes la toman a la vez (15 rondas): solo uno gana y el resto recibe ALREADY_TAKEN', async (n) => {
      const agents = await Promise.all(Array.from({ length: n }, () => createAgent(t, { status: 'BUSY' })));
      const apis = await Promise.all(agents.map((a) => agentApi(a.id)));
      for (let round = 0; round < 15; round++) {
        // cada ronda con un prospecto distinto: así no hace falta vaciar tablas en medio de la prueba
        const from = `+1305555${String(2000 + round)}`;
        await lostCall({ from });
        const cb = (await callbacks()).find((c) => c.from === from);
        expect(cb).toBeDefined();

        const results = await Promise.all(apis.map((api) => api.post(`/api/callbacks/${cb.id}/claim`).send({})));

        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        for (const r of results.filter((x) => x.status !== 200)) {
          expect(r.status).toBe(409);
          expect(r.body.outcome).toBe('ALREADY_TAKEN');
        }
        const { rows } = await t.db.query(`SELECT status, agent_id FROM callbacks WHERE id = $1`, [cb.id]);
        expect(rows[0].status).toBe('CLAIMED');
        expect(agents.map((a) => a.id)).toContain(rows[0].agent_id);
      }
    });

    it('un agente que no atiende esa campaña no puede tomarla (403)', async () => {
      await createAgent(t, { status: 'BUSY' });
      const other = await createAgent(t, { campaigns: ['SALUD-TX'], products: ['SALUD'] });
      await lostCall();
      const cb = await one();
      await (await agentApi(other.id)).post(`/api/callbacks/${cb.id}/claim`).send({}).expect(403);
      expect((await one()).status).toBe('PENDING');
    });

    it('una inexistente responde 404 y volver a tomar la propia, 409', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      const api = await agentApi(a.id);
      await api.post('/api/callbacks/00000000-0000-4000-8000-000000000000/claim').send({}).expect(404);
      await api.post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);
      expect((await api.post(`/api/callbacks/${cb.id}/claim`).send({})).body.outcome).toBe('ALREADY_YOURS');
    });

    it('el administrador debe decir en nombre de quién actúa', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      await t.api.post(`/api/callbacks/${cb.id}/claim`).send({}).expect(400);
      await t.api.post(`/api/callbacks/${cb.id}/claim`).send({ agentId: a.id }).expect(200);
    });
  });

  describe('soltarla y resolverla', () => {
    it('soltarla la devuelve a la bolsa y otro agente puede tomarla; quien no la tiene no puede soltarla', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      const b = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      const apiA = await agentApi(a.id);
      const apiB = await agentApi(b.id);
      await apiA.post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);

      expect((await apiB.post(`/api/callbacks/${cb.id}/release`).send({})).body.outcome).toBe('NOT_YOURS');
      const released = await apiA.post(`/api/callbacks/${cb.id}/release`).send({}).expect(200);
      expect(released.body).toMatchObject({ status: 'PENDING', agentId: null });
      await apiB.post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);
    });

    it('la resuelve con un resultado de la lista única; después ya no se puede cambiar', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      const api = await agentApi(a.id);
      await api.post(`/api/callbacks/${cb.id}/complete`).send({ outcome: 'CONTACTED_INTERESTED' }).expect(409); // sin tomarla
      await api.post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);
      await api.post(`/api/callbacks/${cb.id}/complete`).send({ outcome: 'inventado' }).expect(400);
      const done = await api.post(`/api/callbacks/${cb.id}/complete`).send({ outcome: 'CONTACTED_INTERESTED' }).expect(200);
      expect(done.body).toMatchObject({ status: 'DONE', outcome: 'CONTACTED_INTERESTED' });
      await api.post(`/api/callbacks/${cb.id}/complete`).send({ outcome: 'NO_ANSWER' }).expect(409);
      expect((await one()).outcome).toBe('CONTACTED_INTERESTED');
    });

    it('«no me contacten» cancela las demás devoluciones abiertas de ese número, de cualquier campaña', async () => {
      const a = await createAgent(t, { status: 'BUSY', campaigns: ['AUTO-FL', 'SALUD-TX'], products: ['AUTO', 'SALUD'] });
      await lostCall({ campaignId: 'AUTO-FL', product: 'AUTO' });
      await lostCall({ campaignId: 'SALUD-TX', product: 'SALUD' });
      await lostCall({ campaignId: 'SALUD-TX', product: 'SALUD', from: '+13055550777' }); // otro prospecto: no se toca
      const all = await callbacks();
      expect(all).toHaveLength(3);
      const first = all.find((c) => c.from === PROSPECT && c.campaignId === 'AUTO-FL');
      const api = await agentApi(a.id);
      await api.post(`/api/callbacks/${first.id}/claim`).send({}).expect(200);
      await api.post(`/api/callbacks/${first.id}/complete`).send({ outcome: 'DO_NOT_CONTACT' }).expect(200);

      const after = await callbacks();
      expect(after.find((c) => c.id === first.id).status).toBe('DONE');
      expect(after.find((c) => c.from === PROSPECT && c.campaignId === 'SALUD-TX').status).toBe('CANCELLED');
      expect(after.find((c) => c.from === '+13055550777').status).toBe('PENDING');
    });
  });

  describe('si el prospecto vuelve a llamar (puente con el reparto de llamadas)', () => {
    it('la devolución se cierra como RETURNED y la llamada nueva suena a los agentes como cualquier otra', async () => {
      await createAgent(t, { status: 'BUSY' });
      const lost = await lostCall();
      const cb = await one();

      const free = await createAgent(t); // un agente libre cuando el prospecto vuelve
      const { call: again } = await inboundCall(t, { from: PROSPECT, providerCallId: 'CA-VUELVE-1' });

      expect(again.status).toBe('RINGING');
      const after = await callbacks();
      expect(after.find((c) => c.id === cb.id)).toMatchObject({ status: 'RETURNED', returnedCallId: again.id });
      expect(await eventTypes(t, again.id)).toContain('CALLBACK_RETURNED');
      expect(after.find((c) => c.callId === lost.id)).toBeDefined();
      expect((await accept(t, again.id, free.id)).status).toBe(200); // y se atiende normal
    });

    it('si ya estaba tomada por un agente, también se cierra y el evento nombra a ese agente', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      const cb = await one();
      await (await agentApi(a.id)).post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);

      const { call: again } = await inboundCall(t, { from: PROSPECT, providerCallId: 'CA-VUELVE-2' });
      expect((await callbacks()).find((c) => c.id === cb.id).status).toBe('RETURNED');
      const { rows } = await t.db.query(`SELECT agent_id FROM call_events WHERE call_id = $1 AND type = 'CALLBACK_RETURNED'`, [again.id]);
      expect(rows[0].agent_id).toBe(a.id);
    });

    it('otra campaña u otro número no la cierran', async () => {
      await createAgent(t, { status: 'BUSY' });
      await lostCall();
      await inboundCall(t, { from: PROSPECT, campaignId: 'SALUD-TX', product: 'SALUD' });
      await inboundCall(t, { from: '+13055550888' });
      expect((await callbacks()).filter((c) => c.status === 'PENDING' && c.from === PROSPECT && c.campaignId === 'AUTO-FL')).toHaveLength(1);
    });

    it('un evento duplicado del proveedor no cierra nada por sí solo', async () => {
      await createAgent(t, { status: 'BUSY' });
      await lostCall({ providerCallId: 'CA-ORIGINAL' });
      const dup = await inboundCall(t, { from: PROSPECT, providerCallId: 'CA-ORIGINAL' });
      expect(dup.duplicate).toBe(true);
      expect((await one()).status).toBe('PENDING');
    });
  });

  describe('vencimiento', () => {
    it('las que nadie tomó en el plazo vencen; las ya tomadas no', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall();
      await lostCall({ from: '+13055550666' });
      const [first, second] = await callbacks();
      await (await agentApi(a.id)).post(`/api/callbacks/${first.id}/claim`).send({}).expect(200);
      await t.db.query(`UPDATE callbacks SET created_at = clock_timestamp() - interval '5 hours'`);

      await t.distribution.sweep();

      const after = await callbacks();
      expect(after.find((c) => c.id === first.id).status).toBe('CLAIMED');
      expect(after.find((c) => c.id === second.id).status).toBe('EXPIRED');
    });
  });

  describe('quién ve qué', () => {
    it('un agente ve las que puede tomar y las suyas; no las de otras campañas ni las tomadas por otros', async () => {
      const mine = await createAgent(t, { status: 'BUSY' });
      const rival = await createAgent(t, { status: 'BUSY' });
      const otherCampaign = await createAgent(t, { campaigns: ['SALUD-TX'], products: ['SALUD'] });
      await lostCall();
      const cb = await one();

      expect((await (await agentApi(mine.id)).get('/api/callbacks').expect(200)).body).toHaveLength(1);
      expect((await (await agentApi(otherCampaign.id)).get('/api/callbacks').expect(200)).body).toHaveLength(0);

      await (await agentApi(rival.id)).post(`/api/callbacks/${cb.id}/claim`).send({}).expect(200);
      expect((await (await agentApi(mine.id)).get('/api/callbacks').expect(200)).body).toHaveLength(0);
      expect((await (await agentApi(rival.id)).get('/api/callbacks').expect(200)).body).toHaveLength(1);
    });

    it('sin sesión responde 401', async () => {
      await request(t.app.getHttpServer()).get('/api/callbacks').expect(401);
    });
  });

  describe('tiempo real y estadísticas', () => {
    it('el panel y los agentes elegibles reciben el aviso; los de otra campaña, no', async () => {
      const eligible = await createAgent(t, { status: 'BUSY' });
      const other = await createAgent(t, { status: 'AVAILABLE', campaigns: ['SALUD-TX'], products: ['SALUD'] });
      const ce = await connectAgent(t, eligible.id);
      const co = await connectAgent(t, other.id);
      const monitor = await connectMonitor(t);
      // los avisos de callback no están en las listas por defecto de los clientes de prueba
      const seen: Record<string, number> = { eligible: 0, other: 0, monitor: 0 };
      ce.socket.on('callback:updated', () => seen.eligible++);
      co.socket.on('callback:updated', () => seen.other++);
      monitor.socket.on('callback:updated', () => seen.monitor++);

      await lostCall();

      await waitFor(() => seen.eligible > 0 && seen.monitor > 0);
      expect(seen.other).toBe(0);
    });

    it('las estadísticas cuentan por estado y cuántas lograron hablar con el prospecto', async () => {
      const a = await createAgent(t, { status: 'BUSY' });
      await lostCall({ from: '+13055550101' });
      await lostCall({ from: '+13055550102' });
      await lostCall({ from: '+13055550103' });
      const [c1, c2] = await callbacks();
      const api = await agentApi(a.id);
      await api.post(`/api/callbacks/${c1.id}/claim`).send({}).expect(200);
      await api.post(`/api/callbacks/${c1.id}/complete`).send({ outcome: 'CONTACTED_INTERESTED' }).expect(200);
      await api.post(`/api/callbacks/${c2.id}/claim`).send({}).expect(200);

      const s = (await t.api.get('/api/stats').expect(200)).body;
      expect(s).toMatchObject({ callbacksPending: 1, callbacksClaimed: 1, callbacksDone: 1, callbacksReturned: 0, callbacksContacted: 1 });
    });
  });
});
