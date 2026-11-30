import { createPublicKey, verify } from 'crypto';
import { ProviderConfig } from '../provider-type';
import {
  EndedEvent,
  InboundEvent,
  ProviderReply,
  ProviderWebhookAdapter,
  WebhookRequest,
} from '../../integrations/webhook-adapter.port';

// Prefijo DER (SPKI) de una clave pública Ed25519: la clave de Telnyx llega como 32 bytes en base64.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const header = (req: WebhookRequest, name: string) => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * Entrada desde Telnyx Call Control.
 *  - Todos los eventos llegan como JSON a una sola URL: { data: { event_type, payload: {...} } }.
 *  - Firma: Ed25519 sobre `${telnyx-timestamp}|${cuerpo exacto}`, en la cabecera `telnyx-signature-ed25519`
 *    (base64), verificada con la clave pública de la aplicación (TELNYX_PUBLIC_KEY).
 *  - Se rechazan webhooks cuyo timestamp se aleje demasiado de nuestra hora (evita que se repitan).
 *  - Respuesta: basta un 200 vacío; las órdenes (contestar, transferir, colgar) se mandan por la API REST.
 */
export class TelnyxWebhookAdapter implements ProviderWebhookAdapter {
  readonly name = 'telnyx';

  constructor(private readonly cfg: ProviderConfig) {}

  verify(req: WebhookRequest): boolean {
    try {
      const publicKey = this.cfg.publicKey;
      const signature = header(req, 'telnyx-signature-ed25519');
      const timestamp = header(req, 'telnyx-timestamp');
      if (!publicKey || !signature || !timestamp || !req.rawBody) return false; // sin clave, se rechaza todo

      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > Number(this.cfg.toleranceSec)) return false;

      const key = createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKey, 'base64')]),
        format: 'der',
        type: 'spki',
      });
      const signed = Buffer.from(`${timestamp}|${req.rawBody.toString('utf8')}`);
      return verify(null, signed, key, Buffer.from(signature, 'base64'));
    } catch {
      return false;
    }
  }

  parseVoice(body: any): InboundEvent | null {
    const data = body?.data;
    const p = data?.payload;
    // solo la pierna entrante; las que crea una transferencia son «outgoing» y no son llamadas nuevas
    if (data?.event_type !== 'call.initiated' || p?.direction !== 'incoming' || !p?.call_control_id || !p?.to) {
      return null;
    }
    return {
      providerCallId: String(p.call_control_id),
      from: p.from ? String(p.from) : 'anonymous',
      to: String(p.to),
    };
  }

  parseStatus(body: any): EndedEvent | null {
    const data = body?.data;
    if (data?.event_type !== 'call.hangup' || !data?.payload?.call_control_id) return null;
    return { providerCallId: String(data.payload.call_control_id) };
  }

  replyVoice(): ProviderReply {
    return { contentType: 'application/json', body: '{}' };
  }

  replyStatus(): ProviderReply {
    return { contentType: 'application/json', body: '{}' };
  }
}
