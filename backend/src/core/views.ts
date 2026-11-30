// Consultas que arman lo que ven el panel y las consolas. Todas las duraciones salen en ms.

export const CALL_VIEW_SQL = `
  SELECT c.id,
         c.provider_call_id                                                     AS "providerCallId",
         c.from_number                                                          AS "from",
         c.campaign_id                                                          AS "campaignId",
         camp.name                                                              AS "campaignName",
         c.product,
         c.status,
         c.received_at                                                          AS "receivedAt",
         c.queue_deadline                                                       AS "queueDeadline",
         c.ringing_at                                                           AS "ringingAt",
         c.ring_deadline                                                        AS "ringDeadline",
         c.assigned_at                                                          AS "assignedAt",
         c.ended_at                                                             AS "endedAt",
         c.winner_agent_id                                                      AS "winnerAgentId",
         w.name                                                                 AS "winnerName",
         c.handled_by_ai                                                        AS "handledByAi",
         (SELECT name FROM ai_settings WHERE id = 1)                            AS "aiName",
         c.transferred_at                                                       AS "transferredAt",
         c.caller_id                                                            AS "callerId",
         cl.name                                                                AS "callerName",
         (extract(epoch FROM c.assigned_at - coalesce(c.transferred_at, c.received_at)) * 1000)::float8 AS "assignmentMs",
         (extract(epoch FROM coalesce(c.assigned_at, c.ended_at) - c.ringing_at) * 1000)::float8 AS "ringMs",
         c.provider_connect_ms                                                  AS "providerConnectMs",
         (SELECT count(*)::int FROM call_attempts a WHERE a.call_id = c.id)     AS "agentsNotified"
    FROM calls c
    JOIN campaigns camp ON camp.id = c.campaign_id
    LEFT JOIN agents w ON w.id = c.winner_agent_id
    LEFT JOIN callers cl ON cl.id = c.caller_id`;

export const AGENT_VIEW_SQL = `
  SELECT a.id, a.name, a.username, a.phone, a.active, a.status, a.campaigns, a.products,
         a.created_at AS "createdAt",
         (SELECT count(*)::int FROM call_attempts t WHERE t.agent_id = a.id)                          AS "callsReceived",
         (SELECT count(*)::int FROM call_attempts t WHERE t.agent_id = a.id AND t.status = 'ACCEPTED') AS "callsAccepted",
         (SELECT c.id FROM calls c WHERE c.winner_agent_id = a.id AND c.status = 'ASSIGNED' LIMIT 1)   AS "currentCallId",
         a.sim_latency_ms                                                                              AS "simLatencyMs",
         (SELECT (avg(extract(epoch FROM t.acked_at - c.ringing_at)) * 1000)::float8
            FROM call_attempts t JOIN calls c ON c.id = t.call_id
           WHERE t.agent_id = a.id AND t.acked_at IS NOT NULL AND c.ringing_at IS NOT NULL)            AS "avgAckMs"
    FROM agents a`;

export const CALLBACK_VIEW_SQL = `
  SELECT b.id,
         b.call_id                AS "callId",
         b.from_number            AS "from",
         b.campaign_id            AS "campaignId",
         camp.name                AS "campaignName",
         b.product,
         b.reason,
         b.status,
         b.outcome,
         b.agent_id               AS "agentId",
         g.name                   AS "agentName",
         b.returned_call_id       AS "returnedCallId",
         b.created_at             AS "createdAt",
         b.claimed_at             AS "claimedAt",
         b.done_at                AS "doneAt"
    FROM callbacks b
    JOIN campaigns camp ON camp.id = b.campaign_id
    LEFT JOIN agents g ON g.id = b.agent_id`;

export interface CallbackView {
  id: string;
  callId: string;
  from: string;
  campaignId: string;
  campaignName: string;
  product: string;
  reason: 'NO_AGENTS' | 'NO_ANSWER' | 'ABANDONED';
  status: 'PENDING' | 'CLAIMED' | 'DONE' | 'RETURNED' | 'CANCELLED' | 'EXPIRED';
  outcome: string | null;
  agentId: string | null;
  agentName: string | null;
  returnedCallId: string | null;
  createdAt: string;
  claimedAt: string | null;
  doneAt: string | null;
}

export interface CallView {
  id: string;
  providerCallId: string;
  from: string;
  campaignId: string;
  campaignName: string;
  product: string;
  status: string;
  receivedAt: string;
  queueDeadline: string | null;
  ringingAt: string | null;
  ringDeadline: string | null;
  assignedAt: string | null;
  endedAt: string | null;
  winnerAgentId: string | null;
  winnerName: string | null;
  handledByAi: boolean;
  aiName: string | null;
  transferredAt: string | null;
  callerId: string | null;
  callerName: string | null;
  assignmentMs: number | null;
  ringMs: number | null;
  providerConnectMs: number | null;
  agentsNotified: number;
}

export interface AgentView {
  id: string;
  name: string;
  username: string | null;
  phone: string | null;
  active: boolean;
  status: string;
  campaigns: string[];
  products: string[];
  createdAt: string;
  callsReceived: number;
  callsAccepted: number;
  currentCallId: string | null;
  /** Latencia simulada con la que se le entrega el timbre (0 = ninguna). */
  simLatencyMs: number;
  /** Promedio de lo que tarda su consola en confirmar que le llegó el timbre (T2'). */
  avgAckMs: number | null;
}
