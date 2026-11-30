import { TestApp, connectAgent, createAgent, createTestApp, emitAck, eventTypes, inboundCall, resetData, waitFor } from './helpers';

describe('Confirmación de recepción (latencia que percibe el agente)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const attempt = async (callId: string, agentId: string) =>
    (await t.db.query('SELECT acked_at FROM call_attempts WHERE call_id = $1 AND agent_id = $2', [callId, agentId])).rows[0];

  it('el agente confirma que le llegó el timbre: queda la marca y el evento con el tiempo desde que empezó a sonar', async () => {
    const agent = await createAgent(t);
    const client = await connectAgent(t, agent.id);
    const { call } = await inboundCall(t);
    await waitFor(() => client.has('call:ringing'));

    expect((await attempt(call.id, agent.id)).acked_at).toBeNull();
    expect(await emitAck(client.socket, 'call:received', { callId: call.id })).toEqual({ ok: true });
    expect((await attempt(call.id, agent.id)).acked_at).not.toBeNull();

    const ev = (await t.db.query(`SELECT detail FROM call_events WHERE call_id = $1 AND type = 'AGENT_ACKED'`, [call.id])).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0].detail.sinceRingMs).toBeGreaterThanOrEqual(0);
    expect(await eventTypes(t, call.id)).toContain('AGENT_ACKED');
  });

  it('solo cuenta la primera confirmación de cada intento', async () => {
    const agent = await createAgent(t);
    const client = await connectAgent(t, agent.id);
    const { call } = await inboundCall(t);
    await waitFor(() => client.has('call:ringing'));
    expect(await emitAck(client.socket, 'call:received', { callId: call.id })).toEqual({ ok: true });
    expect(await emitAck(client.socket, 'call:received', { callId: call.id })).toEqual({ ok: false, code: 'NOTHING_TO_ACK' });
    const { rowCount } = await t.db.query(`SELECT 1 FROM call_events WHERE call_id = $1 AND type = 'AGENT_ACKED'`, [call.id]);
    expect(rowCount).toBe(1);
  });

  it('un agente al que no le sonó esa llamada no puede confirmarla, y los datos inválidos se rechazan', async () => {
    const ringing = await createAgent(t, { campaigns: ['AUTO-FL'] });
    const other = await createAgent(t, { campaigns: ['SALUD-TX'] });
    const otherClient = await connectAgent(t, other.id);
    const { call } = await inboundCall(t); // AUTO-FL: solo le suena al primero
    expect(ringing.id).toBeTruthy();
    expect(await emitAck(otherClient.socket, 'call:received', { callId: call.id })).toEqual({ ok: false, code: 'NOTHING_TO_ACK' });
    expect(await emitAck(otherClient.socket, 'call:received', { callId: 'no-es-uuid' })).toEqual({ ok: false, code: 'INVALID_CALL_ID' });
    expect(await emitAck(otherClient.socket, 'call:received', {})).toEqual({ ok: false, code: 'INVALID_CALL_ID' });
  });

  it('el panel recibe el promedio, el p95 y la parte de avisos confirmados', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    await connectAgent(t, b.id); // b recibe pero no confirma
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));
    expect(await emitAck(ca.socket, 'call:received', { callId: call.id })).toEqual({ ok: true });

    const stats = (await t.api.get('/api/stats').expect(200)).body;
    expect(stats.avgAckMs).toBeGreaterThanOrEqual(0);
    expect(stats.p95AckMs).toBeGreaterThanOrEqual(0);
    expect(stats.ackRate).toBeCloseTo(0.5, 5); // 2 avisos enviados, 1 confirmado
  });

  it('sin ninguna confirmación, las métricas salen vacías (no cero)', async () => {
    await createAgent(t);
    await inboundCall(t);
    const stats = (await t.api.get('/api/stats').expect(200)).body;
    expect(stats.avgAckMs).toBeNull();
    expect(stats.p95AckMs).toBeNull();
  });

  it('una consola que no es de agente no puede confirmar', async () => {
    const { io } = await import('socket.io-client');
    const monitor = io(t.url, { auth: { token: t.adminToken }, transports: ['websocket'], forceNew: true, reconnection: false });
    t.sockets.push(monitor);
    await new Promise<void>((r) => monitor.on('connect', () => r()));
    expect(await emitAck(monitor, 'call:received', { callId: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: false, code: 'NOT_AN_AGENT' });
  });
});
