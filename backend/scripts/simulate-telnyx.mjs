// Envía al backend un webhook con el formato y la firma de Telnyx, como lo haría Telnyx.
//
//   node scripts/simulate-telnyx.mjs keygen                          crea un par de claves de prueba
//   node scripts/simulate-telnyx.mjs voice  [numeroMarcado] [id]     llamada entrante
//   node scripts/simulate-telnyx.mjs hangup <id>                     el prospecto colgó
//
// Variables: API_URL, PROVIDER_SLUG (identificador del proveedor en el administrador; por defecto «telnyx»),
// TELNYX_DEMO_PRIVATE_KEY (la que imprime `keygen`; la pública se pega en «Clave pública de webhooks» del proveedor).
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const API_URL = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const SLUG = process.env.PROVIDER_SLUG ?? 'telnyx';
const [kind, a, b] = process.argv.slice(2);

if (kind === 'keygen') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  console.log('Pega esto en «Clave pública de webhooks» del proveedor Telnyx (Proveedores → Editar):');
  console.log(`${publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')}`);
  console.log('\nY esto en tu terminal, para firmar desde este script:');
  console.log(`export TELNYX_DEMO_PRIVATE_KEY=${privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}`);
  process.exit(0);
}
if ((kind !== 'voice' && kind !== 'hangup') || !process.env.TELNYX_DEMO_PRIVATE_KEY) {
  console.error('Uso: node scripts/simulate-telnyx.mjs keygen | voice [numeroMarcado] [id] | hangup <id>\n(requiere TELNYX_DEMO_PRIVATE_KEY; créala con `keygen`)');
  process.exit(1);
}

const id = (kind === 'voice' ? b : a) ?? `v3:${randomUUID()}`;
const event =
  kind === 'voice'
    ? { event_type: 'call.initiated', id: randomUUID(), payload: { call_control_id: id, direction: 'incoming', from: '+13055559999', to: a ?? '+13055550001', state: 'parked' } }
    : { event_type: 'call.hangup', id: randomUUID(), payload: { call_control_id: id, hangup_cause: 'normal_clearing' } };
const raw = JSON.stringify({ data: event });

// Firma de Telnyx: Ed25519 sobre `${timestamp}|${cuerpo exacto}`, en base64.
const timestamp = String(Math.floor(Date.now() / 1000));
const key = createPrivateKey({ key: Buffer.from(process.env.TELNYX_DEMO_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' });
const signature = sign(null, Buffer.from(`${timestamp}|${raw}`), key).toString('base64');

const res = await fetch(`${API_URL}/api/webhooks/${SLUG}/voice`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'telnyx-timestamp': timestamp, 'telnyx-signature-ed25519': signature },
  body: raw,
});
console.log(`${event.event_type} ${id} -> HTTP ${res.status} ${await res.text()}`);
