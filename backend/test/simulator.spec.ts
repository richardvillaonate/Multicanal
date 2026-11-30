import request from 'supertest';
import { config } from '../src/config';
import {
  TestApp,
  accept,
  apiWith,
  attemptCounts,
  connectAgent,
  createAgent,
  createTestApp,
  emitAck,
  getAgent,
  getCall,
  inboundCall,
  resetData,
  waitFor,
  agentToken,
} from './helpers';

const target = { campaignId: 'AUTO-FL', product: 'AUTO' };

describe('Simulador del panel: carrera, ráfaga y latencia por agente', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  describe('carrera', () => {
    it.each([2, 3, 10])('%i agentes aceptan a la vez desde el servidor: gana uno y los demás reciben ALREADY_TAKEN', async (n) => {
      const agents = await Promise.all(Array.from({ length: n }, () => createAgent(t)));

      const res = await t.api.post('/api/simulator/race').send({ ...target, racers: n }).expect(200);

      expect(res.body.racers).toBe(n);
      expect(res.body.assigned).toBe(1);
      expect(res.body.winner.outcome).toBe('ASSIGNED');
      const losers = res.body.results.filter((r: any) => r.outcome !== 'ASSIGNED');
      expect(losers).toHaveLength(n - 1);
      for (const l of losers) expect(['ALREADY_TAKEN', 'AGENT_NOT_AVAILABLE']).toContain(l.outcome);
      expect(losers.filter((l: any) => l.outcome === 'ALREADY_TAKEN').length).toBeGreaterThan(0);

      const row = await getCall(t, res.body.callId);
      expect(row.status).toBe('ASSIGNED');
      expect(row.winner_agent_id).toBe(res.body.winner.agentId);
      expect(await attemptCounts(t, res.body.callId)).toEqual({ ACCEPTED: 1, CANCELLED: n - 1 });
      expect((await getAgent(t, res.body.winner.agentId)).status).toBe('BUSY');
      for (const a of agents.filter((x) => x.id !== res.body.winner.agentId)) expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
    });

    it('con menos de 2 agentes disponibles responde 409 y no crea ninguna llamada', async () => {
      await createAgent(t);
      const res = await t.api.post('/api/simulator/race').send(target).expect(409);
      expect(res.body.outcome).toBe('NOT_ENOUGH_AGENTS');
      const { rows } = await t.db.query('SELECT count(*)::int AS n FROM calls');
      expect(rows[0].n).toBe(0);
    });

    it('valida el número de agentes', async () => {
      await t.api.post('/api/simulator/race').send({ ...target, racers: 1 }).expect(400);
      await t.api.post('/api/simulator/race').send({ ...target, racers: 51 }).expect(400);
    });
  });

  describe('ráfaga', () => {
    it('entran 50 llamadas a la vez, cada una una sola vez, sin errores', async () => {
      await Promise.all([createAgent(t), createAgent(t)]);

      const res = await t.api.post('/api/simulator/burst').send({ ...target, count: 50 }).expect(200);

      expect(res.body.count).toBe(50);
      expect(res.body.errors).toBe(0);
      expect(res.body.latencyMs.p95).toBeGreaterThan(0);
      expect(res.body.callsPerSecond).toBeGreaterThan(0);
      expect(Object.values(res.body.byStatus).reduce((a: number, b) => a + (b as number), 0)).toBe(50);
      const { rows } = await t.db.query(`SELECT count(DISTINCT provider_call_id)::int AS n FROM calls`);
      expect(rows[0].n).toBe(50);
    });

    it('sin agentes las llamadas esperan en cola en lugar de perderse', async () => {
      const res = await t.api.post('/api/simulator/burst').send({ ...target, count: 10 }).expect(200);
      expect(res.body.byStatus).toEqual({ QUEUED: 10 });
    });

    it('valida el tamaño de la ráfaga', async () => {
      await t.api.post('/api/simulator/burst').send({ ...target, count: 0 }).expect(400);
      await t.api.post('/api/simulator/burst').send({ ...target, count: 1001 }).expect(400);
    });
  });

  describe('latencia simulada por agente', () => {
    it('el timbre le llega más tarde y su confirmación lo refleja; al otro agente le llega al instante', async () => {
      const slow = await createAgent(t);
      const fast = await createAgent(t);
      const view = await t.api.put(`/api/simulator/agents/${slow.id}/latency`).send({ ms: 400 }).expect(200);
      expect(view.body.simLatencyMs).toBe(400);
      const cs = await connectAgent(t, slow.id);
      const cf = await connectAgent(t, fast.id);

      const { call } = await inboundCall(t);
      const sent = Date.now();
      await waitFor(() => cf.has('call:ringing'));
      expect(Date.now() - sent).toBeLessThan(300);
      expect(cs.has('call:ringing')).toBe(false);
      await emitAck(cf.socket, 'call:received', { callId: call.id }); // el rápido confirma enseguida

      await waitFor(() => cs.has('call:ringing'));
      expect(Date.now() - sent).toBeGreaterThanOrEqual(380);

      await emitAck(cs.socket, 'call:received', { callId: call.id });
      const { rows } = await t.db.query(
        `SELECT a.agent_id, extract(epoch FROM a.acked_at - c.ringing_at) * 1000 AS ms
           FROM call_attempts a JOIN calls c ON c.id = a.call_id WHERE a.call_id = $1`,
        [call.id],
      );
      const ms = Object.fromEntries(rows.map((r) => [r.agent_id, Number(r.ms)]));
      expect(ms[slow.id]).toBeGreaterThanOrEqual(380);
      expect(ms[fast.id]).toBeLessThan(ms[slow.id]);
      // la vista del agente trae su promedio de confirmación
      const agent = await t.api.get(`/api/agents/${slow.id}`).expect(200);
      expect(agent.body.avgAckMs).toBeGreaterThanOrEqual(380);
    });

    it('si otro agente gana antes de que llegue el timbre atrasado, ese timbre ya no se entrega', async () => {
      const slow = await createAgent(t);
      const fast = await createAgent(t);
      await t.api.put(`/api/simulator/agents/${slow.id}/latency`).send({ ms: 500 }).expect(200);
      const cs = await connectAgent(t, slow.id);
      await connectAgent(t, fast.id);

      const { call } = await inboundCall(t);
      expect((await accept(t, call.id, fast.id)).status).toBe(200); // gana antes de que al lento le suene

      await new Promise((r) => setTimeout(r, 800));
      expect(cs.has('call:ringing')).toBe(false);
      expect((await accept(t, call.id, slow.id)).body.outcome).toBe('ALREADY_TAKEN');
    });

    it('valida el rango y que el agente exista', async () => {
      const a = await createAgent(t);
      await t.api.put(`/api/simulator/agents/${a.id}/latency`).send({ ms: -1 }).expect(400);
      await t.api.put(`/api/simulator/agents/${a.id}/latency`).send({ ms: 5001 }).expect(400);
      await t.api.put(`/api/simulator/agents/00000000-0000-4000-8000-000000000000/latency`).send({ ms: 100 }).expect(404);
    });
  });

  describe('permisos y apagado', () => {
    it('un agente no puede usar el simulador', async () => {
      const a = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      await agentApi.post('/api/simulator/race').send(target).expect(403);
      await agentApi.post('/api/simulator/burst').send({ ...target, count: 5 }).expect(403);
      await agentApi.put(`/api/simulator/agents/${a.id}/latency`).send({ ms: 10 }).expect(403);
    });

    it('sin sesión responde 401', async () => {
      await request(t.app.getHttpServer()).post('/api/simulator/burst').send({ ...target, count: 5 }).expect(401);
    });

    it('con SIMULATOR_ENABLED=false las rutas no existen (404)', async () => {
      config.simulatorEnabled = false;
      try {
        await t.api.post('/api/simulator/burst').send({ ...target, count: 5 }).expect(404);
        await t.api.post('/api/simulator/race').send(target).expect(404);
      } finally {
        config.simulatorEnabled = true;
      }
    });
  });
});
