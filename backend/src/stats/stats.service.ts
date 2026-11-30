import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';

export interface Stats {
  incoming: number;
  distributing: number;
  queued: number;
  assigned: number;
  unanswered: number;
  agentsAvailable: number;
  agentsBusy: number;
  agentsDisconnected: number;
  avgAssignmentMs: number | null;
  // métricas adicionales
  p95AssignmentMs: number | null;
  p99AssignmentMs: number | null;
  avgNotifyMs: number | null;
  /** Desde que empieza a sonar hasta que el navegador del agente confirma que le llegó (T2'). */
  avgAckMs: number | null;
  p95AckMs: number | null;
  /** Parte de los avisos enviados que el navegador confirmó. */
  ackRate: number | null;
  avgQueueMs: number | null;
  aiHandled: number;
  noAgents: number;
  abandoned: number;
  claimsLost: number;
  answerRate: number | null;
  /** Veces que el proveedor reenvió un evento que ya habíamos procesado. */
  duplicateWebhooks: number;
  /** Llamadas con agente humano que ya terminaron, y cuánto duraron en promedio (de asignada a terminada). */
  completedWithAgent: number;
  avgDurationMs: number | null;
  /** De esas, las que duraron al menos BILLABLE_MIN_SECONDS, y su proporción. */
  billable: number;
  billableRate: number | null;
  /** Devoluciones de llamada: por tomar, tomadas, resueltas, cerradas porque el prospecto volvió a llamar, y cuántas lograron hablar con él. */
  callbacksPending: number;
  callbacksClaimed: number;
  callbacksDone: number;
  callbacksReturned: number;
  callbacksContacted: number;
}

@Injectable()
export class StatsService {
  private scheduled = false;

  constructor(
    private readonly db: Db,
    private readonly realtime: RealtimeService,
  ) {}

  async compute(): Promise<Stats> {
    const { rows } = await this.db.query(`
      SELECT
        (SELECT count(*) FROM calls)                                                  AS incoming,
        (SELECT count(*) FROM calls WHERE status IN ('RECEIVED','QUEUED','RINGING'))  AS distributing,
        (SELECT count(*) FROM calls WHERE status = 'QUEUED')                          AS queued,
        (SELECT avg(extract(epoch FROM ringing_at - coalesce(transferred_at, received_at)) * 1000)
           FROM calls WHERE queue_deadline IS NOT NULL AND ringing_at IS NOT NULL)    AS avg_queue_ms,
        (SELECT count(*) FROM calls WHERE status IN ('ASSIGNED','WITH_AI','COMPLETED')) AS assigned,
        (SELECT count(*) FROM calls WHERE handled_by_ai)                              AS ai_handled,
        (SELECT count(*) FROM calls WHERE status IN ('NO_ANSWER','NO_AGENTS'))        AS unanswered,
        (SELECT count(*) FROM calls WHERE status = 'NO_AGENTS')                       AS no_agents,
        (SELECT count(*) FROM calls WHERE status = 'ABANDONED')                       AS abandoned,
        (SELECT count(*) FROM agents WHERE status = 'AVAILABLE')                      AS agents_available,
        (SELECT count(*) FROM agents WHERE status = 'BUSY')                           AS agents_busy,
        (SELECT count(*) FROM agents WHERE status = 'DISCONNECTED')                   AS agents_disconnected,
        (SELECT avg(extract(epoch FROM assigned_at - coalesce(transferred_at, received_at)) * 1000)
           FROM calls WHERE assigned_at IS NOT NULL)                                  AS avg_assignment_ms,
        (SELECT percentile_cont(0.99) WITHIN GROUP
                  (ORDER BY extract(epoch FROM assigned_at - coalesce(transferred_at, received_at)) * 1000)
           FROM calls WHERE assigned_at IS NOT NULL)                                  AS p99_assignment_ms,
        (SELECT count(*) FROM call_events WHERE type = 'DUPLICATE_WEBHOOK')           AS duplicate_webhooks,
        (SELECT count(*) FROM callbacks WHERE status = 'PENDING')                     AS cb_pending,
        (SELECT count(*) FROM callbacks WHERE status = 'CLAIMED')                     AS cb_claimed,
        (SELECT count(*) FROM callbacks WHERE status = 'DONE')                        AS cb_done,
        (SELECT count(*) FROM callbacks WHERE status = 'RETURNED')                    AS cb_returned,
        (SELECT count(*) FROM callbacks WHERE status = 'DONE' AND outcome LIKE 'CONTACTED%') AS cb_contacted,
        (SELECT count(*) FROM calls
          WHERE status = 'COMPLETED' AND winner_agent_id IS NOT NULL
            AND assigned_at IS NOT NULL AND ended_at IS NOT NULL)                     AS completed_with_agent,
        (SELECT avg(extract(epoch FROM ended_at - assigned_at) * 1000) FROM calls
          WHERE status = 'COMPLETED' AND winner_agent_id IS NOT NULL
            AND assigned_at IS NOT NULL AND ended_at IS NOT NULL)                     AS avg_duration_ms,
        (SELECT count(*) FROM calls
          WHERE status = 'COMPLETED' AND winner_agent_id IS NOT NULL
            AND assigned_at IS NOT NULL AND ended_at IS NOT NULL
            AND extract(epoch FROM ended_at - assigned_at) >= $1::float8)             AS billable,
        (SELECT percentile_cont(0.95) WITHIN GROUP
                  (ORDER BY extract(epoch FROM assigned_at - coalesce(transferred_at, received_at)) * 1000)
           FROM calls WHERE assigned_at IS NOT NULL)                                  AS p95_assignment_ms,
        (SELECT avg(extract(epoch FROM a.notified_at - coalesce(c.transferred_at, c.received_at)) * 1000)
           FROM call_attempts a JOIN calls c ON c.id = a.call_id
          WHERE a.notified_at IS NOT NULL)                                            AS avg_notify_ms,
        (SELECT avg(extract(epoch FROM a.acked_at - c.ringing_at) * 1000)
           FROM call_attempts a JOIN calls c ON c.id = a.call_id
          WHERE a.acked_at IS NOT NULL AND c.ringing_at IS NOT NULL)                  AS avg_ack_ms,
        (SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM a.acked_at - c.ringing_at) * 1000)
           FROM call_attempts a JOIN calls c ON c.id = a.call_id
          WHERE a.acked_at IS NOT NULL AND c.ringing_at IS NOT NULL)                  AS p95_ack_ms,
        (SELECT count(*) FROM call_attempts WHERE acked_at IS NOT NULL)               AS acked,
        (SELECT count(*) FROM call_attempts WHERE notified_at IS NOT NULL)            AS notified,
        (SELECT count(*) FROM call_events WHERE type = 'CLAIM_REJECTED')              AS claims_lost
    `, [config.billableMinSeconds]);
    const r = rows[0];
    const n = (v: any) => (v === null || v === undefined ? null : Number(v));
    const assigned = Number(r.assigned);
    const finished = assigned + Number(r.unanswered) + Number(r.abandoned);
    return {
      incoming: Number(r.incoming),
      distributing: Number(r.distributing),
      queued: Number(r.queued),
      assigned,
      unanswered: Number(r.unanswered),
      agentsAvailable: Number(r.agents_available),
      agentsBusy: Number(r.agents_busy),
      agentsDisconnected: Number(r.agents_disconnected),
      avgAssignmentMs: n(r.avg_assignment_ms),
      p95AssignmentMs: n(r.p95_assignment_ms),
      p99AssignmentMs: n(r.p99_assignment_ms),
      avgNotifyMs: n(r.avg_notify_ms),
      avgAckMs: n(r.avg_ack_ms),
      p95AckMs: n(r.p95_ack_ms),
      ackRate: Number(r.notified) > 0 ? Math.min(1, Number(r.acked) / Number(r.notified)) : null,
      avgQueueMs: n(r.avg_queue_ms),
      aiHandled: Number(r.ai_handled),
      noAgents: Number(r.no_agents),
      abandoned: Number(r.abandoned),
      claimsLost: Number(r.claims_lost),
      answerRate: finished > 0 ? assigned / finished : null,
      duplicateWebhooks: Number(r.duplicate_webhooks),
      completedWithAgent: Number(r.completed_with_agent),
      avgDurationMs: n(r.avg_duration_ms),
      billable: Number(r.billable),
      billableRate: Number(r.completed_with_agent) > 0 ? Number(r.billable) / Number(r.completed_with_agent) : null,
      callbacksPending: Number(r.cb_pending),
      callbacksClaimed: Number(r.cb_claimed),
      callbacksDone: Number(r.cb_done),
      callbacksReturned: Number(r.cb_returned),
      callbacksContacted: Number(r.cb_contacted),
    };
  }

  /** Agrupa los cambios que llegan casi juntos en un solo recálculo. */
  scheduleBroadcast(delayMs = 150) {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(async () => {
      this.scheduled = false;
      try {
        this.realtime.toMonitor('stats:updated', await this.compute());
      } catch {
        // si falla se reintenta con el siguiente cambio
      }
    }, delayMs).unref();
  }
}
