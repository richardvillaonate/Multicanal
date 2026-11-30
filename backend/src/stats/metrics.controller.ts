import { Controller, Get, Header, Headers, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Public } from '../auth/auth.decorators';
import { AuthService } from '../auth/auth.service';
import { config } from '../config';
import { Db } from '../db/db.service';
import { Stats, StatsService } from './stats.service';

const CALL_STATUSES = ['RECEIVED', 'QUEUED', 'RINGING', 'ASSIGNED', 'WITH_AI', 'COMPLETED', 'NO_ANSWER', 'NO_AGENTS', 'ABANDONED'];
const AGENT_STATUSES = ['AVAILABLE', 'BUSY', 'DISCONNECTED'];

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Las mismas cifras del panel en el formato de texto de Prometheus (tiempos en segundos, como pide la convención). */
export function toPrometheus(s: Stats, calls: Record<string, number>, agents: Record<string, number>): string {
  const out: string[] = [];
  const metric = (name: string, type: 'gauge' | 'counter', help: string, samples: [string, number | null][]) => {
    const rows = samples.filter(([, v]) => v !== null && Number.isFinite(v));
    if (!rows.length) return;
    out.push(`# HELP multicanal_${name} ${help}`, `# TYPE multicanal_${name} ${type}`);
    for (const [labels, v] of rows) out.push(`multicanal_${name}${labels} ${v}`);
  };
  const sec = (ms: number | null) => (ms === null ? null : ms / 1000);

  metric('calls', 'gauge', 'Llamadas por estado.', CALL_STATUSES.map((st) => [`{status="${st}"}`, calls[st] ?? 0]));
  metric('agents', 'gauge', 'Agentes por estado.', AGENT_STATUSES.map((st) => [`{status="${st}"}`, agents[st] ?? 0]));
  metric('callbacks', 'gauge', 'Devoluciones de llamada por estado.', [
    ['{status="PENDING"}', s.callbacksPending],
    ['{status="CLAIMED"}', s.callbacksClaimed],
    ['{status="DONE"}', s.callbacksDone],
    ['{status="RETURNED"}', s.callbacksReturned],
  ]);
  metric('callbacks_contacted_total', 'counter', 'Devoluciones resueltas en las que se logró hablar con el prospecto.', [['', s.callbacksContacted]]);
  metric('calls_received_total', 'counter', 'Llamadas entrantes desde que se creó la base.', [['', s.incoming]]);
  metric('assignment_seconds', 'gauge', 'Tiempo desde que entra la llamada hasta que se asigna.', [
    ['{quantile="avg"}', sec(s.avgAssignmentMs)],
    ['{quantile="0.95"}', sec(s.p95AssignmentMs)],
    ['{quantile="0.99"}', sec(s.p99AssignmentMs)],
  ]);
  metric('notify_seconds', 'gauge', 'Promedio desde que entra la llamada hasta que se avisó a los agentes.', [['', sec(s.avgNotifyMs)]]);
  metric('ack_seconds', 'gauge', 'Desde que suena hasta que el navegador del agente confirma que le llegó.', [
    ['{quantile="avg"}', sec(s.avgAckMs)],
    ['{quantile="0.95"}', sec(s.p95AckMs)],
  ]);
  metric('ack_ratio', 'gauge', 'Parte de los avisos que el navegador confirmó.', [['', s.ackRate]]);
  metric('queue_wait_seconds', 'gauge', 'Promedio de espera en cola de las llamadas que después sonaron.', [['', sec(s.avgQueueMs)]]);
  metric('answer_ratio', 'gauge', 'Asignadas sobre las ya terminadas.', [['', s.answerRate]]);
  metric('claims_lost_total', 'counter', 'Aceptaciones que llegaron tarde (la llamada ya era de otro).', [['', s.claimsLost]]);
  metric('duplicate_webhooks_total', 'counter', 'Eventos repetidos del proveedor que se reconocieron y no se procesaron.', [['', s.duplicateWebhooks]]);
  metric('billable_calls_total', 'counter', `Llamadas con agente de al menos ${config.billableMinSeconds} s.`, [['', s.billable]]);
  metric('billable_ratio', 'gauge', 'Facturables sobre las llamadas con agente ya terminadas.', [['', s.billableRate]]);
  metric('call_duration_seconds', 'gauge', 'Duración promedio de las llamadas con agente (de asignada a terminada).', [['', sec(s.avgDurationMs)]]);
  return out.join('\n') + '\n';
}

@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly stats: StatsService,
    private readonly auth: AuthService,
    private readonly db: Db,
  ) {}

  /**
   * Para Prometheus. Se entra con la sesión del administrador o, si se define METRICS_TOKEN, con esa llave
   * (Authorization: Bearer <llave>), que es lo que se configura en el raspador.
   */
  @Public()
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async get(@Headers('authorization') header = '') {
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const byKey = config.metricsToken !== '' && token !== '' && same(token, config.metricsToken);
    const byAdmin = !byKey && token !== '' && this.auth.verify(token)?.role === 'admin';
    if (!byKey && !byAdmin) throw new UnauthorizedException('Se necesita sesión de administrador o la llave de métricas');

    const [s, calls, agents] = await Promise.all([
      this.stats.compute(),
      this.db.query('SELECT status, count(*)::int AS n FROM calls GROUP BY status'),
      this.db.query('SELECT status, count(*)::int AS n FROM agents GROUP BY status'),
    ]);
    const toMap = (rows: { status: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.status, r.n]));
    return toPrometheus(s, toMap(calls.rows), toMap(agents.rows));
  }
}
