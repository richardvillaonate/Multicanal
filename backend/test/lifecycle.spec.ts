import { config } from '../src/config';
import {
  TestApp,
  accept,
  attemptCounts,
  connectAgent,
  createAgent,
  createTestApp,
  eventTypes,
  expireNow,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  reject,
  resetData,
  waitFor,
} from './helpers';

describe('Ciclo de vida de la llamada', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  it('solo suena en agentes disponibles de la campaña y producto de la llamada', async () => {
    const ok = await createAgent(t);
    const otherCampaign = await createAgent(t, { campaigns: ['SALUD-TX'] });
    const otherProduct = await createAgent(t, { products: ['VIDA'] });
    const busy = await createAgent(t, { status: 'BUSY' });
    const offline = await createAgent(t, { status: 'DISCONNECTED' });

    const { call } = await inboundCall(t);

    expect(call.status).toBe('RINGING');
    const { rows } = await t.db.query('SELECT agent_id FROM call_attempts WHERE call_id = $1', [call.id]);
    expect(rows.map((r) => r.agent_id)).toEqual([ok.id]);
    for (const a of [otherCampaign, otherProduct, busy, offline]) {
      expect((await accept(t, call.id, a.id)).status).toBe(409);
    }
  });

  it('Escenario 6: sin agentes disponibles la llamada espera en cola y, si nadie se libera, termina como NO_AGENTS', async () => {
    await createAgent(t, { status: 'BUSY' });
    const { call } = await inboundCall(t);

    expect(call.status).toBe('QUEUED');
    expect(call.queueDeadline).not.toBeNull();
    expect(await eventTypes(t, call.id)).toEqual(['CALL_RECEIVED', 'CALL_QUEUED']);
    let stats = (await t.api.get('/api/stats')).body;
    expect(stats).toMatchObject({ incoming: 1, distributing: 1, queued: 1, unanswered: 0 });

    // vence la espera máxima
    await t.db.query(
      `UPDATE calls SET queue_deadline = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [call.id],
    );
    expect(await t.distribution.sweep()).toBe(1);

    expect((await getCall(t, call.id)).status).toBe('NO_AGENTS');
    expect((await getCall(t, call.id)).ended_at).not.toBeNull();
    expect(await eventTypes(t, call.id)).toEqual(['CALL_RECEIVED', 'CALL_QUEUED', 'CALL_NO_AGENTS']);
    stats = (await t.api.get('/api/stats')).body;
    expect(stats).toMatchObject({ queued: 0, distributing: 0, unanswered: 1, noAgents: 1 });
  });

  it('con la cola desactivada (QUEUE_TIMEOUT_MS=0) la llamada termina de inmediato como NO_AGENTS', async () => {
    const original = config.queueTimeoutMs;
    config.queueTimeoutMs = 0;
    try {
      const { call } = await inboundCall(t);
      expect(call.status).toBe('NO_AGENTS');
      expect(await eventTypes(t, call.id)).toEqual(['CALL_RECEIVED', 'CALL_NO_AGENTS']);
    } finally {
      config.queueTimeoutMs = original;
    }
  });

  it('el ganador queda ocupado y vuelve a disponible apenas termina la llamada', async () => {
    const a = await createAgent(t);
    const client = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);

    expect((await accept(t, call.id, a.id)).status).toBe(200);
    expect((await getAgent(t, a.id)).status).toBe('BUSY');

    // mientras está en llamada no se le puede cambiar el estado a mano
    await t.api.patch(`/api/agents/${a.id}`).send({ status: 'AVAILABLE' }).expect(409);

    const res = await hangup(t, call.id, 'agent');
    expect(res.status).toBe(200);
    expect(res.body.call.status).toBe('COMPLETED');
    expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
    expect(client.has('call:assigned')).toBe(true);

    // terminar dos veces no cambia nada
    expect((await hangup(t, call.id, 'agent')).status).toBe(409);
  });

  it('si el tiempo de timbrado vence, la llamada queda NO_ANSWER y los agentes siguen disponibles', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));

    expect(await t.distribution.sweep()).toBe(0); // todavía no vence

    await expireNow(t, call.id);
    expect(await t.distribution.sweep()).toBe(1);

    const row = await getCall(t, call.id);
    expect(row.status).toBe('NO_ANSWER');
    expect(await attemptCounts(t, call.id)).toEqual({ MISSED: 2 });
    expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
    expect((await getAgent(t, b.id)).status).toBe('AVAILABLE');
    await waitFor(() => ca.has('call:cancelled'));
    expect((await accept(t, call.id, a.id)).body.outcome).toBe('CALL_ENDED');
  });

  it('si todos rechazan, la llamada termina sin esperar el tiempo de timbrado', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const { call } = await inboundCall(t);

    expect((await reject(t, call.id, a.id)).status).toBe(200);
    expect((await getCall(t, call.id)).status).toBe('RINGING');
    expect((await reject(t, call.id, b.id)).status).toBe(200);

    expect((await getCall(t, call.id)).status).toBe('NO_ANSWER');
    expect(await attemptCounts(t, call.id)).toEqual({ REJECTED: 2 });
  });

  it('si uno rechaza, otro todavía puede aceptar', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const { call } = await inboundCall(t);

    await reject(t, call.id, a.id).expect(200);
    expect((await accept(t, call.id, a.id)).status).toBe(409);
    expect((await accept(t, call.id, b.id)).status).toBe(200);
    expect(await attemptCounts(t, call.id)).toEqual({ REJECTED: 1, ACCEPTED: 1 });
  });

  it('si el prospecto cuelga mientras suena: ABANDONED, se cancelan los intentos y nadie puede aceptar', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));

    const res = await hangup(t, call.id, 'prospect');
    expect(res.status).toBe(200);
    expect(res.body.call.status).toBe('ABANDONED');
    expect(await attemptCounts(t, call.id)).toEqual({ CANCELLED: 2 });
    await waitFor(() => ca.has('call:cancelled'));

    expect((await accept(t, call.id, b.id)).body.outcome).toBe('CALL_ENDED');
    expect((await getAgent(t, b.id)).status).toBe('AVAILABLE');
  });

  it('si el prospecto cuelga ya asignada: COMPLETED y el agente se libera', async () => {
    const a = await createAgent(t);
    await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await accept(t, call.id, a.id).expect(200);

    const res = await hangup(t, call.id, 'prospect');
    expect(res.body.call.status).toBe('COMPLETED');
    expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
  });

  it('los eventos quedan registrados en orden y con marca de tiempo', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const { call } = await inboundCall(t);
    await accept(t, call.id, a.id).expect(200);
    await accept(t, call.id, b.id).expect(409);
    await hangup(t, call.id, 'agent').expect(200);

    const detail = (await t.api.get(`/api/calls/${call.id}`)).body;
    const types = detail.events.map((e: any) => e.type);
    expect(types).toEqual([
      'CALL_RECEIVED',
      'DISTRIBUTION_STARTED',
      'AGENT_NOTIFIED',
      'AGENT_NOTIFIED',
      'CALL_ASSIGNED',
      'ATTEMPT_CANCELLED',
      'CLAIM_REJECTED',
      'CALL_COMPLETED',
    ]);
    const times = detail.events.map((e: any) => new Date(e.at).getTime());
    expect([...times].sort((x, y) => x - y)).toEqual(times);

    const c = detail.call;
    expect(c.assignmentMs).toBeGreaterThanOrEqual(0);
    expect(c.ringMs).toBeGreaterThanOrEqual(0);
    expect(new Date(c.receivedAt) <= new Date(c.ringingAt)).toBe(true);
    expect(new Date(c.ringingAt) <= new Date(c.assignedAt)).toBe(true);
  });
});
