import { createHmac } from 'crypto';
import request from 'supertest';
import { ProviderType } from '../src/providers/provider-type';
import { ProvidersService } from '../src/providers/providers.service';
import { ProviderTypeRegistry } from '../src/providers/provider-type.registry';
import { ProviderWebhookAdapter } from '../src/integrations/webhook-adapter.port';
import { RecordingTelephony } from './recording-telephony';
import {
  TestApp,
  accept,
  activateProvider,
  attemptCounts,
  createAgent,
  createProvider,
  createTestApp,
  eventTypes,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

const TOKEN = 'token-de-prueba';
const PUBLIC_URL = 'https://ecomfy.example';
const AUTO_NUMBER = '+13055550001';

/** Calcula la firma como lo hace Twilio: HMAC-SHA1 de la URL + parámetros ordenados (clave+valor). */
const twilioSignature = (path: string, params: Record<string, string>, token = TOKEN) =>
  createHmac('sha1', token)
    .update(
      PUBLIC_URL +
        path +
        Object.keys(params)
          .sort()
          .map((k) => k + params[k])
          .join(''),
    )
    .digest('base64');

describe('Proveedores telefónicos: el negocio no depende de ninguno', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ telephony: new RecordingTelephony() }); // la salida va a un registrador, no a Twilio
  });
  afterAll(() => t.close());

  /** Crea el proveedor Twilio desde la API de administración y lo deja activo. */
  const useTwilio = async (over: Record<string, string> = {}) => {
    const p = await createProvider(t, {
      type: 'twilio',
      name: 'Twilio',
      slug: 'twilio',
      config: { publicBaseUrl: PUBLIC_URL, accountSid: 'AC123', authToken: TOKEN, ...over },
    });
    await activateProvider(t, p.id);
    return p;
  };
  beforeEach(async () => {
    await resetData(t);
    await useTwilio();
  });

  const server = () => t.app.getHttpServer();
  const callsCount = async () =>
    (await t.db.query('SELECT count(*)::int AS n FROM calls')).rows[0].n as number;

  const twilio = (
    kind: 'voice' | 'status',
    params: Record<string, string>,
    signature: string | null = undefined as any,
  ) => {
    const path = `/api/webhooks/twilio/${kind}`;
    const sig = signature === undefined ? twilioSignature(path, params) : signature;
    let req = request(server()).post(path).type('form');
    if (sig) req = req.set('X-Twilio-Signature', sig);
    return req.send(params);
  };

  const voice = (callSid: string, to = AUTO_NUMBER, from = '+13055559999') => ({
    CallSid: callSid,
    From: from,
    To: to,
    CallStatus: 'ringing',
  });

  describe('Twilio: webhook de llamada entrante', () => {
    it('una llamada firmada entra al mismo motor: campaña y producto salen del número marcado', async () => {
      const auto = await createAgent(t);
      await createAgent(t, { campaigns: ['SALUD-TX'], products: ['SALUD'] });

      const res = await twilio('voice', voice('CA-twilio-1'));

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/xml/);
      expect(res.text).toContain('<Response>');
      const { rows } = await t.db.query(
        `SELECT id, status, campaign_id, product, from_number FROM calls WHERE provider_call_id = 'CA-twilio-1'`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'RINGING', campaign_id: 'AUTO-FL', product: 'AUTO', from_number: '+13055559999' });
      const attempts = await t.db.query('SELECT agent_id FROM call_attempts WHERE call_id = $1', [rows[0].id]);
      expect(attempts.rows.map((r) => r.agent_id)).toEqual([auto.id]);
    });

    it('otro número publicado va a otra campaña', async () => {
      await createAgent(t, { campaigns: ['SALUD-TX'], products: ['SALUD'] });
      await twilio('voice', voice('CA-twilio-salud', '+17135550002')).expect(200);
      const { rows } = await t.db.query(
        `SELECT id, campaign_id, product FROM calls WHERE provider_call_id = 'CA-twilio-salud'`,
      );
      expect(rows[0]).toMatchObject({ campaign_id: 'SALUD-TX', product: 'SALUD' });
      expect(await attemptCounts(t, rows[0].id)).toEqual({ RINGING: 1 });
    });

    it('el reenvío del mismo CallSid (también simultáneo) no duplica la llamada ni la distribución', async () => {
      await createAgent(t);
      await createAgent(t);
      const params = voice('CA-twilio-dup');

      const results = await Promise.all(Array.from({ length: 10 }, () => twilio('voice', params)));

      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(await callsCount()).toBe(1);
      const { rows } = await t.db.query('SELECT id FROM calls');
      expect(await attemptCounts(t, rows[0].id)).toEqual({ RINGING: 2 });
    });

    it('sin firma, con firma falsa, con parámetros alterados o con otro secreto: 403 y no se crea nada', async () => {
      await createAgent(t);
      const params = voice('CA-twilio-bad');

      await twilio('voice', params, null).expect(403);
      await twilio('voice', params, 'firma-inventada').expect(403);
      await twilio('voice', params, twilioSignature('/api/webhooks/twilio/voice', params, 'otro-token')).expect(403);
      const sig = twilioSignature('/api/webhooks/twilio/voice', params);
      await twilio('voice', { ...params, To: '+17135550002' }, sig).expect(403); // firmado con otros parámetros
      await twilio('voice', params, twilioSignature('/api/webhooks/twilio/status', params)).expect(403); // para otra URL
      expect(await callsCount()).toBe(0);
    });

    it('si al proveedor activo le falta el secreto, se rechaza todo (falla cerrado)', async () => {
      await createAgent(t);
      const params = voice('CA-twilio-sin-secreto');
      await t.db.query(`UPDATE telephony_providers SET secrets = '{}' WHERE slug = 'twilio'`);
      t.app.get(ProvidersService).invalidate();

      await twilio('voice', params, twilioSignature('/api/webhooks/twilio/voice', params)).expect(403);
      expect(await callsCount()).toBe(0);
    });

    it('un número que no es de ninguna campaña se rechaza con una respuesta válida para Twilio', async () => {
      await createAgent(t);
      const res = await twilio('voice', voice('CA-twilio-desconocido', '+19995550000'));
      expect(res.status).toBe(200);
      expect(res.text).toContain('<Hangup/>');
      expect(await callsCount()).toBe(0);
    });

    it('un proveedor que no existe responde 404', async () => {
      await request(server()).post('/api/webhooks/nadie/voice').send({}).expect(404);
    });

    it('los webhooks de un proveedor que existe pero no es el activo se rechazan', async () => {
      await createProvider(t, { type: 'telnyx', name: 'Telnyx', slug: 'telnyx' });
      const res = await request(server()).post('/api/webhooks/telnyx/voice').send({});
      expect(res.status).toBe(404);
      expect(res.body.message).toContain('no está activo');
    });

    it('sin agentes disponibles la llamada espera en cola igual que cualquier otra', async () => {
      await twilio('voice', voice('CA-twilio-cola')).expect(200);
      const { rows } = await t.db.query(`SELECT status FROM calls WHERE provider_call_id = 'CA-twilio-cola'`);
      expect(rows[0].status).toBe('QUEUED');
    });
  });

  describe('Twilio: webhook de estado (fin de llamada)', () => {
    const status = (callSid: string, callStatus: string) =>
      twilio('status', { CallSid: callSid, CallStatus: callStatus });

    it('si el prospecto cuelga mientras suena: ABANDONED y los intentos se cancelan', async () => {
      await createAgent(t);
      await twilio('voice', voice('CA-st-1')).expect(200);

      await status('CA-st-1', 'completed').expect(200);

      const { rows } = await t.db.query(`SELECT id, status FROM calls WHERE provider_call_id = 'CA-st-1'`);
      expect(rows[0].status).toBe('ABANDONED');
      expect(await attemptCounts(t, rows[0].id)).toEqual({ CANCELLED: 1 });
    });

    it('si ya estaba asignada: COMPLETED y el agente se libera', async () => {
      const a = await createAgent(t);
      await twilio('voice', voice('CA-st-2')).expect(200);
      const id = (await t.db.query(`SELECT id FROM calls WHERE provider_call_id = 'CA-st-2'`)).rows[0].id;
      await accept(t, id, a.id).expect(200);

      await status('CA-st-2', 'completed').expect(200);

      expect((await getCall(t, id)).status).toBe('COMPLETED');
      expect((await getAgent(t, a.id)).status).toBe('DISCONNECTED'); // sin consola abierta no vuelve a disponible
    });

    it('los avisos repetidos, de estados intermedios o de llamadas desconocidas no rompen nada', async () => {
      await createAgent(t);
      await twilio('voice', voice('CA-st-3')).expect(200);
      await status('CA-st-3', 'in-progress').expect(200);
      const id = (await t.db.query(`SELECT id FROM calls WHERE provider_call_id = 'CA-st-3'`)).rows[0].id;
      expect((await getCall(t, id)).status).toBe('RINGING');

      await status('CA-st-3', 'completed').expect(200);
      await status('CA-st-3', 'completed').expect(200);
      await status('CA-no-existe', 'completed').expect(200);
      expect((await getCall(t, id)).status).toBe('ABANDONED');
    });

    it('también exige firma válida', async () => {
      await twilio('status', { CallSid: 'x', CallStatus: 'completed' }, 'falsa').expect(403);
    });
  });

  describe('Incorporar un tipo de proveedor nuevo no toca el motor', () => {
    /** Un proveedor inventado con formato JSON y otra firma: todo lo que hace falta es declarar este tipo. */
    const acmeAdapter = (cfg: Record<string, string>): ProviderWebhookAdapter => ({
      name: 'acme',
      verify: (req) => req.headers['x-acme-key'] === cfg.key,
      parseVoice: (b) =>
        b?.event === 'incoming' ? { providerCallId: b.call_id, from: b.caller, to: b.dialed, providerConnectMs: b.latency_ms } : null,
      parseStatus: (b) => (b?.event === 'hangup' ? { providerCallId: b.call_id } : null),
      replyVoice: (o) => ({ contentType: 'application/json', body: JSON.stringify({ result: o }) }),
      replyStatus: () => ({ contentType: 'application/json', body: '{"ok":true}' }),
    });
    const acmeType: ProviderType = {
      type: 'acme',
      label: 'Acme Telecom',
      description: 'Proveedor de ejemplo',
      requiresAgentPhone: false,
      fields: [{ key: 'key', label: 'Clave', secret: true, required: true }],
      createTelephony: () => new RecordingTelephony(),
      createWebhook: acmeAdapter,
      test: async () => ({ ok: true, message: 'ok' }),
    };

    it('se declara el tipo, se crea desde el administrador y la llamada sigue las mismas reglas', async () => {
      t.app.get(ProviderTypeRegistry).register(acmeType);
      const a = await createAgent(t);
      const p = await createProvider(t, { type: 'acme', name: 'Acme', slug: 'acme', config: { key: 'secreto-acme' } });
      await activateProvider(t, p.id);
      const post = (path: string, body: object, key = 'secreto-acme') =>
        request(t.app.getHttpServer()).post(`/api/webhooks/acme/${path}`).set('x-acme-key', key).send(body);

      const evt = { event: 'incoming', call_id: 'ACME-1', caller: '+13055550100', dialed: AUTO_NUMBER, latency_ms: 210 };
      await post('voice', evt, 'mala').expect(403);
      const res = await post('voice', evt).expect(200);
      expect(res.body).toEqual({ result: 'accepted' });
      expect((await post('voice', evt)).body).toEqual({ result: 'duplicate' });

      const row = (await t.db.query(`SELECT id, status, provider_connect_ms FROM calls WHERE provider_call_id = 'ACME-1'`)).rows[0];
      expect(row).toMatchObject({ status: 'RINGING', provider_connect_ms: 210 });

      await accept(t, row.id, a.id).expect(200);
      await post('status', { event: 'hangup', call_id: 'ACME-1' }).expect(200);
      expect((await getCall(t, row.id)).status).toBe('COMPLETED');
      expect(await eventTypes(t, row.id)).toEqual(
        expect.arrayContaining(['CALL_RECEIVED', 'DUPLICATE_WEBHOOK', 'DISTRIBUTION_STARTED', 'CALL_ASSIGNED', 'CALL_COMPLETED']),
      );
    });
  });

  describe('Salida: el motor solo habla con el puerto TelephonyProvider', () => {
    it('con otro proveedor conectado, el motor le pide sonar, cancelar, conectar y colgar', async () => {
      const recorder = new RecordingTelephony();
      const other = await createTestApp({ telephony: recorder });
      try {
        const a = await createAgent(other);
        const b = await createAgent(other);
        const c = await createAgent(other);

        const { call } = await inboundCall(other, { providerCallId: 'CA-salida-1' });
        await waitFor(() => recorder.rings.length === 3);
        expect(recorder.rings.map((r) => r.agentId).sort()).toEqual([a.id, b.id, c.id].sort());
        expect(recorder.rings.every((r) => r.providerCallId === 'CA-salida-1' && r.callId === call.id)).toBe(true);

        await accept(other, call.id, a.id).expect(200);
        await waitFor(() => recorder.bridges.length === 1 && recorder.cancels.length === 2);
        expect(recorder.bridges[0]).toMatchObject({ agentId: a.id, providerCallId: 'CA-salida-1' });
        expect(recorder.cancels.map((r) => r.agentId).sort()).toEqual([b.id, c.id].sort());

        await hangup(other, call.id, 'agent').expect(200);
        await waitFor(() => recorder.hangups.length === 1);
        expect(recorder.hangups).toEqual(['CA-salida-1']);
      } finally {
        await other.close();
      }
    });
  });
});
