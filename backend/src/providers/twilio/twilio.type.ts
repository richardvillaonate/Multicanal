import { PUBLIC_BASE_URL_FIELD, ProviderType } from '../provider-type';
import { TwilioTelephony } from './twilio.telephony';
import { TwilioWebhookAdapter } from './twilio.webhook';

export const twilioType: ProviderType = {
  type: 'twilio',
  label: 'Twilio Programmable Voice',
  description: 'Webhooks firmados con X-Twilio-Signature y respuesta TwiML. Al ganar un agente, redirige la llamada a su teléfono.',
  requiresAgentPhone: true,
  fields: [
    PUBLIC_BASE_URL_FIELD,
    { key: 'accountSid', label: 'Account SID', required: true, placeholder: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' },
    {
      key: 'authToken',
      label: 'Auth Token',
      secret: true,
      required: true,
      help: 'Se usa para llamar a la API de Twilio y para validar la firma de sus webhooks.',
    },
    {
      key: 'apiBase',
      label: 'URL base de la API',
      kind: 'url',
      advanced: true,
      default: 'https://api.twilio.com',
      help: 'Solo cambia para pruebas.',
    },
  ],
  createTelephony: (cfg) => new TwilioTelephony(cfg),
  createWebhook: (cfg) => new TwilioWebhookAdapter(cfg),
  async test(cfg) {
    if (!cfg.accountSid || !cfg.authToken) return { ok: false, message: 'Faltan el Account SID y el Auth Token' };
    const res = await fetch(`${cfg.apiBase}/2010-04-01/Accounts/${encodeURIComponent(cfg.accountSid)}.json`, {
      headers: { authorization: `Basic ${Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64')}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return { ok: true, message: 'Twilio aceptó las credenciales' };
    if (res.status === 401) return { ok: false, message: 'Twilio rechazó las credenciales (Account SID o Auth Token incorrectos)' };
    return { ok: false, message: `Twilio respondió ${res.status}` };
  },
};
