// Demostración de la carrera: varios agentes intentan aceptar la MISMA llamada exactamente al mismo tiempo.
// Solo uno puede ganar; los demás reciben «ya fue tomada». Se repite varias rondas y al final se verifica lo guardado.
//
// Uso:  API_URL=http://localhost:3000/api node scripts/race.mjs [--yes]
//       RACERS=3 ROUNDS=5 (por defecto)
//
// Crea unos pocos agentes «Carrera …» y llamadas de prueba; al terminar deja desactivados a los agentes.

import { createInterface } from 'node:readline/promises';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const RACERS = Number(process.env.RACERS ?? 3);
const ROUNDS = Number(process.env.ROUNDS ?? 5);
const RUN = Date.now().toString(36);
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin123';

const G = process.stdout.isTTY ? '\x1b[32m' : '';
const R = process.stdout.isTTY ? '\x1b[31m' : '';
const B = process.stdout.isTTY ? '\x1b[1m' : '';
const D = process.stdout.isTTY ? '\x1b[2m' : '';
const N = process.stdout.isTTY ? '\x1b[0m' : '';

async function http(method, path, body, token) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data, ms: performance.now() - started };
}

async function confirmRun() {
  if (process.env.CONFIRM === 'yes' || process.argv.includes('--yes')) return;
  const msg = `Esto crea ${RACERS} agentes de prueba y ${ROUNDS} llamadas en ${API}.`;
  if (!process.stdin.isTTY) {
    console.error(`${msg}\nPara ejecutarlo sin preguntar: --yes`);
    process.exit(1);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = await rl.question(`${msg}\n¿Continuar? [s/N] `);
  rl.close();
  if (!/^s(i|í)?$/i.test(ans.trim())) {
    console.log('Cancelado, no se creó nada.');
    process.exit(0);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MEANING = {
  ASSIGNED: 'GANÓ la llamada',
  ALREADY_TAKEN: 'recibió «la llamada ya fue tomada»',
  AGENT_NOT_AVAILABLE: 'no estaba disponible',
  CALL_ENDED: 'la llamada ya había terminado',
};

async function main() {
  await confirmRun();
  console.log(`${B}Carrera entre agentes${N} · ${RACERS} agentes aceptan a la vez la misma llamada · ${ROUNDS} rondas\n`);

  const admin = await http('POST', '/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASSWORD });
  if (admin.status !== 200) throw new Error('No pude entrar como administrador (revisa ADMIN_USER y ADMIN_PASSWORD).');
  const token = admin.data.token;

  const catalog = (await http('GET', '/catalog', null, token)).data;
  const campaign = catalog.campaigns[0]?.id;
  const product = catalog.products[0]?.id;
  if (!campaign || !product) throw new Error('Hace falta al menos una campaña y un producto activos.');

  // agentes de la carrera: solo ellos atienden esa combinación, para que la llamada no le suene a nadie más
  const agents = [];
  for (let i = 1; i <= RACERS; i++) {
    const username = `carrera.${RUN}.${i}`;
    const created = await http('POST', '/agents', { name: `Carrera ${RUN} #${i}`, username, password: '123456', status: 'AVAILABLE', campaigns: [campaign], products: [product] }, token);
    if (created.status !== 201) throw new Error(`No pude crear un agente: ${JSON.stringify(created.data)}`);
    const login = await http('POST', '/auth/agent/login', { username, password: '123456' });
    agents.push({ id: created.data.id, name: created.data.name, token: login.data.token });
  }
  console.log(`${D}Agentes creados: ${agents.map((a) => a.name).join(', ')}${N}\n`);

  let broken = 0;
  const winners = new Map();
  for (let round = 1; round <= ROUNDS; round++) {
    // los agentes quedan disponibles para la ronda
    for (const a of agents) await http('PATCH', `/agents/${a.id}`, { status: 'AVAILABLE' }, a.token);

    const inbound = await http('POST', '/calls/inbound', { providerCallId: `CARRERA-${RUN}-${round}`, from: '+13055550100', campaignId: campaign, product }, token);
    const callId = inbound.data.call.id;
    // espera a que la llamada esté sonando en los agentes de la carrera
    for (let i = 0; i < 50; i++) {
      const d = (await http('GET', `/calls/${callId}`, null, token)).data;
      if (d.call.status === 'RINGING' && d.attempts.filter((x) => x.status === 'RINGING').length >= RACERS) break;
      await sleep(40);
    }

    // ¡Todos a la vez! Se mezcla el orden de envío en cada ronda: gana el que llega primero a la base de datos,
    // y en una sola máquina eso depende de quién salió antes.
    const results = await Promise.all(
      [...agents].sort(() => Math.random() - 0.5).map(async (a) => {
        const r = await http('POST', `/calls/${callId}/accept`, {}, a.token);
        return { agent: a, status: r.status, outcome: r.data?.outcome ?? 'ERROR', ms: r.ms };
      }),
    );

    const won = results.filter((r) => r.outcome === 'ASSIGNED');
    const detail = (await http('GET', `/calls/${callId}`, null, token)).data;
    const attemptsAccepted = detail.attempts.filter((x) => x.status === 'ACCEPTED').length;
    const ok = won.length === 1 && attemptsAccepted === 1 && detail.call.status === 'ASSIGNED' && detail.call.winnerName === won[0].agent.name;
    if (!ok) broken++;
    winners.set(won[0]?.agent.name ?? '—', (winners.get(won[0]?.agent.name ?? '—') ?? 0) + 1);

    console.log(`${B}Ronda ${round}${N}  ${ok ? `${G}✔ un solo ganador${N}` : `${R}✘ ERROR: ${won.length} ganadores${N}`}`);
    for (const r of results) {
      const mark = r.outcome === 'ASSIGNED' ? `${G}●${N}` : '○';
      console.log(`   ${mark} ${r.agent.name}: ${MEANING[r.outcome] ?? r.outcome}  ${D}(${r.ms.toFixed(0)} ms)${N}`);
    }
    // cierra la llamada para liberar al ganador
    await http('POST', `/calls/${callId}/hangup`, { by: 'agent' }, token);
  }

  // verificación final sobre lo guardado
  console.log(`\n${B}Verificación sobre lo guardado${N}`);
  const calls = (await http('GET', '/calls?limit=300', null, token)).data.filter((c) => c.providerCallId.startsWith(`CARRERA-${RUN}-`));
  let multi = 0;
  for (const c of calls) {
    const d = (await http('GET', `/calls/${c.id}`, null, token)).data;
    if (d.attempts.filter((x) => x.status === 'ACCEPTED').length > 1) multi++;
  }
  console.log(`   Llamadas de la carrera: ${calls.length} · con más de un ganador: ${multi === 0 ? `${G}0${N}` : `${R}${multi}${N}`}`);
  console.log(`   Ganadores por agente: ${[...winners].map(([n, c]) => `${n.split(' ').pop()} ${c}`).join(' · ')}`);

  for (const a of agents) await http('PATCH', `/agents/${a.id}`, { active: false }, token);
  console.log(`${D}   Los agentes de la carrera quedaron desactivados.${N}\n`);

  if (broken || multi) {
    console.log(`${R}${B}✘ La asignación única falló en ${broken + multi} caso(s).${N}`);
    process.exit(1);
  }
  console.log(`${G}${B}✔ En las ${ROUNDS} rondas ganó un solo agente y los demás recibieron «ya fue tomada».${N}`);
}

main().catch((err) => {
  console.error(`\n${R}Error:${N} ${err.message}`);
  process.exit(1);
});
