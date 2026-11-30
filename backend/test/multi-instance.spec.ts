import { AddressInfo } from 'net';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { DistributionService } from '../src/calls/distribution.service';
import {
  TestApp,
  agentToken,
  apiWith,
  createAgent,
  createTestApp,
  emitAck,
  expireNow,
  getAgent,
  getCall,
  resetData,
  waitFor,
} from './helpers';

/**
 * Dos copias del servidor (dos «instancias») sobre la MISMA base de datos y el MISMO Redis, como estarían detrás de un
 * balanceador. Demuestra que la asignación única, los avisos en tiempo real y el barrido de llamadas vencidas siguen
 * bien cuando los agentes, el panel y las llamadas entran por instancias distintas.
 */
describe('Dos instancias del servidor a la vez', () => {
  let a: TestApp; // instancia A (la de siempre en las pruebas)
  let b: { url: string; api: ReturnType<typeof apiWith>; distribution: DistributionService; close: () => Promise<void> };
  const sockets: Socket[] = [];

  beforeAll(async () => {
    a = await createTestApp();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.listen(0);
    const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    b = { url, api: apiWith(app.getHttpServer(), a.adminToken), distribution: app.get(DistributionService), close: () => app.close() };
  });
  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    await b.close();
    await a.close();
  });
  beforeEach(() => resetData(a));
  afterEach(() => {
    sockets.splice(0).forEach((s) => s.disconnect());
  });

  /** Conecta un agente al servidor indicado y anota lo que recibe. */
  async function connectTo(url: string, agentId: string) {
    const socket = io(url, { auth: { token: await agentToken(a, agentId) }, transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    const received: { event: string; payload: any }[] = [];
    for (const event of ['call:ringing', 'call:taken', 'call:assigned', 'call:cancelled']) socket.on(event, (payload) => received.push({ event, payload }));
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    return { socket, received, has: (e: string) => received.some((r) => r.event === e) };
  }

  const inboundVia = (api: { post: (u: string) => any }, id = `CA${Math.random().toString(36).slice(2)}`) =>
    api.post('/api/calls/inbound').send({ providerCallId: id, from: '+13055550100', campaignId: 'AUTO-FL', product: 'AUTO' });

  it('una llamada que entra por B le suena al agente conectado a A (el aviso cruza entre instancias)', async () => {
    const agent = await createAgent(a);
    const client = await connectTo(a.url, agent.id);
    const res = await inboundVia(b.api);
    expect(res.status).toBe(201);
    await waitFor(() => client.has('call:ringing'));
    expect(client.received[0].payload.callId).toBe(res.body.call.id);
  });

  it('el panel conectado a A ve en vivo los cambios que ocurren en B', async () => {
    const agent = await createAgent(a);
    await connectTo(a.url, agent.id);
    const monitor = io(a.url, { auth: { token: a.adminToken }, transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(monitor);
    const updates: any[] = [];
    monitor.on('call:updated', (c) => updates.push(c));
    await new Promise<void>((r) => monitor.on('connect', () => r()));

    const { body } = await inboundVia(b.api);
    await waitFor(() => updates.some((u) => u.id === body.call.id && u.status === 'RINGING'));
    await b.api.post(`/api/calls/${body.call.id}/hangup`).send({ by: 'prospect' }).expect(200);
    await waitFor(() => updates.some((u) => u.id === body.call.id && u.status === 'ABANDONED'));
  });

  it('colgar por B cancela el timbre del agente conectado a A', async () => {
    const agent = await createAgent(a);
    const client = await connectTo(a.url, agent.id);
    const { body } = await inboundVia(b.api);
    await waitFor(() => client.has('call:ringing'));
    await b.api.post(`/api/calls/${body.call.id}/hangup`).send({ by: 'prospect' }).expect(200);
    await waitFor(() => client.received.some((r) => r.event === 'call:cancelled' && r.payload.reason === 'PROSPECT_HANGUP'));
  });

  it('agentes conectados a instancias distintas aceptan a la vez por instancias distintas: gana uno solo (25 rondas)', async () => {
    const agents = await Promise.all([createAgent(a), createAgent(a), createAgent(a), createAgent(a)]);
    // los agentes 0 y 1 aceptan por A; los agentes 2 y 3, por B (con su propio token)
    const viaB = await Promise.all(agents.slice(2).map(async (ag) => agentToken(a, ag.id)));
    // un agente conectado a cada instancia, para que el aviso y la cancelación crucen
    await connectTo(a.url, agents[0].id);
    await connectTo(b.url, agents[2].id);

    for (let round = 0; round < 25; round++) {
      for (const ag of agents) await a.db.query(`UPDATE agents SET status = 'AVAILABLE' WHERE id = $1`, [ag.id]);
      const { body } = await inboundVia(a.api);
      const callId = body.call.id;
      const results = await Promise.all([
        request(a.app.getHttpServer()).post(`/api/calls/${callId}/accept`).set('Authorization', `Bearer ${await agentToken(a, agents[0].id)}`).send({}),
        request(a.app.getHttpServer()).post(`/api/calls/${callId}/accept`).set('Authorization', `Bearer ${await agentToken(a, agents[1].id)}`).send({}),
        request(b.url).post(`/api/calls/${callId}/accept`).set('Authorization', `Bearer ${viaB[0]}`).send({}),
        request(b.url).post(`/api/calls/${callId}/accept`).set('Authorization', `Bearer ${viaB[1]}`).send({}),
      ]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 200)) expect(r.body.outcome).toBe('ALREADY_TAKEN');
      const { rows } = await a.db.query(`SELECT count(*)::int AS n FROM call_attempts WHERE call_id = $1 AND status = 'ACCEPTED'`, [callId]);
      expect(rows[0].n).toBe(1);
      await a.api.post(`/api/calls/${callId}/hangup`).send({ by: 'agent' }).expect(200);
    }
  }, 60_000);

  it('el mismo evento del proveedor repetido a la vez por las dos instancias crea una sola llamada', async () => {
    await createAgent(a);
    const providerCallId = 'CA-duplicado-entre-instancias';
    const results = await Promise.all([inboundVia(a.api, providerCallId), inboundVia(b.api, providerCallId), inboundVia(a.api, providerCallId), inboundVia(b.api, providerCallId)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    const { rows } = await a.db.query(`SELECT count(*)::int AS n FROM calls WHERE provider_call_id = $1`, [providerCallId]);
    expect(rows[0].n).toBe(1);
  });

  it('las dos instancias barren a la vez una llamada vencida y solo una la procesa', async () => {
    const agent = await createAgent(a);
    await connectTo(a.url, agent.id);
    const { body } = await inboundVia(a.api);
    await expireNow(a, body.call.id);
    const [x, y] = await Promise.all([a.distribution.sweep(), b.distribution.sweep()]);
    expect((await getCall(a, body.call.id)).status).toBe('NO_ANSWER');
    expect(x + y).toBeGreaterThanOrEqual(1);
    const { rows } = await a.db.query(`SELECT count(*)::int AS n FROM call_events WHERE call_id = $1 AND type = 'CALL_NO_ANSWER'`, [body.call.id]);
    expect(rows[0].n).toBe(1);
  });

  it('el estado de «conectado» se ve entre instancias: colgar por B con el agente conectado a A lo deja disponible', async () => {
    const agent = await createAgent(a);
    const client = await connectTo(a.url, agent.id);
    const { body } = await inboundVia(a.api);
    await waitFor(() => client.has('call:ringing'));
    await request(a.app.getHttpServer()).post(`/api/calls/${body.call.id}/accept`).set('Authorization', `Bearer ${await agentToken(a, agent.id)}`).send({}).expect(200);
    await b.api.post(`/api/calls/${body.call.id}/hangup`).send({ by: 'agent' }).expect(200);
    expect((await getAgent(a, agent.id)).status).toBe('AVAILABLE'); // B vio que el agente sigue conectado a A
  });

  it('la confirmación de recepción llega por la instancia donde está el agente aunque la llamada entró por la otra', async () => {
    const agent = await createAgent(a);
    const client = await connectTo(b.url, agent.id);
    const { body } = await inboundVia(a.api);
    await waitFor(() => client.has('call:ringing'));
    expect(await emitAck(client.socket, 'call:received', { callId: body.call.id })).toEqual({ ok: true });
  });

  it('un token emitido por una instancia vale en la otra', async () => {
    const agent = await createAgent(a);
    const token = await agentToken(a, agent.id);
    await request(b.url).get(`/api/agents/${agent.id}`).set('Authorization', `Bearer ${token}`).expect(200);
  });
});
