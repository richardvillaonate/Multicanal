// Prueba de carga: entran CALLS llamadas al mismo tiempo y varios agentes compiten por cada una.
// Uso:  API_URL=http://localhost:3000/api CALLS=500 AGENTS=100 RACERS=3 node scripts/load.mjs

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const CALLS = Number(process.env.CALLS ?? 500);
const AGENTS = Number(process.env.AGENTS ?? 100);
const RACERS = Number(process.env.RACERS ?? 3);
const RUN = Date.now().toString(36);
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin123';
let token = '';

import { createInterface } from 'node:readline/promises';

/** La prueba crea agentes y llamadas reales en la base de datos del sistema al que apunta: se pide confirmación. */
async function confirmRun() {
  if (process.env.CONFIRM === 'yes' || process.argv.includes('--yes')) return;
  const msg = `Esta prueba crea ${AGENTS} agentes y ${CALLS} llamadas en la base de datos de ${API}.\nNo se pueden deshacer del todo (los agentes con llamadas solo se pueden desactivar).`;
  if (!process.stdin.isTTY) {
    console.error(`${msg}\nPara ejecutarla sin preguntar: CONFIRM=yes node scripts/load.mjs (o --yes).`);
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

const pick = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, path, body) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ms = performance.now() - started;
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data, ms };
}

function summary(values) {
  if (!values.length) return { n: 0 };
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const avg = s.reduce((a, b) => a + b, 0) / s.length;
  const f = (x) => Math.round(x * 10) / 10;
  return { n: s.length, avg: f(avg), p50: f(q(0.5)), p95: f(q(0.95)), p99: f(q(0.99)), max: f(s[s.length - 1]) };
}

async function main() {
  await confirmRun();
  console.log(`API ${API} · ${CALLS} llamadas · ${AGENTS} agentes · ${RACERS} agentes compiten por llamada\n`);
  const login = await http('POST', '/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASSWORD });
  if (login.status !== 200) throw new Error('No se pudo iniciar sesión como administrador (revisa ADMIN_USER y ADMIN_PASSWORD)');
  token = login.data.token;

  const catalog = (await http('GET', '/catalog')).data;
  const campaigns = catalog.campaigns.map((c) => c.id);
  const products = catalog.products.map((p) => p.id);

  // 1) agentes disponibles, cada uno con 1-2 campañas y 1-2 productos
  const agents = await Promise.all(
    Array.from({ length: AGENTS }, (_, i) =>
      http('POST', '/agents', {
        name: `Carga ${RUN}-${i + 1}`,
        username: `carga.${RUN}.${i + 1}`,
        password: '123456',
        status: 'AVAILABLE',
        campaigns: pick(campaigns, 1 + Math.floor(Math.random() * 2)),
        products: pick(products, 1 + Math.floor(Math.random() * 2)),
      }).then((r) => r.data),
    ),
  );

  // 2) entran todas las llamadas a la vez. Cada corrida usa prospectos distintos: si se repitieran los teléfonos, la
  //    segunda corrida «devolvería» las devoluciones de llamada de la primera, un costo real pero ajeno a lo que se mide.
  const phoneBase = (Date.now() % 8_000_000) + 1_000_000;
  const t0 = performance.now();
  const inbound = await Promise.all(
    Array.from({ length: CALLS }, (_, i) =>
      http('POST', '/calls/inbound', {
        providerCallId: `LOAD-${RUN}-${i}`,
        from: `+1305${phoneBase + i}`,
        campaignId: campaigns[i % campaigns.length],
        product: products[Math.floor(i / campaigns.length) % products.length],
        providerConnectMs: 80 + Math.floor(Math.random() * 300),
      }),
    ),
  );
  const inboundWall = performance.now() - t0;
  const created = inbound.filter((r) => r.status === 201).map((r) => r.data.call);
  const errors = inbound.filter((r) => r.status >= 400).length;
  const ringing = created.filter((c) => c.status === 'RINGING');
  const noAgents = created.filter((c) => c.status === 'NO_AGENTS').length;

  // 3) qué llamadas suenan en cada agente
  const ringingByAgent = await Promise.all(
    agents.map((a) => http('GET', `/agents/${a.id}/ringing`).then((r) => ({ id: a.id, calls: r.data }))),
  );
  const racersByCall = new Map();
  for (const { id, calls } of ringingByAgent) {
    for (const c of calls) {
      if (!racersByCall.has(c.callId)) racersByCall.set(c.callId, []);
      racersByCall.get(c.callId).push(id);
    }
  }

  // 4) varios agentes aceptan cada llamada al mismo tiempo
  const t1 = performance.now();
  const claims = [];
  for (const [callId, ids] of racersByCall) {
    for (const agentId of pick(ids, RACERS)) {
      claims.push(http('POST', `/calls/${callId}/accept`, { agentId }).then((r) => ({ callId, agentId, ...r })));
    }
  }
  const results = await Promise.all(claims);
  const claimWall = performance.now() - t1;

  const won = results.filter((r) => r.status === 200);
  const byOutcome = {};
  for (const r of results) {
    const k = r.status === 200 ? 'ASSIGNED' : (r.data?.outcome ?? `HTTP ${r.status}`);
    byOutcome[k] = (byOutcome[k] ?? 0) + 1;
  }

  // 5) las llamadas sin ganador vencen solas; se espera a que el barrido las cierre
  let stats;
  const deadline = Date.now() + 60_000;
  do {
    await sleep(1000);
    stats = (await http('GET', '/stats')).data;
  } while (stats.distributing > 0 && Date.now() < deadline);

  // 6) verificación de consistencia sobre lo que quedó guardado
  const all = (await http('GET', `/calls?limit=1000`)).data.filter((c) => c.providerCallId.startsWith(`LOAD-${RUN}-`));
  const assigned = all.filter((c) => c.status === 'ASSIGNED');
  const perAgent = new Map();
  for (const c of assigned) perAgent.set(c.winnerAgentId, (perAgent.get(c.winnerAgentId) ?? 0) + 1);
  const duplicatedAgents = [...perAgent.values()].filter((n) => n > 1).length;
  const callsWithTwoWinners = new Set(
    won.map((r) => r.callId).filter((id, i, arr) => arr.indexOf(id) !== i),
  ).size;
  const statusCount = {};
  for (const c of all) statusCount[c.status] = (statusCount[c.status] ?? 0) + 1;

  const report = {
    config: { calls: CALLS, agents: AGENTS, racersPerCall: RACERS },
    inbound: {
      created: created.length,
      errors,
      wallMs: Math.round(inboundWall),
      callsPerSecond: Math.round((CALLS / inboundWall) * 1000),
      latencyMs: summary(inbound.map((r) => r.ms)),
      ringing: ringing.length,
      noAgentsAtEntry: noAgents,
    },
    claims: {
      requests: results.length,
      wallMs: Math.round(claimWall),
      latencyMs: summary(results.map((r) => r.ms)),
      outcomes: byOutcome,
    },
    finalStatus: statusCount,
    assignmentMs: { avg: stats.avgAssignmentMs && Math.round(stats.avgAssignmentMs), p95: stats.p95AssignmentMs && Math.round(stats.p95AssignmentMs) },
    avgNotifyMs: stats.avgNotifyMs && Math.round(stats.avgNotifyMs * 10) / 10,
    consistency: {
      winnersReported: won.length,
      assignedInDb: assigned.length,
      callsWithMoreThanOneWinner: callsWithTwoWinners,
      agentsWithMoreThanOneActiveCall: duplicatedAgents,
      stillDistributing: stats.distributing,
    },
  };
  console.log(JSON.stringify(report, null, 2));

  const ok =
    errors === 0 &&
    callsWithTwoWinners === 0 &&
    duplicatedAgents === 0 &&
    won.length === assigned.length &&
    stats.distributing === 0;
  console.log(ok ? '\nRESULTADO: consistente ✔' : '\nRESULTADO: se detectaron inconsistencias ✘');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
