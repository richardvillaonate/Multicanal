import { Injectable } from '@nestjs/common';

type Queryable = { query: (text: string, params?: any[]) => Promise<any> };

export type CallEventType =
  | 'CALL_RECEIVED'
  | 'DUPLICATE_WEBHOOK'
  | 'CALL_QUEUED'
  | 'DISTRIBUTION_STARTED'
  | 'AGENT_NOTIFIED'
  | 'AGENT_ACKED'
  | 'AGENT_REJECTED'
  | 'AGENT_DISCONNECTED'
  | 'CLAIM_REJECTED'
  | 'CALL_ASSIGNED'
  | 'ATTEMPT_CANCELLED'
  | 'ATTEMPT_MISSED'
  | 'CALL_NO_AGENTS'
  | 'CALL_NO_ANSWER'
  | 'CALL_ABANDONED'
  | 'CALL_TO_AI'
  | 'CALL_TRANSFERRED'
  | 'CALL_COMPLETED'
  | 'CALLBACK_RETURNED'
  | 'PROVIDER_ERROR';

/** Cada evento lleva la hora del reloj de Postgres, así todas las marcas comparten reloj. */
@Injectable()
export class EventsService {
  async record(
    q: Queryable,
    callId: string,
    type: CallEventType,
    agentId: string | null = null,
    detail: Record<string, unknown> = {},
  ) {
    await q.query(
      `INSERT INTO call_events (call_id, agent_id, type, detail) VALUES ($1, $2, $3, $4)`,
      [callId, agentId, type, JSON.stringify(detail)],
    );
  }

  async recordMany(
    q: Queryable,
    callId: string,
    type: CallEventType,
    agentIds: string[],
    detail: Record<string, unknown> = {},
  ) {
    if (!agentIds.length) return;
    await q.query(
      `INSERT INTO call_events (call_id, agent_id, type, detail)
       SELECT $1, unnest($2::uuid[]), $3, $4`,
      [callId, agentIds, type, JSON.stringify(detail)],
    );
  }
}
