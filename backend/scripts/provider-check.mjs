// Verifica la integración telefónica antes y después de cambiar de proveedor.
//   node scripts/provider-check.mjs
// Variables: API_URL (por defecto http://localhost:3000), ADMIN_USER y ADMIN_PASSWORD.
// Sale con código 1 si el proveedor activo no está listo, para poder usarlo como paso de verificación.
const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '') + '/api';

const login = await fetch(`${API}/auth/admin/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: process.env.ADMIN_USER ?? 'admin', password: process.env.ADMIN_PASSWORD ?? 'admin123' }),
});
if (!login.ok) {
  console.error('No se pudo iniciar sesión como administrador (revisa ADMIN_USER y ADMIN_PASSWORD).');
  process.exit(1);
}
const { token } = await login.json();
const status = await (await fetch(`${API}/integrations/status`, { headers: { authorization: `Bearer ${token}` } })).json();

console.log(`Proveedor activo: ${status.active}   ${status.ready ? '✔ listo' : '✘ NO está listo'}`);
for (const p of status.providers) {
  const mark = p.active ? '→' : ' ';
  const state = p.ready ? 'configurado' : `falta: ${p.missing.join(', ')}`;
  console.log(`  ${mark} ${p.name.padEnd(10)} ${p.label.padEnd(34)} ${state}`);
  if (p.active && p.webhooks.length) {
    console.log('      Configura estas URLs en el panel del proveedor:');
    for (const url of p.webhooks) console.log(`        ${url}`);
  }
}
console.log(`\nLlamadas en curso: ${status.callsInProgress}${status.callsInProgress ? '  (conviene cambiar de proveedor con 0)' : ''}`);
if (status.requiresAgentPhone) {
  console.log(`Agentes sin teléfono: ${status.agentsWithoutPhone}${status.agentsWithoutPhone ? '  ✘ no se les podrá conectar la llamada' : '  ✔'}`);
}
process.exit(status.ready ? 0 : 1);
