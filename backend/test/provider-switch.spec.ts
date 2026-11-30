import { createHmac, generateKeyPairSync, sign } from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import {
  TestApp,
  accept,
  activateProvider,
  agentToken,
  apiWith,
  createAgent,
  createProvider,
  createTestApp,
  eventTypes,
  getAgent,
  getCall,
  hangup,
  resetData,
  waitFor,
} from './helpers';

/** API falsa del proveedor: anota lo que el sistema le manda y responde lo que la prueba indique. */
interface Recorded {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
function startFakeApi() {
  const requests: Recorded[] = [];
  let status = 200;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(status >= 400 ? '{"error":"fallo simulado"}' : '{}');
    });
  });
  return new Promise<{
    url: string;
    requests: Recorded[];
    failWith: (s: number) => void;
    close: () => Promise<void>;
  }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        requests,
        failWith: (s) => (status = s),
        close: () => new Promise((r) => server.close(() => r())),
      }),
    ),
  );
}

const AUTO_NUMBER = '+13055550001';
const AGENT_PHONE = '+13055550123';
const URL_BASE = 'https://ecomfy.example';

async function withPhone(t: TestApp, phone: string | null) {
  const agent = await createAgent(t);
  if (phone) await t.api.patch(`/api/agents/${agent.id}`).send({ phone }).expect(200);
  return agent;
}

// ===================================================================== TWILIO Y TELNYX
describe('Proveedores reales (Twilio y Telnyx) creados desde el administrador, contra una API falsa', () => {
  const TW_TOKEN = 'token-twilio';
  const TW_SID = 'AC1234567890';
  const TX_KEY = 'KEY-telnyx';
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const TX_PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');

  let fakeTw: Awaited<ReturnType<typeof startFakeApi>>;
  let fakeTx: Awaited<ReturnType<typeof startFakeApi>>;
  let t: TestApp;

  beforeAll(async () => {
    fakeTw = await startFakeApi();
    fakeTx = await startFakeApi();
    t = await createTestApp(); // sin sustituir nada: el sistema usa los adaptadores reales de cada tipo
  });
  afterAll(async () => {
    await t.close();
    await fakeTw.close();
    await fakeTx.close();
  });
  beforeEach(async () => {
    await resetData(t);
    for (const f of [fakeTw, fakeTx]) {
      f.requests.length = 0;
      f.failWith(200);
    }
  });

  /** Crea los dos proveedores desde la API de administración (ninguno activo todavía). */
  const createBoth = async () => {
    const tw = await createProvider(t, {
      type: 'twilio',
      name: 'Twilio',
      slug: 'twilio',
      config: { publicBaseUrl: URL_BASE, accountSid: TW_SID, authToken: TW_TOKEN, apiBase: fakeTw.url },
    });
    const tx = await createProvider(t, {
      type: 'telnyx',
      name: 'Telnyx',
      slug: 'telnyx',
      config: { publicBaseUrl: URL_BASE, apiKey: TX_KEY, publicKey: TX_PUBLIC, apiBase: fakeTx.url },
    });
    return { tw, tx };
  };
  const useTwilio = async () => {
    const { tw } = await createBoth();
    await activateProvider(t, tw.id);
  };
  const useTelnyx = async () => {
    const { tx } = await createBoth();
    await activateProvider(t, tx.id);
  };

  const server = () => t.app.getHttpServer();
  const callId = async (sid: string) =>
    (await t.db.query('SELECT id FROM calls WHERE provider_call_id = $1', [sid])).rows[0].id as string;
  const callsCount = async () => (await t.db.query('SELECT count(*)::int AS n FROM calls')).rows[0].n as number;

  // ------------------------------------------------------------- Twilio
  describe('Twilio', () => {
    beforeEach(useTwilio);

    const webhook = (kind: 'voice' | 'status', params: Record<string, string>) => {
      const path = `/api/webhooks/twilio/${kind}`;
      const signature = createHmac('sha1', TW_TOKEN)
        .update(URL_BASE + path + Object.keys(params).sort().map((k) => k + params[k]).join(''))
        .digest('base64');
      return request(server()).post(path).set('X-Twilio-Signature', signature).type('form').send(params);
    };
    const incoming = (sid: string) =>
      webhook('voice', { CallSid: sid, From: '+13055559999', To: AUTO_NUMBER, CallStatus: 'ringing' });

    it('al entrar la llamada no se manda ninguna orden: el TwiML ya la contestó', async () => {
      await withPhone(t, AGENT_PHONE);
      const res = await incoming('CA-tw-1').expect(200);
      expect(res.text).toContain('<Response>');
      expect(fakeTw.requests).toHaveLength(0);
    });

    it('cuando un agente gana, se redirige la llamada del prospecto al teléfono del agente', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await incoming('CA-tw-2').expect(200);
      await accept(t, await callId('CA-tw-2'), a.id).expect(200);

      await waitFor(() => fakeTw.requests.length === 1);
      const r = fakeTw.requests[0];
      expect(r.method).toBe('POST');
      expect(r.url).toBe(`/2010-04-01/Accounts/${TW_SID}/Calls/CA-tw-2.json`);
      expect(r.headers.authorization).toBe(`Basic ${Buffer.from(`${TW_SID}:${TW_TOKEN}`).toString('base64')}`);
      expect(r.headers['content-type']).toContain('application/x-www-form-urlencoded');
      expect(new URLSearchParams(r.body).get('Twiml')).toContain(`<Dial>${AGENT_PHONE}</Dial>`);
    });

    it('cuando el agente termina la llamada, se corta del lado de Twilio', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await incoming('CA-tw-3').expect(200);
      const id = await callId('CA-tw-3');
      await accept(t, id, a.id).expect(200);
      await waitFor(() => fakeTw.requests.length === 1);

      await hangup(t, id, 'agent').expect(200);
      await waitFor(() => fakeTw.requests.length === 2);
      expect(fakeTw.requests[1].url).toBe(`/2010-04-01/Accounts/${TW_SID}/Calls/CA-tw-3.json`);
      expect(new URLSearchParams(fakeTw.requests[1].body).get('Status')).toBe('completed');
    });

    it('si cuelga el prospecto (Twilio avisa), no se le devuelve una orden de colgar', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await incoming('CA-tw-4').expect(200);
      const id = await callId('CA-tw-4');
      await accept(t, id, a.id).expect(200);
      await waitFor(() => fakeTw.requests.length === 1);

      await webhook('status', { CallSid: 'CA-tw-4', CallStatus: 'completed' }).expect(200);
      expect((await getCall(t, id)).status).toBe('COMPLETED');
      await new Promise((r) => setTimeout(r, 150));
      expect(fakeTw.requests).toHaveLength(1);
    });

    it('si Twilio falla, queda registrado en la llamada y la asignación no se deshace', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await incoming('CA-tw-5').expect(200);
      const id = await callId('CA-tw-5');
      fakeTw.failWith(500);

      await accept(t, id, a.id).expect(200);

      await waitFor(async () => (await eventTypes(t, id)).includes('PROVIDER_ERROR'));
      const { rows } = await t.db.query(`SELECT detail FROM call_events WHERE call_id = $1 AND type = 'PROVIDER_ERROR'`, [id]);
      expect(rows[0].detail).toMatchObject({ operation: 'bridge' });
      expect(rows[0].detail.message).toContain('500');
      expect((await getCall(t, id)).status).toBe('ASSIGNED');
      expect((await getAgent(t, a.id)).status).toBe('BUSY');
    });

    it('si el agente no tiene teléfono, se registra el error y no se llama a Twilio', async () => {
      const a = await withPhone(t, null);
      await incoming('CA-tw-6').expect(200);
      const id = await callId('CA-tw-6');

      await accept(t, id, a.id).expect(200);

      await waitFor(async () => (await eventTypes(t, id)).includes('PROVIDER_ERROR'));
      const { rows } = await t.db.query(`SELECT detail FROM call_events WHERE call_id = $1 AND type = 'PROVIDER_ERROR'`, [id]);
      expect(rows[0].detail.message).toContain('no tiene teléfono');
      expect(fakeTw.requests).toHaveLength(0);
      expect((await getCall(t, id)).status).toBe('ASSIGNED');
    });

    it('un aviso de estado enviado a la ruta de voz no se confunde con una llamada nueva', async () => {
      await withPhone(t, AGENT_PHONE);
      await incoming('CA-tw-7').expect(200);
      await webhook('voice', { CallSid: 'CA-tw-7', From: '+13055559999', To: AUTO_NUMBER, CallStatus: 'completed' }).expect(200);
      const { rows } = await t.db.query('SELECT status FROM calls');
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('ABANDONED');
    });

    it('los webhooks de Telnyx no se atienden mientras el activo es Twilio', async () => {
      const res = await request(server()).post('/api/webhooks/telnyx/voice').type('form').send({ CallSid: 'x', To: AUTO_NUMBER });
      expect(res.status).toBe(404);
      expect(res.body.message).toContain('no está activo');
    });
  });

  // ------------------------------------------------------------- Telnyx
  describe('Telnyx', () => {
    beforeEach(useTelnyx);

    const initiated = (id: string, over: Record<string, string> = {}) =>
      JSON.stringify({
        data: {
          event_type: 'call.initiated',
          id: `evt-${id}`,
          payload: { call_control_id: id, direction: 'incoming', from: '+13055559999', to: AUTO_NUMBER, state: 'parked', ...over },
        },
      });
    const hungUp = (id: string) =>
      JSON.stringify({ data: { event_type: 'call.hangup', payload: { call_control_id: id, hangup_cause: 'normal_clearing' } } });

    const stamp = () => String(Math.floor(Date.now() / 1000));
    const signedFor = (raw: string, ts = stamp()) => ({
      ts,
      sig: sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'),
    });
    const post = (raw: string, headers?: { sig?: string; ts?: string }) => {
      const { ts, sig } = signedFor(raw, headers?.ts);
      return request(server())
        .post('/api/webhooks/telnyx/voice')
        .set('Content-Type', 'application/json')
        .set('telnyx-timestamp', headers?.ts ?? ts)
        .set('telnyx-signature-ed25519', headers?.sig ?? sig)
        .send(raw);
    };

    it('la llamada entrante firmada entra al motor y se contesta con una orden `answer`', async () => {
      await withPhone(t, AGENT_PHONE);
      await post(initiated('v3:call-1')).expect(200);

      const { rows } = await t.db.query(`SELECT status, campaign_id, product FROM calls WHERE provider_call_id = 'v3:call-1'`);
      expect(rows[0]).toMatchObject({ status: 'RINGING', campaign_id: 'AUTO-FL', product: 'AUTO' });
      await waitFor(() => fakeTx.requests.length === 1);
      expect(fakeTx.requests[0].method).toBe('POST');
      expect(fakeTx.requests[0].url).toBe('/v2/calls/v3%3Acall-1/actions/answer');
      expect(fakeTx.requests[0].headers.authorization).toBe(`Bearer ${TX_KEY}`);
    });

    it('el reenvío del mismo evento no duplica la llamada ni vuelve a contestar', async () => {
      await withPhone(t, AGENT_PHONE);
      const raw = initiated('v3:call-2');
      await Promise.all([post(raw), post(raw), post(raw)]);

      expect(await callsCount()).toBe(1);
      await new Promise((r) => setTimeout(r, 200));
      expect(fakeTx.requests.filter((r) => r.url.endsWith('/actions/answer'))).toHaveLength(1);
    });

    it('cuando un agente gana, se transfiere la llamada a su teléfono', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await post(initiated('v3:call-3')).expect(200);
      await accept(t, await callId('v3:call-3'), a.id).expect(200);

      await waitFor(() => fakeTx.requests.some((r) => r.url.endsWith('/actions/transfer')));
      const transfer = fakeTx.requests.find((r) => r.url.endsWith('/actions/transfer'))!;
      expect(transfer.url).toBe('/v2/calls/v3%3Acall-3/actions/transfer');
      expect(JSON.parse(transfer.body)).toEqual({ to: AGENT_PHONE });
      expect(transfer.headers.authorization).toBe(`Bearer ${TX_KEY}`);
    });

    it('cuando el agente termina, se manda `hangup`; cuando cuelga el prospecto (call.hangup) no', async () => {
      const a = await withPhone(t, AGENT_PHONE);
      await post(initiated('v3:call-4')).expect(200);
      const id = await callId('v3:call-4');
      await accept(t, id, a.id).expect(200);
      await waitFor(() => fakeTx.requests.some((r) => r.url.endsWith('/actions/transfer')));
      await hangup(t, id, 'agent').expect(200);
      await waitFor(() => fakeTx.requests.some((r) => r.url.endsWith('/actions/hangup')));

      await t.api.patch(`/api/agents/${a.id}`).send({ status: 'AVAILABLE' }).expect(200);
      fakeTx.requests.length = 0;
      await post(initiated('v3:call-5')).expect(200);
      const id2 = await callId('v3:call-5');
      await accept(t, id2, a.id).expect(200);
      await post(hungUp('v3:call-5')).expect(200);
      expect((await getCall(t, id2)).status).toBe('COMPLETED');
      await new Promise((r) => setTimeout(r, 200));
      expect(fakeTx.requests.filter((r) => r.url.endsWith('/actions/hangup'))).toHaveLength(0);
    });

    it('si Telnyx falla o el agente no tiene teléfono, queda registrado y la asignación sigue', async () => {
      const withoutPhone = await withPhone(t, null);
      await post(initiated('v3:call-6')).expect(200);
      const id = await callId('v3:call-6');
      await accept(t, id, withoutPhone.id).expect(200);
      await waitFor(async () => (await eventTypes(t, id)).includes('PROVIDER_ERROR'));
      expect((await getCall(t, id)).status).toBe('ASSIGNED');
      expect(fakeTx.requests.some((r) => r.url.endsWith('/actions/transfer'))).toBe(false);

      await t.api.patch(`/api/agents/${withoutPhone.id}`).send({ phone: AGENT_PHONE }).expect(200);
      await hangup(t, id, 'agent').expect(200);
      await t.api.patch(`/api/agents/${withoutPhone.id}`).send({ status: 'AVAILABLE' }).expect(200);
      fakeTx.failWith(422);
      await post(initiated('v3:call-7')).expect(200); // el `answer` falla
      const id2 = await callId('v3:call-7');
      await waitFor(async () => (await eventTypes(t, id2)).includes('PROVIDER_ERROR'));
      const { rows } = await t.db.query(`SELECT detail FROM call_events WHERE call_id = $1 AND type = 'PROVIDER_ERROR'`, [id2]);
      expect(rows[0].detail).toMatchObject({ operation: 'answer' });
      expect((await getCall(t, id2)).status).toBe('RINGING'); // la llamada siguió su curso
    });

    it('exige firma válida: falsa, cuerpo alterado, timestamp viejo, sin cabeceras o de otra clave → 403', async () => {
      await withPhone(t, AGENT_PHONE);
      const raw = initiated('v3:call-8');
      const good = signedFor(raw);

      await post(raw, { sig: Buffer.from('firma-inventada').toString('base64') }).expect(403);
      await post(initiated('v3:call-8', { to: '+17135550002' }), { sig: good.sig, ts: good.ts }).expect(403);
      const old = String(Math.floor(Date.now() / 1000) - 3600);
      const stale = signedFor(raw, old);
      await post(raw, { sig: stale.sig, ts: old }).expect(403); // bien firmado pero repetido tarde
      await request(server()).post('/api/webhooks/telnyx/voice').set('Content-Type', 'application/json').send(raw).expect(403);
      const other = generateKeyPairSync('ed25519').privateKey;
      const ts = stamp();
      await post(raw, { ts, sig: sign(null, Buffer.from(`${ts}|${raw}`), other).toString('base64') }).expect(403);

      expect(await callsCount()).toBe(0);
      expect(fakeTx.requests).toHaveLength(0);
    });

    it('los eventos que no son una llamada entrante (la pierna saliente de una transferencia, otros) se ignoran', async () => {
      await withPhone(t, AGENT_PHONE);
      await post(initiated('v3:leg-out', { direction: 'outgoing' })).expect(200);
      await post(JSON.stringify({ data: { event_type: 'call.answered', payload: { call_control_id: 'x' } } })).expect(200);
      expect(await callsCount()).toBe(0);
      expect(fakeTx.requests).toHaveLength(0);
    });

    it('un número que no es de ninguna campaña no crea llamada y se corta', async () => {
      await withPhone(t, AGENT_PHONE);
      await post(initiated('v3:call-9', { to: '+19995550000' })).expect(200);
      expect(await callsCount()).toBe(0);
      await waitFor(() => fakeTx.requests.some((r) => r.url === '/v2/calls/v3%3Acall-9/actions/hangup'));
    });

    it('los webhooks de Twilio no se atienden mientras el activo es Telnyx', async () => {
      const res = await request(server()).post('/api/webhooks/twilio/voice').type('form').send({ CallSid: 'x', To: AUTO_NUMBER });
      expect(res.status).toBe(404);
      expect(res.body.message).toContain('no está activo');
    });
  });

  // ------------------------------------------------------------- cambio en caliente
  describe('Cambio de proveedor en caliente, sin reiniciar', () => {
    const twPath = (kind: 'voice' | 'status') => `/api/webhooks/twilio/${kind}`;
    const twilioIncoming = (sid: string) => {
      const params = { CallSid: sid, From: '+13055559999', To: AUTO_NUMBER, CallStatus: 'ringing' };
      const signature = createHmac('sha1', TW_TOKEN)
        .update(URL_BASE + twPath('voice') + Object.keys(params).sort().map((k) => k + (params as any)[k]).join(''))
        .digest('base64');
      return request(server()).post(twPath('voice')).set('X-Twilio-Signature', signature).type('form').send(params);
    };
    const telnyxIncoming = (id: string) => {
      const raw = JSON.stringify({
        data: { event_type: 'call.initiated', payload: { call_control_id: id, direction: 'incoming', from: '+13055559999', to: AUTO_NUMBER } },
      });
      const ts = String(Math.floor(Date.now() / 1000));
      return request(server())
        .post('/api/webhooks/telnyx/voice')
        .set('Content-Type', 'application/json')
        .set('telnyx-timestamp', ts)
        .set('telnyx-signature-ed25519', sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'))
        .send(raw);
    };

    it('las órdenes de salida van al proveedor que esté activo en cada momento', async () => {
      const { tw, tx } = await createBoth();
      const a = await withPhone(t, AGENT_PHONE);

      // 1) activo: Twilio
      await activateProvider(t, tw.id);
      await twilioIncoming('CA-hot-1').expect(200);
      await accept(t, await callId('CA-hot-1'), a.id).expect(200);
      await waitFor(() => fakeTw.requests.length === 1);
      expect(fakeTx.requests).toHaveLength(0);
      await hangup(t, await callId('CA-hot-1'), 'agent').expect(200);
      await waitFor(() => fakeTw.requests.length === 2);
      await t.api.patch(`/api/agents/${a.id}`).send({ status: 'AVAILABLE' }).expect(200);
      fakeTw.requests.length = 0;

      // 2) se cambia a Telnyx, sin reiniciar nada
      const switched = await t.api.post(`/api/providers/${tx.id}/activate`).send({}).expect(200);
      expect(switched.body.provider).toMatchObject({ slug: 'telnyx', active: true });
      await twilioIncoming('CA-hot-2').expect(404); // los webhooks de Twilio ya no se atienden
      await telnyxIncoming('v3:hot-3').expect(200);
      await accept(t, await callId('v3:hot-3'), a.id).expect(200);
      await waitFor(() => fakeTx.requests.some((r) => r.url.endsWith('/actions/transfer')));
      expect(fakeTw.requests).toHaveLength(0); // Twilio ya no recibe ninguna orden
    });

    it('en la base solo puede haber un proveedor activo', async () => {
      const { tw, tx } = await createBoth();
      await Promise.all([t.api.post(`/api/providers/${tw.id}/activate`).send({}), t.api.post(`/api/providers/${tx.id}/activate`).send({})]);
      const { rows } = await t.db.query('SELECT slug FROM telephony_providers WHERE active');
      expect(rows).toHaveLength(1);
    });
  });
});

// ===================================================================== ESTADO
describe('Estado de la integración (para comprobar un cambio de proveedor)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  it('lista los proveedores, cuál está activo y qué le falta a cada uno', async () => {
    await createProvider(t, { type: 'twilio', name: 'Twilio', slug: 'twilio', config: { publicBaseUrl: URL_BASE, authToken: 'tok' } });
    await createProvider(t, { type: 'telnyx', name: 'Telnyx', slug: 'telnyx' });

    const res = await t.api.get('/api/integrations/status').expect(200);

    expect(res.body).toMatchObject({ active: 'simulated', activeType: 'simulated', ready: true, requiresAgentPhone: false });
    const by = Object.fromEntries(res.body.providers.map((p: any) => [p.name, p]));
    expect(Object.keys(by).sort()).toEqual(['simulated', 'telnyx', 'twilio']);
    expect(by.simulated).toMatchObject({ active: true, ready: true, missing: [], webhooks: [] });
    expect(by.twilio).toMatchObject({ active: false, ready: false, missing: ['Account SID'] });
    expect(by.twilio.webhooks).toEqual([`${URL_BASE}/api/webhooks/twilio/voice`, `${URL_BASE}/api/webhooks/twilio/status`]);
    expect(by.telnyx.missing).toEqual(['URL pública del backend', 'API Key', 'Clave pública de webhooks']);
  });

  it('con un proveedor real activo exige teléfono a los agentes, y avisa cuántos no lo tienen', async () => {
    await withPhone(t, AGENT_PHONE);
    await withPhone(t, null);
    await withPhone(t, null);
    const p = await createProvider(t, {
      type: 'twilio', name: 'Twilio', slug: 'twilio',
      config: { publicBaseUrl: URL_BASE, accountSid: 'AC1', authToken: 'tok' },
    });
    await activateProvider(t, p.id);

    const res = await t.api.get('/api/integrations/status').expect(200);
    expect(res.body).toMatchObject({ active: 'twilio', ready: true, requiresAgentPhone: true, agentsWithoutPhone: 2 });
  });

  it('muestra cuántas llamadas hay en curso (conviene cambiar con 0)', async () => {
    const a = await withPhone(t, null);
    expect((await t.api.get('/api/integrations/status')).body.callsInProgress).toBe(0);
    await t.api.post('/api/calls/inbound').send({ providerCallId: 'EST-1', from: '+13055550100', campaignId: 'AUTO-FL', product: 'AUTO' }).expect(201);
    expect((await t.api.get('/api/integrations/status')).body.callsInProgress).toBe(1);
    expect(a.id).toBeDefined();
  });

  it('solo el administrador puede verlo', async () => {
    const a = await createAgent(t);
    await request(t.app.getHttpServer()).get('/api/integrations/status').expect(401);
    await apiWith(t.app.getHttpServer(), await agentToken(t, a.id)).get('/api/integrations/status').expect(403);
  });

  it('el teléfono del agente se valida', async () => {
    const a = await createAgent(t);
    await t.api.patch(`/api/agents/${a.id}`).send({ phone: '3055550100' }).expect(400);
    const ok = await t.api.patch(`/api/agents/${a.id}`).send({ phone: '+13055550100' }).expect(200);
    expect(ok.body.phone).toBe('+13055550100');
    const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
    const res = await agentApi.patch(`/api/agents/${a.id}`).send({ phone: '+19999999999', status: 'BUSY' }).expect(200);
    expect(res.body.phone).toBe('+13055550100');
  });
});
