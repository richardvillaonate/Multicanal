import { PUBLIC_BASE_URL_FIELD, ProviderType } from '../provider-type';
import { TelnyxTelephony } from './telnyx.telephony';
import { TelnyxWebhookAdapter } from './telnyx.webhook';

export const telnyxType: ProviderType = {
  type: 'telnyx',
  label: 'Telnyx Call Control',
  description: 'Eventos JSON a una sola URL, firmados con Ed25519. Contesta la llamada con una orden y al ganar un agente la transfiere a su teléfono.',
  requiresAgentPhone: true,
  fields: [
    PUBLIC_BASE_URL_FIELD,
    { key: 'apiKey', label: 'API Key', secret: true, required: true, help: 'Para enviar órdenes (contestar, transferir, colgar).' },
    {
      key: 'publicKey',
      label: 'Clave pública de webhooks',
      required: true,
      help: 'La que muestra Telnyx en la aplicación de Call Control (base64). Valida la firma de cada evento.',
    },
    { key: 'apiBase', label: 'URL base de la API', kind: 'url', advanced: true, default: 'https://api.telnyx.com', help: 'Solo cambia para pruebas.' },
    {
      key: 'toleranceSec',
      label: 'Tolerancia de la firma (s)',
      kind: 'number',
      advanced: true,
      default: '300',
      help: 'Se rechazan webhooks cuya hora se aleje más de esto de la nuestra.',
    },
  ],
  createTelephony: (cfg) => new TelnyxTelephony(cfg),
  createWebhook: (cfg) => new TelnyxWebhookAdapter(cfg),
  async test(cfg) {
    if (!cfg.apiKey) return { ok: false, message: 'Falta la API Key' };
    const res = await fetch(`${cfg.apiBase}/v2/phone_numbers?page[size]=1`, {
      headers: { authorization: `Bearer ${cfg.apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return { ok: true, message: 'Telnyx aceptó la API Key' };
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Telnyx rechazó la API Key' };
    return { ok: false, message: `Telnyx respondió ${res.status}` };
  },
};
