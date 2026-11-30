import request from 'supertest';
import { config } from '../src/config';
import { FakeAi, FakeStt, FakeTts } from './fakes-ai';
import {
  TestApp,
  accept,
  apiWith,
  callerToken,
  connectAgent,
  connectCaller,
  createAgent,
  createCaller,
  createTestApp,
  emitAck,
  eventTypes,
  getAgent,
  getCall,
  resetData,
  waitFor,
} from './helpers';

describe('Llamantes: rol, llamadas desde el navegador, micrófono y audio en vivo', () => {
  const fakeAi = new FakeAi();
  const fakeTts = new FakeTts();
  const fakeStt = new FakeStt();
  let t: TestApp;
  const savedEnabled = config.aiEnabled;

  beforeAll(async () => {
    t = await createTestApp({ ai: fakeAi, tts: fakeTts, stt: fakeStt });
  });
  afterAll(async () => {
    config.aiEnabled = savedEnabled;
    await t.close();
  });
  beforeEach(async () => {
    await resetData(t);
    fakeAi.reset();
    fakeTts.reset();
    fakeStt.reset();
    config.aiEnabled = false;
  });

  const anon = () => request(t.app.getHttpServer());
  const asCaller = async (id: string) => apiWith(t.app.getHttpServer(), await callerToken(t, id));
  const aiOn = async () => {
    config.aiEnabled = true;
    await t.api.patch('/api/ai/settings').send({ enabled: true }).expect(200);
  };
  const place = (api: Awaited<ReturnType<typeof asCaller>>, body: object = {}) =>
    api.post('/api/caller/calls').send({ campaignId: 'AUTO-FL', product: 'AUTO', ...body });

  describe('administración y sesión', () => {
    it('el administrador crea, edita, desactiva y elimina llamantes', async () => {
      const c = await createCaller(t, { name: 'Ana', phone: '+13055550111' });
      expect((await t.api.get('/api/callers').expect(200)).body.map((x: any) => x.name)).toEqual(['Ana']);
      expect((await t.api.patch(`/api/callers/${c.id}`).send({ name: 'Ana María' }).expect(200)).body.name).toBe('Ana María');
      expect((await t.api.patch(`/api/callers/${c.id}`).send({ active: false }).expect(200)).body.active).toBe(false);
      await t.api.delete(`/api/callers/${c.id}`).expect(204);
      expect((await t.api.get('/api/callers').expect(200)).body).toEqual([]);
    });

    it('valida usuario, contraseña y teléfono, y no repite usuarios', async () => {
      await t.api.post('/api/callers').send({ name: 'X', username: 'AB', password: '123456' }).expect(400);
      await t.api.post('/api/callers').send({ name: 'X', username: 'xavier', password: '123' }).expect(400);
      await t.api.post('/api/callers').send({ name: 'X', username: 'xavier', password: '123456', phone: '555' }).expect(400);
      await t.api.post('/api/callers').send({ name: 'X', username: 'xavier', password: '123456' }).expect(201);
      const dup = await t.api.post('/api/callers').send({ name: 'Y', username: 'xavier', password: '123456' });
      expect(dup.status).toBe(409);
      expect(dup.body.outcome).toBe('USERNAME_TAKEN');
    });

    it('login propio: buenas y malas credenciales, y desactivado', async () => {
      const c = await createCaller(t);
      const cred = { username: c.username, password: '123456' };
      const ok = await anon().post('/api/auth/caller/login').send(cred).expect(200);
      expect(ok.body).toMatchObject({ role: 'caller', callerId: c.id });
      await anon().post('/api/auth/caller/login').send({ ...cred, password: 'mala-clave' }).expect(401);
      await anon().post('/api/auth/caller/login').send({ username: 'nadie', password: '123456' }).expect(401);
      // un agente o el administrador no entran por la puerta de los llamantes
      await anon().post('/api/auth/caller/login').send({ username: 'admin', password: 'admin123' }).expect(401);
      await t.api.patch(`/api/callers/${c.id}`).send({ active: false }).expect(200);
      await anon().post('/api/auth/caller/login').send(cred).expect(401);
    });

    it('el token de llamante solo sirve para lo suyo', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      await api.get('/api/callers').expect(403);
      await api.get('/api/agents').expect(403);
      await api.get('/api/stats').expect(403);
      await api.get('/api/providers').expect(403);
      await api.get('/api/ai/settings').expect(403);
      await api.post('/api/ai/test/llm').send({}).expect(403);
      await api.get('/api/caller/me').expect(200);
      // y ni el administrador ni un agente usan las rutas de llamantes
      await t.api.get('/api/caller/me').expect(403);
    });

    it('al desactivarlo o eliminarlo, su sesión deja de servir y su llamada se cuelga', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      expect(call.callerId).toBe(c.id);
      await t.api.patch(`/api/callers/${c.id}`).send({ active: false }).expect(200);
      expect((await getCall(t, call.id)).status).toBe('ABANDONED');
      await waitFor(async () => (await api.get('/api/caller/me')).status === 401);
    });

    it('eliminar a un llamante conserva el historial de sus llamadas', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      await api.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(200);
      await t.api.delete(`/api/callers/${c.id}`).expect(204);
      const kept = await getCall(t, call.id);
      expect(kept.id).toBe(call.id);
      expect(kept.caller_id).toBeNull();
    });
  });

  describe('marcar una llamada', () => {
    it('la llamada entra al motor de distribución, con el nombre y el número del llamante', async () => {
      const agent = await createAgent(t);
      const ag = await connectAgent(t, agent.id);
      const c = await createCaller(t, { name: 'Ana', phone: '+13055550111' });
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      expect(call).toMatchObject({ from: '+13055550111', callerName: 'Ana', status: 'RINGING' });
      await waitFor(() => ag.has('call:ringing'));
      expect((await api.get('/api/caller/me').expect(200)).body.call.id).toBe(call.id);
    });

    it('sin teléfono se genera un número estable', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const first = (await api.get('/api/caller/me').expect(200)).body.caller.phone;
      expect(first).toMatch(/^\+1305\d{7}$/);
      const { call } = (await place(api).expect(201)).body;
      expect(call.from).toBe(first);
    });

    it('no se puede marcar una segunda llamada mientras hay una en curso', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      await place(api).expect(201);
      const second = await place(api);
      expect(second.status).toBe(409);
      expect(second.body.outcome).toBe('ALREADY_IN_CALL');
    });

    it('valida campaña y producto', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      await place(api, { campaignId: 'NO-EXISTE' }).expect(400);
      await place(api, { product: 'NO-EXISTE' }).expect(400);
    });

    it('cuelga su propia llamada (y no la de otro)', async () => {
      const a = await createCaller(t);
      const b = await createCaller(t);
      const apiA = await asCaller(a.id);
      const apiB = await asCaller(b.id);
      const { call } = (await place(apiA).expect(201)).body;
      await apiB.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(404);
      await apiA.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(200);
      expect((await getCall(t, call.id)).status).toBe('ABANDONED');
      await apiA.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(409);
    });

    it('recibe en tiempo real cada cambio de su llamada', async () => {
      const agent = await createAgent(t);
      await connectAgent(t, agent.id);
      const c = await createCaller(t);
      const cl = await connectCaller(t, c.id);
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      await accept(t, call.id, agent.id);
      await waitFor(() => cl.received.some((r) => r.event === 'call:updated' && r.payload.status === 'ASSIGNED'));
      const assigned = cl.received.filter((r) => r.event === 'call:updated').pop()!.payload;
      expect(assigned.winnerName).toBe(agent.name);
      await api.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(200);
      await waitFor(() => cl.received.some((r) => r.event === 'call:updated' && r.payload.status === 'COMPLETED'));
      expect((await getAgent(t, agent.id)).status).toBe('AVAILABLE');
    });

    it('un llamante desactivado no puede abrir el WebSocket', async () => {
      const c = await createCaller(t);
      const token = await callerToken(t, c.id);
      await t.api.patch(`/api/callers/${c.id}`).send({ active: false }).expect(200);
      const { io } = await import('socket.io-client');
      const socket = io(t.url, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
      t.sockets.push(socket);
      const refused = await new Promise<boolean>((resolve) => {
        socket.on('error:auth', () => resolve(true));
        socket.on('connect', () => setTimeout(() => resolve(false), 300));
      });
      expect(refused).toBe(true);
    });
  });

  describe('con la agente IA y el micrófono', () => {
    it('«llamar a Leia» pasa la llamada directo a ella y no suena a los agentes', async () => {
      await aiOn();
      const agent = await createAgent(t);
      const ag = await connectAgent(t, agent.id);
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const res = (await place(api, { withAi: true }).expect(201)).body;
      expect(res.call.status).toBe('WITH_AI');
      expect(res.messages[0].text).toContain('Leia');
      expect(ag.has('call:ringing')).toBe(false);
    });

    it('si la IA está apagada, «llamar a Leia» falla sin dejar una llamada a medias', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const res = await place(api, { withAi: true });
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('AI_DISABLED');
      expect((await api.get('/api/caller/me').expect(200)).body.call).toBeNull();
    });

    it('el llamante conversa con Leia por texto y por micrófono (audio → texto → respuesta)', async () => {
      await aiOn();
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;

      fakeAi.reply = 'La prima mensual es accesible.';
      const typed = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'hola' }).expect(200)).body;
      expect(typed.reply.text).toBe('La prima mensual es accesible.');

      fakeStt.text = '¿cuánto cuesta al mes?';
      const spoken = await api
        .post(`/api/ai/calls/${call.id}/voice`)
        .set('Content-Type', 'audio/webm;codecs=opus')
        .send(Buffer.alloc(4000, 7))
        .expect(200);
      expect(spoken.body.transcript).toBe('¿cuánto cuesta al mes?');
      expect(spoken.body.caller.text).toBe('¿cuánto cuesta al mes?');
      expect(spoken.body.reply.role).toBe('agent');
      expect(fakeStt.calls[0]).toMatchObject({ size: 4000, mimeType: 'audio/webm;codecs=opus' });
      expect(fakeStt.calls[0].options.language).toBe('es');
      const sent = fakeAi.calls[fakeAi.calls.length - 1].messages;
      expect(sent[sent.length - 1]).toEqual({ role: 'user', content: '¿cuánto cuesta al mes?' });

      const transcript = (await api.get(`/api/ai/calls/${call.id}/messages`).expect(200)).body.messages;
      expect(transcript.map((m: any) => m.role)).toEqual(['agent', 'caller', 'agent', 'caller', 'agent']);

      const audio = await api.post('/api/ai/speech').send({ text: spoken.body.reply.text }).expect(200);
      expect(audio.headers['content-type']).toContain('audio/mpeg');
    });

    it('audio vacío, muy corto o que no se entiende: 422 sin gastar al modelo', async () => {
      await aiOn();
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      const send = (body: Buffer) => api.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(body);
      expect((await send(Buffer.alloc(10))).body.outcome).toBe('NO_SPEECH');
      fakeStt.text = '   ';
      const silent = await send(Buffer.alloc(4000));
      expect(silent.status).toBe(422);
      expect(silent.body.outcome).toBe('NO_SPEECH');
      fakeStt.text = '...';
      expect((await send(Buffer.alloc(4000))).status).toBe(422);
      expect(fakeAi.calls).toHaveLength(0);
    });

    it('si falla el reconocimiento de voz, responde 502 con el motivo y la conversación sigue por texto', async () => {
      await aiOn();
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      fakeStt.failWith = new Error('No se pudo conectar con el reconocimiento de voz: ECONNREFUSED');
      const res = await api.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(Buffer.alloc(4000));
      expect(res.status).toBe(502);
      expect(res.body.message).toContain('reconocimiento de voz');
      await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'hola' }).expect(200);
    });

    it('con la IA apagada no se llama al reconocimiento de voz', async () => {
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      const res = await api.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(Buffer.alloc(4000));
      expect(res.status).toBe(409);
      expect(fakeStt.calls).toHaveLength(0);
    });

    it('un llamante no toca la conversación de otro ni pasa llamadas a Leia por su cuenta', async () => {
      await aiOn();
      const a = await createCaller(t);
      const b = await createCaller(t);
      const apiA = await asCaller(a.id);
      const apiB = await asCaller(b.id);
      const { call } = (await place(apiA, { withAi: true }).expect(201)).body;
      await apiB.get(`/api/ai/calls/${call.id}/messages`).expect(404);
      await apiB.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'hola' }).expect(404);
      await apiB.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(Buffer.alloc(4000)).expect(404);
      await apiB.post('/api/ai/speech').send({ text: 'hola' }).expect(403); // B no está en una llamada con Leia
      await apiA.post(`/api/ai/calls/${call.id}/start`).send({}).expect(403);
    });

    it('el administrador también habla con Leia por micrófono desde Monitoreo', async () => {
      await aiOn();
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      fakeStt.text = 'buenas tardes';
      const res = await t.api.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(Buffer.alloc(4000)).expect(200);
      expect(res.body.transcript).toBe('buenas tardes');
    });

    it('con Leia, la llamada no usa el audio entre personas (rtc) aunque el llamante lo intente', async () => {
      await aiOn();
      const c = await createCaller(t);
      const cl = await connectCaller(t, c.id);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      const ack = await emitAck(cl.socket, 'rtc:signal', { callId: call.id, data: { type: 'offer', sdp: 'x' } });
      expect(ack).toEqual({ ok: false, code: 'NOT_IN_CALL' });
    });
  });

  describe('audio en vivo entre el llamante y el agente (señalización WebRTC)', () => {
    async function connected() {
      const agent = await createAgent(t);
      const ag = await connectAgent(t, agent.id);
      const c = await createCaller(t);
      const cl = await connectCaller(t, c.id);
      const api = await asCaller(c.id);
      const { call } = (await place(api).expect(201)).body;
      return { agent, ag, c, cl, api, call };
    }

    it('reenvía oferta, respuesta y candidatos entre las dos partes de una llamada asignada', async () => {
      const { agent, ag, cl, call } = await connected();
      await accept(t, call.id, agent.id);
      const offer = { type: 'offer', sdp: 'v=0 oferta' };
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id, data: offer })).toEqual({ ok: true });
      await waitFor(() => cl.received.some((r) => r.event === 'rtc:signal'));
      expect(cl.received.find((r) => r.event === 'rtc:signal')!.payload).toEqual({ callId: call.id, data: offer });

      const answer = { type: 'answer', sdp: 'v=0 respuesta' };
      expect(await emitAck(cl.socket, 'rtc:signal', { callId: call.id, data: answer })).toEqual({ ok: true });
      await waitFor(() => ag.received.some((r) => r.event === 'rtc:signal'));
      expect(ag.received.find((r) => r.event === 'rtc:signal')!.payload).toEqual({ callId: call.id, data: answer });

      const ice = { type: 'ice', candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host' } };
      expect(await emitAck(cl.socket, 'rtc:signal', { callId: call.id, data: ice })).toEqual({ ok: true });
      await waitFor(() => ag.received.filter((r) => r.event === 'rtc:signal').length === 2);
    });

    it('no reenvía nada antes de que el agente acepte ni después de colgar', async () => {
      const { agent, ag, cl, api, call } = await connected();
      const data = { type: 'offer', sdp: 'x' };
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id, data })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
      expect(await emitAck(cl.socket, 'rtc:signal', { callId: call.id, data })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
      await accept(t, call.id, agent.id);
      await api.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(200);
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id, data })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
    });

    it('un tercero (otro agente u otro llamante) no se mete en la llamada', async () => {
      const { agent, call } = await connected();
      await accept(t, call.id, agent.id);
      const other = await createAgent(t);
      const otherAgent = await connectAgent(t, other.id);
      const otherCaller = await createCaller(t);
      const otherCallerSocket = await connectCaller(t, otherCaller.id);
      const data = { type: 'offer', sdp: 'x' };
      expect(await emitAck(otherAgent.socket, 'rtc:signal', { callId: call.id, data })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
      expect(await emitAck(otherCallerSocket.socket, 'rtc:signal', { callId: call.id, data })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
    });

    it('valida el identificador y el tamaño del mensaje', async () => {
      const { agent, ag, call } = await connected();
      await accept(t, call.id, agent.id);
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: 'no-es-uuid', data: { type: 'offer' } })).toEqual({ ok: false, code: 'INVALID_CALL_ID' });
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id })).toEqual({ ok: false, code: 'INVALID_SIGNAL' });
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id, data: { type: 'offer', sdp: 'x'.repeat(30_000) } })).toEqual({ ok: false, code: 'INVALID_SIGNAL' });
    });

    it('una llamada que no es de un llamante (webhook) no admite señalización', async () => {
      const agent = await createAgent(t);
      const ag = await connectAgent(t, agent.id);
      const inbound = (await t.api.post('/api/calls/inbound').send({ providerCallId: 'CA-1', from: '+13055550100', campaignId: 'AUTO-FL', product: 'AUTO' })).body;
      await accept(t, inbound.call.id, agent.id);
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: inbound.call.id, data: { type: 'offer' } })).toEqual({ ok: false, code: 'NOT_IN_CALL' });
    });
  });

  describe('pasar de Leia a un agente', () => {
    async function withLeia(agentOverrides: Parameters<typeof createAgent>[1] = {}) {
      await aiOn();
      const agent = await createAgent(t, agentOverrides);
      const ag = await connectAgent(t, agent.id);
      const c = await createCaller(t);
      const cl = await connectCaller(t, c.id);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      return { agent, ag, c, cl, api, call };
    }

    it('al pedirlo por texto, la llamada vuelve a sonar a todos los agentes elegibles y quien acepta queda con la persona', async () => {
      const { agent, ag, cl, api, call } = await withLeia();
      const other = await createAgent(t);
      const otherAg = await connectAgent(t, other.id);
      fakeAi.reply = 'no debería usarse';

      const res = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'Quiero hablar con un agente, por favor' }).expect(200)).body;
      expect(res.transferred).toBe(true);
      expect(res.reply).toMatchObject({ role: 'agent', source: 'transfer' });
      expect(res.reply.text).toContain('te comunico con un agente');
      expect(res.call.status).toBe('RINGING');
      expect(fakeAi.calls).toHaveLength(0); // no se gastó el modelo
      // mientras suena a los agentes todavía puede oír lo que dijo Leia («te comunico con un agente»)
      await api.post('/api/ai/speech').send({ text: res.reply.text }).expect(200);

      await waitFor(() => ag.has('call:ringing') && otherAg.has('call:ringing'));
      expect(ag.received.find((r) => r.event === 'call:ringing')!.payload.fromAi).toBe(true);
      await waitFor(() => cl.received.some((r) => r.event === 'call:updated' && r.payload.status === 'RINGING'));

      await accept(t, call.id, agent.id);
      await waitFor(() => otherAg.has('call:taken'));
      const done = await getCall(t, call.id);
      expect(done.status).toBe('ASSIGNED');
      expect(done.winner_agent_id).toBe(agent.id);
      expect(done.transferred_at).not.toBeNull();

      // y ya pueden hablar: el audio en vivo se reenvía entre ellos
      expect(await emitAck(ag.socket, 'rtc:signal', { callId: call.id, data: { type: 'offer', sdp: 'x' } })).toEqual({ ok: true });
      await api.post('/api/ai/speech').send({ text: 'hola' }).expect(403); // ya habla con una persona: no con la voz de Leia
      const types = await eventTypes(t, call.id);
      expect(types).toEqual(expect.arrayContaining(['CALL_TO_AI', 'CALL_TRANSFERRED', 'DISTRIBUTION_STARTED', 'CALL_ASSIGNED']));
    });

    it('aunque la frase venga mal escrita o mal transcrita («me trasciere con un agente»)', async () => {
      const { ag, api, call } = await withLeia();
      const res = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'Me trasciere con un agente, por favor.' }).expect(200)).body;
      expect(res.transferred).toBe(true);
      expect(fakeAi.calls).toHaveLength(0);
      await waitFor(() => ag.has('call:ringing'));
    });

    it('si el modelo promete pasar la llamada sin que se lo pidan, no se transfiere solo: se vuelve una pregunta', async () => {
      const { ag, api, call } = await withLeia();
      fakeAi.reply = 'Entendido. Te estoy comunicando con un agente ahora mismo.';
      const res = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'necesito ayuda con otra cosa' }).expect(200)).body;
      expect(res.transferred).toBe(false);
      expect(res.reply.text).toContain('¿Quieres que te comunique con un agente?');
      expect(res.reply.detail.reason).toContain('prometió');
      expect((await getCall(t, call.id)).status).toBe('WITH_AI');
      expect(ag.has('call:ringing')).toBe(false);
      // y si responde que sí, entonces sí
      const yes = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'sí, por favor' }).expect(200)).body;
      expect(yes.transferred).toBe(true);
      await waitFor(() => ag.has('call:ringing'));
    });

    it('si Leia ofrece comunicarlo y la persona responde «sí», se transfiere; si solo lo ofrece, no', async () => {
      const { ag, api, call } = await withLeia();
      fakeAi.reply = 'No tengo ese dato. Si quieres, te comunico con uno de nuestros agentes.';
      const offer = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: '¿tienen seguro para motos?' }).expect(200)).body;
      expect(offer.transferred).toBe(false);
      expect((await getCall(t, call.id)).status).toBe('WITH_AI');
      expect(ag.has('call:ringing')).toBe(false);
      const yes = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'Sí, por favor' }).expect(200)).body;
      expect(yes.transferred).toBe(true);
      await waitFor(() => ag.has('call:ringing'));
    });

    it('también por micrófono (lo que dijo se transcribe y se reconoce el pedido)', async () => {
      const { ag, api, call } = await withLeia();
      fakeStt.text = 'pásame con una persona, por favor';
      const res = (await api.post(`/api/ai/calls/${call.id}/voice`).set('Content-Type', 'audio/webm').send(Buffer.alloc(4000)).expect(200)).body;
      expect(res.transcript).toBe('pásame con una persona, por favor');
      expect(res.transferred).toBe(true);
      await waitFor(() => ag.has('call:ringing'));
    });

    it('el botón «hablar con un agente» hace lo mismo sin escribir nada', async () => {
      const { ag, api, call } = await withLeia();
      const res = (await api.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(200)).body;
      expect(res.transferred).toBe(true);
      expect(res.call.status).toBe('RINGING');
      await waitFor(() => ag.has('call:ringing'));
    });

    it('si todos los agentes están ocupados, la llamada espera en cola y le suena al primero que se libere', async () => {
      const { agent, ag, api, call } = await withLeia({ status: 'BUSY' });
      const res = (await api.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(200)).body;
      expect(res.transferred).toBe(true);
      expect(res.call.status).toBe('QUEUED');
      expect(ag.has('call:ringing')).toBe(false);
      await t.api.patch(`/api/agents/${agent.id}`).send({ status: 'AVAILABLE' }).expect(200);
      await waitFor(() => ag.has('call:ringing'));
    });

    it('si no hay ningún agente conectado, Leia no suelta la llamada: lo dice y sigue atendiendo', async () => {
      await aiOn();
      const away = await createAgent(t, { status: 'DISCONNECTED' });
      expect(away.id).toBeTruthy();
      const c = await createCaller(t);
      const api = await asCaller(c.id);
      const { call } = (await place(api, { withAi: true }).expect(201)).body;
      const res = (await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'quiero hablar con un agente' }).expect(200)).body;
      expect(res.transferred).toBe(false);
      expect(res.reply.text).toContain('no hay agentes conectados');
      expect((await getCall(t, call.id)).status).toBe('WITH_AI');
      // la conversación continúa
      fakeAi.reply = 'Claro, dime tu duda.';
      expect((await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'hola otra vez' }).expect(200)).body.reply.text).toBe('Claro, dime tu duda.');
    });

    it('un agente solo ve la conversación previa de las llamadas que le suenan o ganó', async () => {
      const { agent, ag, api, call } = await withLeia();
      await api.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'hola, ¿cuánto cuesta?' }).expect(200);
      await api.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(200);
      await waitFor(() => ag.has('call:ringing'));
      const mine = apiWith(t.app.getHttpServer(), await (await import('./helpers')).agentToken(t, agent.id));
      const messages = (await mine.get(`/api/ai/calls/${call.id}/messages`).expect(200)).body.messages;
      expect(messages.map((m: any) => m.text)[1]).toBe('hola, ¿cuánto cuesta?');
      const stranger = await createAgent(t);
      const theirs = apiWith(t.app.getHttpServer(), await (await import('./helpers')).agentToken(t, stranger.id));
      await theirs.get(`/api/ai/calls/${call.id}/messages`).expect(403);
      await mine.post(`/api/ai/calls/${call.id}/messages`).send({ text: 'x' }).expect(403); // solo puede leer
    });

    it('no se puede transferir una llamada que no está con Leia, ni la de otro llamante', async () => {
      const { api, call } = await withLeia();
      const other = await createCaller(t);
      const otherApi = await asCaller(other.id);
      await otherApi.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(404);
      await api.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(200);
      const again = await api.post(`/api/ai/calls/${call.id}/transfer`).send({});
      expect(again.status).toBe(409);
      expect(again.body.outcome).toBe('NOT_WITH_AI');
    });

    it('si el llamante cuelga mientras suena a los agentes, se cancela como cualquier llamada', async () => {
      const { api, ag, call } = await withLeia();
      await api.post(`/api/ai/calls/${call.id}/transfer`).send({}).expect(200);
      await waitFor(() => ag.has('call:ringing'));
      await api.post(`/api/caller/calls/${call.id}/hangup`).send({}).expect(200);
      expect((await getCall(t, call.id)).status).toBe('ABANDONED');
      await waitFor(() => ag.received.some((r) => r.event === 'call:cancelled' && r.payload.reason === 'PROSPECT_HANGUP'));
    });

    it('si dos intentan transferir a la vez, solo una transferencia ocurre', async () => {
      const { ag, api, call } = await withLeia();
      const results = await Promise.all([1, 2, 3].map(() => api.post(`/api/ai/calls/${call.id}/transfer`).send({})));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(2);
      await waitFor(() => ag.received.filter((r) => r.event === 'call:ringing').length === 1);
    });
  });
});
