import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { DistributionService } from '../src/calls/distribution.service';
import { config } from '../src/config';
import { Db } from '../src/db/db.service';
import { ProvidersService } from '../src/providers/providers.service';
import { RedisService } from '../src/redis/redis.service';
import { AiProvider, SpeechRecognizer, SpeechSynthesizer } from '../src/ai/ai.ports';
import { TelephonyProvider } from '../src/telephony/telephony.port';

type Req = ReturnType<ReturnType<typeof request>['get']>;
export interface Api {
  get: (url: string) => Req;
  post: (url: string) => Req;
  patch: (url: string) => Req;
  put: (url: string) => Req;
  delete: (url: string) => Req;
}

/** Cliente HTTP que ya envía el token indicado. */
export function apiWith(server: any, token: string): Api {
  const auth = `Bearer ${token}`;
  return {
    get: (url) => request(server).get(url).set('Authorization', auth),
    post: (url) => request(server).post(url).set('Authorization', auth),
    patch: (url) => request(server).patch(url).set('Authorization', auth),
    put: (url) => request(server).put(url).set('Authorization', auth),
    delete: (url) => request(server).delete(url).set('Authorization', auth),
  };
}

export interface TestApp {
  app: INestApplication;
  /** Sesión de administrador: es la que usan las pruebas salvo que digan otra cosa. */
  api: Api;
  adminToken: string;
  url: string;
  db: Db;
  redis: RedisService;
  distribution: DistributionService;
  sockets: Socket[];
  close: () => Promise<void>;
}

export async function createTestApp(
  opts: { telephony?: TelephonyProvider; ai?: AiProvider; tts?: SpeechSynthesizer; stt?: SpeechRecognizer } = {},
): Promise<TestApp> {
  // Por defecto las pruebas no esperan el periodo de gracia; las que lo prueban lo activan.
  config.disconnectGraceMs = 0;
  config.startupReconcileMs = 0; // la conciliación al arrancar tiene su propia prueba
  let builder = Test.createTestingModule({ imports: [AppModule] });
  // Cambiar de proveedor telefónico es cambiar esta pieza; el resto del sistema no se entera.
  if (opts.telephony) builder = builder.overrideProvider(TelephonyProvider).useValue(opts.telephony);
  if (opts.ai) builder = builder.overrideProvider(AiProvider).useValue(opts.ai);
  if (opts.tts) builder = builder.overrideProvider(SpeechSynthesizer).useValue(opts.tts);
  if (opts.stt) builder = builder.overrideProvider(SpeechRecognizer).useValue(opts.stt);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.listen(0);
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const db = app.get(Db);

  // Las pruebas vacían las tablas: solo se permite sobre una base cuyo nombre incluya "test".
  const { rows } = await db.query('SELECT current_database() AS name');
  if (!String(rows[0].name).includes('test')) {
    throw new Error(`Las pruebas solo corren contra una base "test", no contra "${rows[0].name}"`);
  }

  const login = await request(app.getHttpServer())
    .post('/api/auth/admin/login')
    .send({ username: config.adminUser, password: config.adminPassword });
  if (login.status !== 200) throw new Error('No se pudo iniciar sesión como administrador');
  const adminToken: string = login.body.token;

  const sockets: Socket[] = [];
  const t: TestApp = {
    app,
    api: apiWith(app.getHttpServer(), adminToken),
    adminToken,
    url: `http://127.0.0.1:${port}`,
    db,
    redis: app.get(RedisService),
    distribution: app.get(DistributionService),
    sockets,
    close: async () => {
      sockets.forEach((s) => s.disconnect());
      await app.close();
    },
  };
  return t;
}

/**
 * Vacía todas las tablas entre pruebas. El motor deja tareas en segundo plano (avisos al proveedor, eventos, cola) que
 * pueden seguir escribiendo un instante después de que la prueba termina; si el TRUNCATE coincide con una de ellas
 * Postgres aborta uno de los dos por «deadlock». No es un problema del producto (en producción nadie trunca): se reintenta.
 */
export async function resetData(t: TestApp) {
  const sql =
    'TRUNCATE callbacks, callers, ai_messages, ai_chunks, ai_documents, ai_settings, call_events, call_attempts, calls, agents, campaigns, products, phone_numbers, app_meta, telephony_providers, provider_changes RESTART IDENTITY CASCADE';
  for (let attempt = 1; ; attempt++) {
    try {
      await t.db.query(sql);
      break;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (attempt >= 8 || (code !== '40P01' && code !== '40001')) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
  await new Promise((r) => setTimeout(r, 0));
  await t.db.seedCatalog(); // vuelve el catálogo inicial: 3 campañas, 4 productos y 3 números
  await t.app.get(ProvidersService).ensureDefaults(); // vuelve a quedar solo «Simulado», activo
  const keys = [...(await t.redis.client.keys('inbound:*')), ...(await t.redis.client.keys('login:fail:*'))];
  if (keys.length) await t.redis.client.del(...keys);
}

export const AGENT_PASSWORD = '123456';
const credentials = new Map<string, { username: string; password: string }>();

export async function createAgent(
  t: TestApp,
  overrides: Partial<{ name: string; status: string; campaigns: string[]; products: string[] }> = {},
) {
  const username = `agente.${randomUUID().slice(0, 8)}`;
  const res = await t.api.post('/api/agents').send({
    name: overrides.name ?? `Agente ${randomUUID().slice(0, 6)}`,
    username,
    password: AGENT_PASSWORD,
    status: overrides.status ?? 'AVAILABLE',
    campaigns: overrides.campaigns ?? ['AUTO-FL'],
    products: overrides.products ?? ['AUTO'],
  });
  expect(res.status).toBe(201);
  credentials.set(res.body.id, { username, password: AGENT_PASSWORD });
  return res.body as { id: string; name: string; status: string; username: string };
}

/** Inicia sesión como ese agente y devuelve su token. */
export async function agentToken(t: TestApp, agentId: string): Promise<string> {
  const cred = credentials.get(agentId)!;
  const res = await request(t.app.getHttpServer()).post('/api/auth/agent/login').send(cred);
  expect(res.status).toBe(200);
  return res.body.token;
}

export async function inboundCall(
  t: TestApp,
  overrides: Partial<{ providerCallId: string; campaignId: string; product: string; from: string }> = {},
) {
  const res = await t.api.post('/api/calls/inbound').send({
    providerCallId: overrides.providerCallId ?? `CA${randomUUID()}`,
    from: overrides.from ?? '+13055550100',
    campaignId: overrides.campaignId ?? 'AUTO-FL',
    product: overrides.product ?? 'AUTO',
  });
  expect([200, 201]).toContain(res.status);
  return res.body as { call: any; duplicate: boolean };
}

/** Crea un proveedor desde la API de administración y devuelve su vista. */
export async function createProvider(
  t: TestApp,
  body: { type: string; name: string; slug?: string; config?: Record<string, string> },
) {
  const res = await t.api.post('/api/providers').send(body);
  expect(res.status).toBe(201);
  return res.body as { id: string; slug: string; ready: boolean; active: boolean; missing: string[] };
}

export async function activateProvider(t: TestApp, id: string, force = false) {
  const res = await t.api.post(`/api/providers/${id}/activate`).send({ force });
  expect(res.status).toBe(200);
  return res.body;
}

export const accept = (t: TestApp, callId: string, agentId: string) =>
  t.api.post(`/api/calls/${callId}/accept`).send({ agentId });

export const reject = (t: TestApp, callId: string, agentId: string) =>
  t.api.post(`/api/calls/${callId}/reject`).send({ agentId });

export const hangup = (t: TestApp, callId: string, by: 'prospect' | 'agent') =>
  t.api.post(`/api/calls/${callId}/hangup`).send({ by });

export async function getCall(t: TestApp, id: string) {
  const { rows } = await t.db.query('SELECT * FROM calls WHERE id = $1', [id]);
  return rows[0];
}

export async function getAgent(t: TestApp, id: string) {
  const { rows } = await t.db.query('SELECT * FROM agents WHERE id = $1', [id]);
  return rows[0];
}

export async function attemptCounts(t: TestApp, callId: string) {
  const { rows } = await t.db.query(
    'SELECT status, count(*)::int AS n FROM call_attempts WHERE call_id = $1 GROUP BY status',
    [callId],
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
}

export async function eventTypes(t: TestApp, callId: string) {
  const { rows } = await t.db.query('SELECT type FROM call_events WHERE call_id = $1 ORDER BY id', [
    callId,
  ]);
  return rows.map((r) => r.type as string);
}

/** Obliga a que la llamada ya esté vencida, sin esperar el tiempo real. */
export async function expireNow(t: TestApp, callId: string) {
  await t.db.query(
    `UPDATE calls SET ring_deadline = clock_timestamp() - interval '1 second' WHERE id = $1`,
    [callId],
  );
}

export async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor: se agotó el tiempo');
    await new Promise((r) => setTimeout(r, 25));
  }
}

export interface Client {
  socket: Socket;
  received: { event: string; payload: any }[];
  has: (event: string) => boolean;
}

function connect(t: TestApp, auth: Record<string, unknown>, events: string[]): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = io(t.url, { auth, transports: ['websocket'], forceNew: true, reconnection: false });
    t.sockets.push(socket);
    const received: Client['received'] = [];
    for (const event of events) socket.on(event, (payload) => received.push({ event, payload }));
    socket.on('connect', () =>
      resolve({ socket, received, has: (e) => received.some((r) => r.event === e) }),
    );
    socket.on('connect_error', reject);
  });
}

const AGENT_EVENTS = ['call:ringing', 'call:taken', 'call:assigned', 'call:cancelled', 'agent:updated', 'rtc:signal'];
const CALLER_EVENTS = ['call:updated', 'rtc:signal'];
const MONITOR_EVENTS = ['call:updated', 'agent:updated', 'agent:removed', 'stats:updated'];

export const connectAgent = async (t: TestApp, agentId: string) =>
  connect(t, { token: await agentToken(t, agentId) }, AGENT_EVENTS);

const callerCredentials = new Map<string, { username: string; password: string }>();

export async function createCaller(t: TestApp, overrides: Partial<{ name: string; phone: string }> = {}) {
  const username = `llamante.${randomUUID().slice(0, 8)}`;
  const res = await t.api.post('/api/callers').send({
    name: overrides.name ?? `Llamante ${randomUUID().slice(0, 6)}`,
    username,
    password: AGENT_PASSWORD,
    ...(overrides.phone ? { phone: overrides.phone } : {}),
  });
  expect(res.status).toBe(201);
  callerCredentials.set(res.body.id, { username, password: AGENT_PASSWORD });
  return res.body as { id: string; name: string; username: string };
}

export async function callerToken(t: TestApp, callerId: string): Promise<string> {
  const res = await request(t.app.getHttpServer()).post('/api/auth/caller/login').send(callerCredentials.get(callerId)!);
  expect(res.status).toBe(200);
  return res.body.token;
}

export const connectCaller = async (t: TestApp, callerId: string) =>
  connect(t, { token: await callerToken(t, callerId) }, CALLER_EVENTS);

export const connectMonitor = (t: TestApp) => connect(t, { token: t.adminToken }, MONITOR_EVENTS);

export const emitAck = (socket: Socket, event: string, body: unknown) =>
  new Promise<any>((resolve) => socket.emit(event, body, resolve));
