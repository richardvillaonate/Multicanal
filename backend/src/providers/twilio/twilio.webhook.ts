import { createHmac, timingSafeEqual } from 'crypto';
import { ProviderConfig } from '../provider-type';
import {
  EndedEvent,
  InboundEvent,
  ProviderReply,
  ProviderWebhookAdapter,
  VoiceOutcome,
  WebhookRequest,
} from '../../integrations/webhook-adapter.port';

const xml = (inner: string): ProviderReply => ({
  contentType: 'text/xml',
  body: `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`,
});

/** Estados de Twilio con los que la llamada ya no está viva. */
const ENDED = new Set(['completed', 'canceled', 'no-answer', 'busy', 'failed']);

/**
 * Entrada desde Twilio Programmable Voice.
 *  - Webhook de voz: POST application/x-www-form-urlencoded con CallSid, From, To…
 *  - Webhook de estado (statusCallback): lo mismo con CallStatus.
 *  - Firma: cabecera X-Twilio-Signature = base64(HMAC-SHA1(authToken, url + parámetros ordenados clave+valor)).
 *  - Respuesta: TwiML (XML).
 *
 * Alcance: traduce lo que Twilio envía y responde lo que espera. NO hace llamadas salientes a Twilio
 * (sonar al agente / conectar): eso lo haría una implementación de `TelephonyProvider`.
 */
export class TwilioWebhookAdapter implements ProviderWebhookAdapter {
  readonly name = 'twilio';

  constructor(private readonly cfg: ProviderConfig) {}

  verify(req: WebhookRequest): boolean {
    const token = this.cfg.authToken;
    const header = req.headers['x-twilio-signature'];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!token || !signature || typeof req.body !== 'object' || req.body === null) return false; // sin secreto, se rechaza todo

    const params = Object.keys(req.body)
      .sort()
      .map((key) => key + String(req.body[key]))
      .join('');
    const expected = createHmac('sha1', token).update(req.url + params).digest('base64');

    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  parseVoice(body: any): InboundEvent | null {
    if (!body?.CallSid || !body?.To) return null;
    // los avisos de estado (completed, no-answer…) también traen CallSid y To: no son llamadas nuevas
    if (body.CallStatus && body.CallStatus !== 'ringing') return null;
    return {
      providerCallId: String(body.CallSid),
      from: body.From ? String(body.From) : 'anonymous',
      to: String(body.To),
    };
  }

  parseStatus(body: any): EndedEvent | null {
    if (!body?.CallSid || !ENDED.has(String(body.CallStatus))) return null;
    return { providerCallId: String(body.CallSid) };
  }

  replyVoice(outcome: VoiceOutcome): ProviderReply {
    if (outcome === 'rejected') {
      return xml('<Say language="es-MX">Este número no está disponible.</Say><Hangup/>');
    }
    // Se mantiene al prospecto en línea mientras suena en los agentes.
    return xml('<Say language="es-MX">Un momento, lo comunicamos con un agente.</Say><Pause length="30"/>');
  }

  replyStatus(): ProviderReply {
    return { contentType: 'text/plain', body: '' };
  }
}
