import { config } from '../src/config';
import { RealtimeGateway } from '../src/realtime/realtime.gateway';
import {
  TestApp,
  accept,
  attemptCounts,
  connectAgent,
  createAgent,
  createTestApp,
  emitAck,
  eventTypes,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Escenario 3: desconexión de un agente', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  it('al conectarse la consola, el agente pasa a disponible; al cerrarla, a desconectado', async () => {
    const a = await createAgent(t, { status: 'DISCONNECTED' });
    const c = await connectAgent(t, a.id);
    await waitFor(async () => (await getAgent(t, a.id)).status === 'AVAILABLE');

    c.socket.disconnect();
    await waitFor(async () => (await getAgent(t, a.id)).status === 'DISCONNECTED');
  });

  it('pierde la conexión antes de aceptar: su intento se marca perdido y otro agente se queda la llamada', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));

    ca.socket.disconnect();
    await waitFor(async () => (await attemptCounts(t, call.id)).MISSED === 1);

    expect((await getAgent(t, a.id)).status).toBe('DISCONNECTED');
    expect((await getCall(t, call.id)).status).toBe('RINGING');
    expect(await eventTypes(t, call.id)).toContain('AGENT_DISCONNECTED');

    // intentar aceptar estando desconectado no sirve
    expect((await accept(t, call.id, a.id)).status).toBe(409);
    // el otro agente sí puede
    expect((await accept(t, call.id, b.id)).status).toBe(200);
  });

  it('si el único agente que sonaba se desconecta, la llamada termina sin respuesta', async () => {
    const a = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));

    ca.socket.disconnect();
    await waitFor(async () => (await getCall(t, call.id)).status === 'NO_ANSWER');
    expect(await attemptCounts(t, call.id)).toEqual({ MISSED: 1 });
  });

  it('pierde la conexión justo después de aceptar: la llamada sigue suya y al terminar queda desconectado', async () => {
    const a = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing'));

    const ack = await emitAck(ca.socket, 'call:accept', { callId: call.id });
    expect(ack.ok).toBe(true);

    ca.socket.disconnect();
    await waitFor(() => !ca.socket.connected);
    await new Promise((r) => setTimeout(r, 200)); // margen para que el servidor procese la baja

    const row = await getCall(t, call.id);
    expect(row.status).toBe('ASSIGNED');
    expect(row.winner_agent_id).toBe(a.id);
    expect((await getAgent(t, a.id)).status).toBe('BUSY');

    // el proveedor avisa que la llamada terminó: como el agente no está conectado, no vuelve a disponible
    await hangup(t, call.id, 'prospect').expect(200);
    expect((await getAgent(t, a.id)).status).toBe('DISCONNECTED');
  });

  it('con dos pestañas abiertas, cerrar una no desconecta al agente', async () => {
    const a = await createAgent(t, { status: 'DISCONNECTED' });
    const c1 = await connectAgent(t, a.id);
    await connectAgent(t, a.id);
    await waitFor(async () => (await getAgent(t, a.id)).status === 'AVAILABLE');

    c1.socket.disconnect();
    await new Promise((r) => setTimeout(r, 300));
    expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
  });

  describe('recargar la página (periodo de gracia)', () => {
    const GRACE = 400;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

    beforeEach(() => {
      config.disconnectGraceMs = GRACE;
    });
    afterEach(() => {
      config.disconnectGraceMs = 0;
    });

    it('si recarga mientras suena, conserva la llamada y la ve de nuevo al volver', async () => {
      const a = await createAgent(t);
      const before = await connectAgent(t, a.id);
      const { call } = await inboundCall(t);
      await waitFor(() => before.has('call:ringing'));

      before.socket.disconnect(); // la página se recarga
      await pause(50);
      const after = await connectAgent(t, a.id); // y vuelve enseguida

      // la consola recupera lo que sigue sonando
      const ringing = await t.api.get(`/api/agents/${a.id}/ringing`).expect(200);
      expect(ringing.body.map((r: any) => r.callId)).toEqual([call.id]);

      // pasa la gracia completa: nada se perdió
      await pause(GRACE + 300);
      expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
      expect(await attemptCounts(t, call.id)).toEqual({ RINGING: 1 });
      expect((await getCall(t, call.id)).status).toBe('RINGING');
      expect(await eventTypes(t, call.id)).not.toContain('AGENT_DISCONNECTED');

      const ack = await emitAck(after.socket, 'call:accept', { callId: call.id });
      expect(ack.ok).toBe(true);
    });

    it('si recarga con una llamada en curso, sigue siendo suya al volver', async () => {
      const a = await createAgent(t);
      const before = await connectAgent(t, a.id);
      const { call } = await inboundCall(t);
      await waitFor(() => before.has('call:ringing'));
      expect((await emitAck(before.socket, 'call:accept', { callId: call.id })).ok).toBe(true);

      before.socket.disconnect();
      await pause(50);
      await connectAgent(t, a.id);
      await pause(GRACE + 300);

      const me = await t.api.get(`/api/agents/${a.id}`).expect(200);
      expect(me.body.status).toBe('BUSY');
      expect(me.body.currentCallId).toBe(call.id);
      expect((await getCall(t, call.id)).status).toBe('ASSIGNED');
    });

    it('mientras dura la gracia el agente no se da por desconectado, y si no vuelve, sí', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t);
      const ca = await connectAgent(t, a.id);
      const { call } = await inboundCall(t);
      await waitFor(() => ca.has('call:ringing'));

      ca.socket.disconnect();
      await pause(100);
      // todavía dentro de la gracia
      expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
      expect(await attemptCounts(t, call.id)).toEqual({ RINGING: 2 });

      // pasó la gracia sin que volviera
      await waitFor(async () => (await attemptCounts(t, call.id)).MISSED === 1, 3000);
      expect((await getAgent(t, a.id)).status).toBe('DISCONNECTED');
      expect((await getCall(t, call.id)).status).toBe('RINGING'); // sigue para b
      expect((await accept(t, call.id, b.id)).status).toBe(200);
    });

    it('si cierra todas sus pestañas pero otra sigue abierta, no se desconecta nunca', async () => {
      const a = await createAgent(t);
      const c1 = await connectAgent(t, a.id);
      await connectAgent(t, a.id);
      c1.socket.disconnect();
      await pause(GRACE + 300);
      expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
    });
  });

  describe('conciliación tras reiniciar el backend', () => {
    it('quien figura conectado pero no tiene consola abierta pasa a desconectado; quien sí la tiene, no', async () => {
      const ghost = await createAgent(t); // quedó «disponible» antes del reinicio y nunca volvió
      const live = await createAgent(t);
      const onCall = await createAgent(t);
      await connectAgent(t, live.id);
      await t.db.query(`UPDATE agents SET status = 'BUSY' WHERE id = $1`, [onCall.id]); // pausa manual, sin llamada
      const { call } = await inboundCall(t); // suena a los disponibles
      expect(call.status).toBe('RINGING');

      await t.app.get(RealtimeGateway).reconcile();

      expect((await getAgent(t, ghost.id)).status).toBe('DISCONNECTED');
      expect((await getAgent(t, onCall.id)).status).toBe('DISCONNECTED');
      expect((await getAgent(t, live.id)).status).toBe('AVAILABLE');
      expect(await attemptCounts(t, call.id)).toEqual({ MISSED: 1, RINGING: 1 }); // el fantasma deja de sonar
    });

    it('no le quita su llamada a un agente que la tiene en curso', async () => {
      const a = await createAgent(t);
      const ca = await connectAgent(t, a.id);
      const { call } = await inboundCall(t);
      await waitFor(() => ca.has('call:ringing'));
      await emitAck(ca.socket, 'call:accept', { callId: call.id });
      ca.socket.disconnect();
      await new Promise((r) => setTimeout(r, 200));

      await t.app.get(RealtimeGateway).reconcile();

      expect((await getAgent(t, a.id)).status).toBe('BUSY');
      expect((await getCall(t, call.id)).status).toBe('ASSIGNED');
    });
  });
});

describe('Agente caído en silencio (sin cierre limpio)', () => {
  let t: TestApp;
  const saved = { interval: config.socketPingIntervalMs, timeout: config.socketPingTimeoutMs };

  beforeAll(async () => {
    // pings rápidos para no esperar los segundos reales; se fijan antes de crear el servidor
    config.socketPingIntervalMs = 150;
    config.socketPingTimeoutMs = 150;
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
    config.socketPingIntervalMs = saved.interval;
    config.socketPingTimeoutMs = saved.timeout;
  });
  beforeEach(() => resetData(t));

  /** Deja de leer del socket de red: no contesta a los pings ni avisa que se va, igual que un corte de red. */
  const goSilent = (c: { socket: any }) => c.socket.io.engine.transport.ws._socket.pause();

  it('un agente disponible que deja de responder pasa a desconectado sin que nadie cierre su conexión', async () => {
    const a = await createAgent(t);
    const c = await connectAgent(t, a.id);
    expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');

    goSilent(c);
    await waitFor(async () => (await getAgent(t, a.id)).status === 'DISCONNECTED', 4000);
  });

  it('la llamada que le sonaba a un agente caído en silencio se le quita y sigue para los demás', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const ca = await connectAgent(t, a.id);
    const cb = await connectAgent(t, b.id);
    const { call } = await inboundCall(t);
    await waitFor(() => ca.has('call:ringing') && cb.has('call:ringing'));

    goSilent(ca);
    await waitFor(async () => (await attemptCounts(t, call.id)).MISSED === 1, 4000);

    expect(await eventTypes(t, call.id)).toContain('AGENT_DISCONNECTED');
    expect((await getCall(t, call.id)).status).toBe('RINGING'); // sigue sonando para B
    expect((await accept(t, call.id, b.id)).status).toBe(200);
  });
});
