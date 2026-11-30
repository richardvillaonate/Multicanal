// Envía al backend un webhook con el formato y la firma de Twilio, como lo haría Twilio.
//
//   node scripts/simulate-twilio.mjs voice  [numeroMarcado] [CallSid]   llamada entrante
//   node scripts/simulate-twilio.mjs status <CallSid> [CallStatus]      aviso de estado (por defecto: completed)
//
// Variables: API_URL (a dónde se envía), PROVIDER_SLUG (identificador del proveedor en el administrador; por defecto «twilio»),
// PUBLIC_BASE_URL y TWILIO_AUTH_TOKEN (deben coincidir con los que guardaste en ese proveedor).
import { createHmac, randomUUID } from 'node:crypto';

const API_URL = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const TOKEN = process.env.TWILIO_AUTH_TOKEN ?? 'token-de-prueba';
const SLUG = process.env.PROVIDER_SLUG ?? 'twilio';

const [kind, a, b] = process.argv.slice(2);
if (kind !== 'voice' && kind !== 'status') {
  console.error('Uso: node scripts/simulate-twilio.mjs voice [numeroMarcado] [CallSid]\n     node scripts/simulate-twilio.mjs status <CallSid> [CallStatus]');
  process.exit(1);
}

const params =
  kind === 'voice'
    ? { CallSid: b ?? `CA${randomUUID().replace(/-/g, '')}`, From: '+13055559999', To: a ?? '+13055550001', CallStatus: 'ringing' }
    : { CallSid: a, CallStatus: b ?? 'completed' };
if (kind === 'status' && !params.CallSid) {
  console.error('Falta el CallSid');
  process.exit(1);
}

const path = `/api/webhooks/${SLUG}/${kind}`;
// Firma de Twilio: HMAC-SHA1 de (URL + parámetros ordenados, clave seguida de valor), en base64.
const signature = createHmac('sha1', TOKEN)
  .update(PUBLIC_BASE_URL + path + Object.keys(params).sort().map((k) => k + params[k]).join(''))
  .digest('base64');

const res = await fetch(API_URL + path, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
  body: new URLSearchParams(params),
});
console.log(`${kind} ${params.CallSid} -> HTTP ${res.status}`);
console.log(await res.text());
