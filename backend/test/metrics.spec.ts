import request from 'supertest';
import { config } from '../src/config';
import { toPrometheus } from '../src/stats/metrics.controller';
import { TestApp, accept, agentToken, createAgent, createTestApp, hangup, inboundCall, resetData } from './helpers';

describe('Métricas adicionales y /api/metrics', () => {
  let t: TestApp;
  const saved = { token: config.metricsToken, billable: config.billableMinSeconds };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));
  afterEach(() => {
    config.metricsToken = saved.token;
    config.billableMinSeconds = saved.billable;
  });

  const stats = async () => (await t.api.get('/api/stats').expect(200)).body;

  /** Una llamada que un agente acepta y termina tras `talkedSeconds` segundos de conversación. */
  async function completedCall(agentId: string, talkedSeconds: number) {
    const { call } = await inboundCall(t);
    await accept(t, call.id, agentId).expect(200);
    // se adelanta el inicio de la conversación sin alterar el tiempo de asignación (se mueven las dos marcas a la vez)
    await t.db.query(
      `UPDATE calls SET received_at = received_at - ($2 * interval '1 second'),
                        assigned_at = assigned_at - ($2 * interval '1 second') WHERE id = $1`,
      [call.id, talkedSeconds],
    );
    await hangup(t, call.id, 'agent').expect(200);
    await t.api.patch(`/api/agents/${agentId}`).send({ status: 'AVAILABLE' }).expect(200);
    return call;
  }

  describe('estadísticas del panel', () => {
    it('sin datos, las nuevas cifras no inventan nada', async () => {
      const s = await stats();
      expect(s.p99AssignmentMs).toBeNull();
      expect(s.duplicateWebhooks).toBe(0);
      expect(s.completedWithAgent).toBe(0);
      expect(s.avgDurationMs).toBeNull();
      expect(s.billable).toBe(0);
      expect(s.billableRate).toBeNull();
    });

    it('cuenta los webhooks duplicados', async () => {
      await createAgent(t);
      const first = await inboundCall(t, { providerCallId: 'CA-DUP-1' });
      await inboundCall(t, { providerCallId: 'CA-DUP-1' });
      await inboundCall(t, { providerCallId: 'CA-DUP-1' });
      expect(first.duplicate).toBe(false);
      expect((await stats()).duplicateWebhooks).toBe(2);
    });

    it('calcula el p99 de asignación, que nunca es menor que el p95', async () => {
      const a = await createAgent(t);
      for (let i = 0; i < 5; i++) await completedCall(a.id, 1);
      const s = await stats();
      expect(s.p99AssignmentMs).not.toBeNull();
      expect(s.p99AssignmentMs).toBeGreaterThanOrEqual(s.p95AssignmentMs);
    });

    it('distingue las llamadas facturables (al menos 20 s con el agente) de las cortas', async () => {
      const a = await createAgent(t);
      await completedCall(a.id, 45); // facturable
      await completedCall(a.id, 2); // corta
      const s = await stats();
      expect(s.completedWithAgent).toBe(2);
      expect(s.billable).toBe(1);
      expect(s.billableRate).toBe(0.5);
      expect(s.avgDurationMs).toBeGreaterThanOrEqual(23000);
      expect(s.avgDurationMs).toBeLessThan(25000);
    });

    it('el mínimo de segundos es configurable', async () => {
      const a = await createAgent(t);
      await completedCall(a.id, 5);
      config.billableMinSeconds = 3;
      expect((await stats()).billable).toBe(1);
      config.billableMinSeconds = 60;
      expect((await stats()).billable).toBe(0);
    });

    it('una llamada que nadie contestó no cuenta como llamada con agente', async () => {
      await createAgent(t, { status: 'DISCONNECTED' });
      await inboundCall(t);
      expect((await stats()).completedWithAgent).toBe(0);
    });
  });

  describe('GET /api/metrics (formato Prometheus)', () => {
    const scrape = (auth?: string) => {
      const r = request(t.app.getHttpServer()).get('/api/metrics');
      return auth ? r.set('Authorization', auth) : r;
    };

    it('sin credenciales responde 401', async () => {
      await scrape().expect(401);
    });

    it('con la sesión del administrador devuelve las métricas en texto', async () => {
      const a = await createAgent(t);
      await completedCall(a.id, 30);
      const res = await scrape(`Bearer ${t.adminToken}`).expect(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.text).toContain('# TYPE multicanal_calls gauge');
      expect(res.text).toMatch(/multicanal_calls\{status="COMPLETED"\} 1\n/);
      expect(res.text).toMatch(/multicanal_agents\{status="AVAILABLE"\} 1\n/);
      expect(res.text).toMatch(/multicanal_billable_calls_total 1\n/);
      expect(res.text).toMatch(/multicanal_assignment_seconds\{quantile="0.99"\} [0-9.]+(e-?[0-9]+)?\n/); // nunca negativo
      expect(res.text).toMatch(/multicanal_calls_received_total 1\n/);
    });

    it('un agente no puede leerlas', async () => {
      const a = await createAgent(t);
      await scrape(`Bearer ${await agentToken(t, a.id)}`).expect(401);
    });

    it('con METRICS_TOKEN el raspador entra con esa llave y no con otra', async () => {
      config.metricsToken = 'llave-de-prueba-del-raspador';
      await scrape('Bearer llave-de-prueba-del-raspador').expect(200);
      await scrape('Bearer otra-llave').expect(401);
      await scrape('llave-de-prueba-del-raspador').expect(401); // sin «Bearer»
    });

    it('con la llave vacía, enviar una cabecera vacía no abre la puerta', async () => {
      config.metricsToken = '';
      await scrape('Bearer ').expect(401);
    });

    it('omite las cifras sin datos en lugar de escribir NaN', () => {
      const empty = {
        incoming: 0, distributing: 0, queued: 0, assigned: 0, unanswered: 0, agentsAvailable: 0, agentsBusy: 0,
        agentsDisconnected: 0, avgAssignmentMs: null, p95AssignmentMs: null, p99AssignmentMs: null, avgNotifyMs: null,
        avgAckMs: null, p95AckMs: null, ackRate: null, avgQueueMs: null, aiHandled: 0, noAgents: 0, abandoned: 0,
        claimsLost: 0, answerRate: null, duplicateWebhooks: 0, completedWithAgent: 0, avgDurationMs: null, billable: 0,
        billableRate: null, callbacksPending: 0, callbacksClaimed: 0, callbacksDone: 0, callbacksReturned: 0, callbacksContacted: 0,
      };
      const text = toPrometheus(empty, {}, {});
      expect(text).not.toContain('NaN');
      expect(text).not.toContain('null');
      expect(text).not.toContain('multicanal_assignment_seconds');
      expect(text).toContain('multicanal_calls{status="RINGING"} 0');
    });
  });
});
