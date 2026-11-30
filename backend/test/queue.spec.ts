import {
  TestApp,
  accept,
  attemptCounts,
  connectAgent,
  createAgent,
  createTestApp,
  eventTypes,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Cola de espera: un agente que se libera recibe la llamada que sigue sin tomar', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const setStatus = (id: string, status: string) =>
    t.api.patch(`/api/agents/${id}`).send({ status }).expect(200);

  it('al terminar su llamada, el agente recibe la que estaba esperando', async () => {
    const a = await createAgent(t);
    const ca = await connectAgent(t, a.id);

    const first = (await inboundCall(t)).call;
    await accept(t, first.id, a.id).expect(200);
    const waiting = (await inboundCall(t)).call; // el único agente está ocupado
    expect(waiting.status).toBe('QUEUED');
    expect(ca.received.filter((r) => r.event === 'call:ringing')).toHaveLength(1);

    await hangup(t, first.id, 'agent').expect(200);

    expect((await getCall(t, waiting.id)).status).toBe('RINGING');
    const ringing = await waitFor(() => ca.received.filter((r) => r.event === 'call:ringing')[1]);
    expect(ringing.payload.callId).toBe(waiting.id);
    expect(ringing.payload.waitedMs).toBeGreaterThanOrEqual(0);

    expect((await accept(t, waiting.id, a.id)).status).toBe(200);
    expect(await eventTypes(t, waiting.id)).toEqual([
      'CALL_RECEIVED',
      'CALL_QUEUED',
      'DISTRIBUTION_STARTED',
      'AGENT_NOTIFIED',
      'CALL_ASSIGNED',
    ]);
    const stats = (await t.api.get('/api/stats')).body;
    expect(stats.avgQueueMs).toBeGreaterThanOrEqual(0);
    expect(stats.queued).toBe(0);
  });

  it('un agente que se pone disponible a mano recibe la llamada en cola', async () => {
    const a = await createAgent(t, { status: 'BUSY' });
    const { call } = await inboundCall(t);
    expect(call.status).toBe('QUEUED');

    await setStatus(a.id, 'AVAILABLE');

    expect((await getCall(t, call.id)).status).toBe('RINGING');
    expect(await attemptCounts(t, call.id)).toEqual({ RINGING: 1 });
  });

  it('un agente que abre su consola recibe la llamada en cola', async () => {
    const a = await createAgent(t, { status: 'DISCONNECTED' });
    const { call } = await inboundCall(t);
    expect(call.status).toBe('QUEUED');

    const client = await connectAgent(t, a.id);
    await waitFor(() => client.has('call:ringing'));

    expect((await getCall(t, call.id)).status).toBe('RINGING');
    expect(client.received.find((r) => r.event === 'call:ringing')!.payload.callId).toBe(call.id);
  });

  it('solo se ofrece a agentes elegibles para esa campaña y producto', async () => {
    const other = await createAgent(t, { status: 'BUSY', campaigns: ['SALUD-TX'], products: ['SALUD'] });
    const { call } = await inboundCall(t); // AUTO-FL / AUTO
    await setStatus(other.id, 'AVAILABLE');

    expect((await getCall(t, call.id)).status).toBe('QUEUED');
    expect(await attemptCounts(t, call.id)).toEqual({});
  });

  it('a cada agente le toca una sola llamada de la cola por vez, la más antigua primero', async () => {
    const a = await createAgent(t, { status: 'BUSY' });
    const c1 = (await inboundCall(t)).call;
    const c2 = (await inboundCall(t)).call;
    const c3 = (await inboundCall(t)).call;

    await setStatus(a.id, 'AVAILABLE');
    expect((await getCall(t, c1.id)).status).toBe('RINGING');
    expect((await getCall(t, c2.id)).status).toBe('QUEUED');
    expect((await getCall(t, c3.id)).status).toBe('QUEUED');

    await accept(t, c1.id, a.id).expect(200);
    await hangup(t, c1.id, 'agent').expect(200); // sin consola abierta queda desconectado
    await setStatus(a.id, 'AVAILABLE');
    expect((await getCall(t, c2.id)).status).toBe('RINGING');
    expect((await getCall(t, c3.id)).status).toBe('QUEUED');
  });

  it('dos agentes se liberan a la vez: la llamada suena una sola vez y solo uno la gana', async () => {
    const a = await createAgent(t, { status: 'BUSY' });
    const b = await createAgent(t, { status: 'BUSY' });
    for (let round = 0; round < 10; round++) {
      await setStatus(a.id, 'BUSY');
      await setStatus(b.id, 'BUSY');
      const { call } = await inboundCall(t);
      expect(call.status).toBe('QUEUED');

      await Promise.all([setStatus(a.id, 'AVAILABLE'), setStatus(b.id, 'AVAILABLE')]);

      expect((await getCall(t, call.id)).status).toBe('RINGING');
      expect((await eventTypes(t, call.id)).filter((e) => e === 'DISTRIBUTION_STARTED')).toHaveLength(1);

      const results = await Promise.all([accept(t, call.id, a.id), accept(t, call.id, b.id)]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      const row = await getCall(t, call.id);
      expect(row.status).toBe('ASSIGNED');
      const counts = await attemptCounts(t, call.id);
      expect(counts.ACCEPTED).toBe(1);

      await hangup(t, call.id, 'agent').expect(200);
    }
  });

  it('si el prospecto cuelga mientras espera en cola: ABANDONED, y nunca se ofrece', async () => {
    const a = await createAgent(t, { status: 'BUSY' });
    const { call } = await inboundCall(t);

    const res = await hangup(t, call.id, 'prospect');
    expect(res.status).toBe(200);
    expect(res.body.call.status).toBe('ABANDONED');

    await setStatus(a.id, 'AVAILABLE');
    expect((await getCall(t, call.id)).status).toBe('ABANDONED');
    expect(await attemptCounts(t, call.id)).toEqual({});
  });

  it('el barrido ofrece lo que siga en cola aunque el aviso directo se haya perdido', async () => {
    const a = await createAgent(t, { status: 'BUSY' });
    const { call } = await inboundCall(t);

    // el agente queda disponible sin pasar por la API (por ejemplo, desde otra instancia)
    await t.db.query(`UPDATE agents SET status = 'AVAILABLE' WHERE id = $1`, [a.id]);
    expect((await getCall(t, call.id)).status).toBe('QUEUED');

    await t.distribution.sweep();
    expect((await getCall(t, call.id)).status).toBe('RINGING');
    expect(await attemptCounts(t, call.id)).toEqual({ RINGING: 1 });
  });
});
