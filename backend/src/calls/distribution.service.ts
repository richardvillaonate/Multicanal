import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { config } from '../config';
import { EventsService } from '../core/events.service';
import { Notifier } from '../core/notifier.service';
import { CallView } from '../core/views';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CallbacksService } from './callbacks.service';
import { createCallback } from './callbacks.sql';
import { TelephonyProvider } from '../telephony/telephony.port';

export type FailureCode =
  | 'CALL_NOT_FOUND'
  | 'AGENT_NOT_FOUND'
  | 'ALREADY_TAKEN'
  | 'CALL_ENDED'
  | 'AGENT_NOT_AVAILABLE'
  | 'NOT_RINGING'
  | 'NOT_WITH_AI'
  | 'NOT_ASSIGNED';

export interface DispatchInput {
  id: string;
  providerCallId: string;
  from: string;
  campaignId: string;
  product: string;
}

export type Outcome = { ok: true; call: CallView } | { ok: false; code: FailureCode };

/** Se lanza dentro de una transacción para deshacerla completa. */
class Abort extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}

@Injectable()
export class DistributionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DistributionService.name);
  private timer?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    private readonly db: Db,
    private readonly events: EventsService,
    private readonly notifier: Notifier,
    private readonly realtime: RealtimeService,
    private readonly telephony: TelephonyProvider,
    private readonly callbacks: CallbacksService,
  ) {}

  onModuleInit() {
    if (config.sweepIntervalMs > 0) {
      this.timer = setInterval(() => void this.sweep(), config.sweepIntervalMs);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- distribución

  /**
   * Busca agentes elegibles y disponibles y hace sonar la llamada en todos a la vez.
   * Si no hay ninguno, la llamada espera en cola (hasta QUEUE_TIMEOUT_MS) y se vuelve a
   * intentar cada vez que un agente queda disponible. `exclude` deja fuera a agentes que ya
   * recibieron otra llamada de la cola en esta misma pasada.
   * Devuelve los agentes a los que sonó.
   */
  async dispatch(call: DispatchInput, exclude: string[] = []): Promise<string[]> {
    const callId = call.id;

    const eligible = await this.db.query(
      `SELECT id, phone, sim_latency_ms AS "latencyMs" FROM agents
        WHERE status = 'AVAILABLE' AND $1 = ANY(campaigns) AND $2 = ANY(products)
          AND id <> ALL($3::uuid[])`,
      [call.campaignId, call.product, exclude],
    );
    const agentIds: string[] = eligible.rows.map((r) => r.id);
    const phones = new Map<string, string | null>(eligible.rows.map((r) => [r.id, r.phone]));
    const latencies = new Map<string, number>(eligible.rows.map((r) => [r.id, Number(r.latencyMs) || 0]));

    if (!agentIds.length) {
      await this.queueOrEnd(callId);
      return [];
    }

    const started = await this.db.tx(async (tx) => {
      const u = await tx.query(
        `UPDATE calls
            SET status = 'RINGING',
                ringing_at = clock_timestamp(),
                ring_deadline = clock_timestamp() + ($2::int * interval '1 millisecond')
          WHERE id = $1 AND status IN ('RECEIVED', 'QUEUED')
      RETURNING ringing_at AS "ringingAt", ring_deadline AS "ringDeadline",
                handled_by_ai AS "fromAi",
                (extract(epoch FROM clock_timestamp() - coalesce(transferred_at, received_at)) * 1000)::float8 AS "waitedMs"`,
        [callId, config.ringTimeoutMs],
      );
      if (!u.rowCount) return null; // otra pasada o el prospecto ya la movieron
      await tx.query(
        `INSERT INTO call_attempts (call_id, agent_id, status)
         SELECT $1, unnest($2::uuid[]), 'RINGING'`,
        [callId, agentIds],
      );
      await this.events.record(tx, callId, 'DISTRIBUTION_STARTED', null, {
        eligibleAgents: agentIds.length,
        ringTimeoutMs: config.ringTimeoutMs,
        waitedMs: Math.round(u.rows[0].waitedMs),
      });
      return u.rows[0];
    });
    if (!started) return [];

    const payload = {
      callId,
      from: call.from,
      campaignId: call.campaignId,
      product: call.product,
      ringingAt: started.ringingAt,
      ringDeadline: started.ringDeadline,
      waitedMs: Math.round(started.waitedMs),
      // la llamada viene de la agente IA (el llamante pidió hablar con una persona)
      fromAi: started.fromAi === true,
    };
    await Promise.all(
      agentIds.map(async (agentId) => {
        this.ring(callId, agentId, payload, latencies.get(agentId) ?? 0);
        await this.runProvider(callId, 'ring', () =>
          this.telephony.ring({
            callId,
            providerCallId: call.providerCallId,
            agentId,
            agentPhone: phones.get(agentId),
          }),
        );
      }),
    );

    // Marca de "ya notifiqué": una sola sentencia para todos los agentes.
    const notified = await this.db.query(
      `UPDATE call_attempts SET notified_at = clock_timestamp()
        WHERE call_id = $1 AND notified_at IS NULL RETURNING agent_id`,
      [callId],
    );
    await this.events.recordMany(
      this.db,
      callId,
      'AGENT_NOTIFIED',
      notified.rows.map((r) => r.agent_id),
    );
    await this.notifier.callChanged(callId);
    return agentIds;
  }

  /**
   * Entrega el timbre al agente. Con latencia simulada (solo para demostrar el escenario de latencia) lo emite más tarde,
   * y solo si ese agente sigue sonando: si otro ya ganó, no se le entrega un timbre viejo.
   */
  private ring(callId: string, agentId: string, payload: unknown, latencyMs: number) {
    if (latencyMs <= 0) return this.realtime.toAgent(agentId, 'call:ringing', payload);
    setTimeout(async () => {
      try {
        const { rowCount } = await this.db.query(
          `SELECT 1 FROM call_attempts a JOIN calls c ON c.id = a.call_id
            WHERE a.call_id = $1 AND a.agent_id = $2 AND a.status = 'RINGING' AND c.status = 'RINGING'`,
          [callId, agentId],
        );
        if (rowCount) this.realtime.toAgent(agentId, 'call:ringing', payload);
      } catch {
        // el timbre simulado se pierde: no afecta a la decisión de negocio
      }
    }, latencyMs).unref();
  }

  /** Sin agentes: la llamada espera en cola, o termina enseguida si la cola está desactivada. */
  private async queueOrEnd(callId: string) {
    await this.db.tx(async (tx) => {
      if (config.queueTimeoutMs > 0) {
        const u = await tx.query(
          `UPDATE calls
              SET status = 'QUEUED',
                  queue_deadline = clock_timestamp() + ($2::int * interval '1 millisecond')
            WHERE id = $1 AND status = 'RECEIVED'`,
          [callId, config.queueTimeoutMs],
        );
        if (u.rowCount) {
          await this.events.record(tx, callId, 'CALL_QUEUED', null, {
            reason: 'NO_AGENTS_AVAILABLE',
            queueTimeoutMs: config.queueTimeoutMs,
          });
        }
      } else {
        const u = await tx.query(
          `UPDATE calls SET status = 'NO_AGENTS', ended_at = clock_timestamp()
            WHERE id = $1 AND status = 'RECEIVED'`,
          [callId],
        );
        if (u.rowCount) {
          await this.events.record(tx, callId, 'CALL_NO_AGENTS');
          await createCallback(tx, callId, 'NO_AGENTS', config.callbackTtlMs > 0);
        }
      }
    });
    await this.notifier.callChanged(callId);
  }

  // ---------------------------------------------------------------- cola de espera

  private draining: Promise<void> | null = null;
  private drainAgain = false;

  /**
   * Ofrece las llamadas en cola a los agentes que ya están disponibles. Se llama cuando un
   * agente queda libre (termina una llamada, se conecta o se pone disponible) y, como red de
   * seguridad, en cada barrido. Va de la más antigua a la más nueva y a cada agente le toca
   * como máximo una llamada por pasada, para no sonarle cinco a la vez.
   */
  dispatchQueued(): Promise<void> {
    if (this.draining) {
      this.drainAgain = true;
      return this.draining;
    }
    this.draining = (async () => {
      do {
        this.drainAgain = false;
        await this.drainOnce();
      } while (this.drainAgain);
    })()
      .catch((err) => this.logger.error(`cola de espera: ${(err as Error).message}`))
      .finally(() => {
        this.draining = null;
      });
    return this.draining;
  }

  private async drainOnce() {
    const { rows } = await this.db.query(
      `SELECT id, provider_call_id AS "providerCallId", from_number AS "from",
              campaign_id AS "campaignId", product
         FROM calls WHERE status = 'QUEUED' ORDER BY received_at LIMIT 100`,
    );
    const used: string[] = [];
    for (const call of rows) {
      used.push(...(await this.dispatch(call, used)));
    }
  }

  // ---------------------------------------------------------------- reclamar

  /**
   * Un agente intenta quedarse con la llamada. La asignación única la garantiza
   * Postgres: el UPDATE condicionado (status = 'RINGING') solo lo puede ganar una
   * transacción, y el índice único one_winner_per_call es la red de seguridad.
   */
  async accept(callId: string, agentId: string): Promise<Outcome> {
    if (!(await this.agentExists(agentId))) return { ok: false, code: 'AGENT_NOT_FOUND' };

    // Revisión barata, sin bloqueos, para no tocar filas si el agente ni siquiera estaba sonando.
    const ringing = await this.db.query(
      `SELECT 1 FROM call_attempts WHERE call_id = $1 AND agent_id = $2 AND status = 'RINGING'`,
      [callId, agentId],
    );
    if (!ringing.rowCount) return this.lostClaim(callId, agentId);

    const startedAt = Date.now();
    let cancelled: string[] = [];
    let providerCallId = '';
    let agentPhone: string | null = null;
    try {
      await this.db.tx(async (tx) => {
        // 1) el agente pasa a ocupado solo si sigue disponible
        const a = await tx.query(
          `UPDATE agents SET status = 'BUSY' WHERE id = $1 AND status = 'AVAILABLE' RETURNING phone`,
          [agentId],
        );
        if (!a.rowCount) throw new Abort('AGENT_NOT_AVAILABLE');
        agentPhone = a.rows[0].phone;

        // 2) la llamada se asigna solo si sigue sonando
        const c = await tx.query(
          `UPDATE calls
              SET status = 'ASSIGNED', winner_agent_id = $2, assigned_at = clock_timestamp()
            WHERE id = $1 AND status = 'RINGING'
        RETURNING provider_call_id AS "providerCallId",
                  (extract(epoch FROM clock_timestamp() - coalesce(transferred_at, received_at)) * 1000)::float8 AS "elapsedMs"`,
          [callId, agentId],
        );
        if (!c.rowCount) throw new Abort('ALREADY_TAKEN');
        providerCallId = c.rows[0].providerCallId;

        // 3) el intento de este agente queda aceptado
        const t = await tx.query(
          `UPDATE call_attempts SET status = 'ACCEPTED', responded_at = clock_timestamp()
            WHERE call_id = $1 AND agent_id = $2 AND status = 'RINGING'`,
          [callId, agentId],
        );
        if (!t.rowCount) throw new Abort('NOT_RINGING');

        // 4) se cancelan los intentos restantes
        const rest = await tx.query(
          `UPDATE call_attempts SET status = 'CANCELLED', responded_at = clock_timestamp()
            WHERE call_id = $1 AND status = 'RINGING' RETURNING agent_id`,
          [callId],
        );
        cancelled = rest.rows.map((r) => r.agent_id);

        await this.events.record(tx, callId, 'CALL_ASSIGNED', agentId, {
          elapsedMs: c.rows[0].elapsedMs,
        });
        await this.events.recordMany(tx, callId, 'ATTEMPT_CANCELLED', cancelled, {
          reason: 'TAKEN_BY_OTHER',
        });
      });
    } catch (err) {
      if (err instanceof Abort) return this.lostClaim(callId, agentId);
      throw err;
    }

    const call = await this.notifier.callChanged(callId);
    await this.notifier.agentChanged(agentId);
    this.realtime.toAgent(agentId, 'call:assigned', { callId });
    for (const other of cancelled) {
      this.realtime.toAgent(other, 'call:taken', {
        callId,
        winnerAgentId: agentId,
        winnerName: call?.winnerName ?? null,
      });
      void this.runProvider(callId, 'cancelRing', () =>
        this.telephony.cancelRing({ callId, providerCallId, agentId: other }),
      );
    }
    void this.runProvider(callId, 'bridge', () =>
      this.telephony.bridge({ callId, providerCallId, agentId, agentPhone }),
    );
    this.logger.debug(`call ${callId} asignada a ${agentId} (${Date.now() - startedAt} ms)`);
    return { ok: true, call: call! };
  }

  /** El agente no consiguió la llamada: se explica por qué y, si otro ya la tenía, se deja constancia. */
  private async lostClaim(callId: string, agentId: string): Promise<Outcome> {
    const outcome = await this.explain(callId, agentId, undefined, true);
    if (!outcome.ok && outcome.code === 'ALREADY_TAKEN') {
      await this.events.record(this.db, callId, 'CLAIM_REJECTED', agentId, {
        reason: 'ALREADY_TAKEN',
      });
      await this.notifier.callChanged(callId);
    }
    return outcome;
  }

  /** El agente rechaza: si ya nadie más está sonando, la llamada se da por no contestada. */
  async reject(callId: string, agentId: string): Promise<Outcome> {
    if (!(await this.agentExists(agentId))) return { ok: false, code: 'AGENT_NOT_FOUND' };
    const code = await this.closeAttempt(callId, agentId, 'REJECTED');
    if (code) return this.explain(callId, agentId, code);
    const call = await this.notifier.callChanged(callId);
    await this.notifier.agentChanged(agentId);
    return { ok: true, call: call! };
  }

  /**
   * Cierra el intento de un agente (rechazo o desconexión). Los bloqueos siguen el orden
   * llamada → intento, igual que el barrido y el colgado, para que nunca se crucen.
   */
  private async closeAttempt(
    callId: string,
    agentId: string,
    status: 'REJECTED' | 'MISSED',
  ): Promise<FailureCode | null> {
    try {
      await this.db.tx(async (tx) => {
        const c = await tx.query(`SELECT status FROM calls WHERE id = $1 FOR UPDATE`, [callId]);
        if (!c.rowCount) throw new Abort('CALL_NOT_FOUND');
        if (c.rows[0].status !== 'RINGING') throw new Abort('NOT_RINGING');

        const t = await tx.query(
          `UPDATE call_attempts SET status = $3, responded_at = clock_timestamp()
            WHERE call_id = $1 AND agent_id = $2 AND status = 'RINGING'`,
          [callId, agentId, status],
        );
        if (!t.rowCount) throw new Abort('NOT_RINGING');
        await this.events.record(
          tx,
          callId,
          status === 'REJECTED' ? 'AGENT_REJECTED' : 'AGENT_DISCONNECTED',
          agentId,
        );

        const left = await tx.query(
          `SELECT count(*)::int AS n FROM call_attempts WHERE call_id = $1 AND status = 'RINGING'`,
          [callId],
        );
        if (left.rows[0].n === 0) {
          await tx.query(
            `UPDATE calls SET status = 'NO_ANSWER', ended_at = clock_timestamp() WHERE id = $1`,
            [callId],
          );
          await this.events.record(tx, callId, 'CALL_NO_ANSWER', null, {
            reason: status === 'REJECTED' ? 'ALL_REJECTED' : 'NO_AGENTS_LEFT',
          });
          await createCallback(tx, callId, 'NO_ANSWER', config.callbackTtlMs > 0);
        }
      });
      return null;
    } catch (err) {
      if (err instanceof Abort) return err.code;
      throw err;
    }
  }

  // ---------------------------------------------------------------- vencimiento

  /** Da por no contestadas las llamadas que superaron su tiempo de timbrado. */
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const { rows } = await this.db.query(
        `SELECT id FROM calls
          WHERE status = 'RINGING' AND ring_deadline <= clock_timestamp()
          ORDER BY ring_deadline LIMIT 200`,
      );
      let expired = 0;
      for (const { id } of rows) {
        if (await this.expire(id)) expired++;
      }
      expired += await this.expireQueued();
      await this.callbacks.expireOld();
      await this.dispatchQueued(); // red de seguridad: ofrece lo que siga en cola
      return expired;
    } catch (err) {
      this.logger.error(`barrido fallido: ${(err as Error).message}`);
      return 0;
    } finally {
      this.sweeping = false;
    }
  }

  /** Las llamadas que esperaron en cola más de QUEUE_TIMEOUT_MS terminan como «sin agentes». */
  private async expireQueued(): Promise<number> {
    const { rows } = await this.db.query(
      `SELECT id FROM calls
        WHERE status = 'QUEUED' AND queue_deadline <= clock_timestamp()
        ORDER BY queue_deadline LIMIT 200`,
    );
    let n = 0;
    for (const { id } of rows) {
      const done = await this.db.tx(async (tx) => {
        const u = await tx.query(
          `UPDATE calls SET status = 'NO_AGENTS', ended_at = clock_timestamp()
            WHERE id = $1 AND status = 'QUEUED' AND queue_deadline <= clock_timestamp()`,
          [id],
        );
        if (!u.rowCount) return false; // un agente se desocupó justo antes
        await this.events.record(tx, id, 'CALL_NO_AGENTS', null, {
          reason: 'QUEUE_TIMEOUT',
          queueTimeoutMs: config.queueTimeoutMs,
        });
        await createCallback(tx, id, 'NO_AGENTS', config.callbackTtlMs > 0);
        return true;
      });
      if (done) {
        n++;
        await this.notifier.callChanged(id);
      }
    }
    return n;
  }

  private async expire(callId: string): Promise<boolean> {
    let missed: string[] = [];
    let providerCallId = '';
    const done = await this.db.tx(async (tx) => {
      const u = await tx.query(
        `UPDATE calls SET status = 'NO_ANSWER', ended_at = clock_timestamp()
          WHERE id = $1 AND status = 'RINGING' AND ring_deadline <= clock_timestamp()
      RETURNING provider_call_id AS "providerCallId"`,
        [callId],
      );
      if (!u.rowCount) return false; // alguien la asignó o la colgó justo antes
      providerCallId = u.rows[0].providerCallId;
      const m = await tx.query(
        `UPDATE call_attempts SET status = 'MISSED', responded_at = clock_timestamp()
          WHERE call_id = $1 AND status = 'RINGING' RETURNING agent_id`,
        [callId],
      );
      missed = m.rows.map((r) => r.agent_id);
      await this.events.record(tx, callId, 'CALL_NO_ANSWER', null, {
        reason: 'RING_TIMEOUT',
        ringTimeoutMs: config.ringTimeoutMs,
      });
      await this.events.recordMany(tx, callId, 'ATTEMPT_MISSED', missed);
      await createCallback(tx, callId, 'NO_ANSWER', config.callbackTtlMs > 0);
      return true;
    });
    if (!done) return false;
    await this.releaseAgents(callId, providerCallId, missed, 'TIMEOUT');
    await this.notifier.callChanged(callId);
    return true;
  }

  // ---------------------------------------------------------------- agente IA

  /**
   * Pasa una llamada que suena o espera en cola al agente IA (Leia). Es una asignación como cualquier otra: gana
   * quien la reclame primero. Si un agente humano la aceptó un instante antes, esta operación pierde y no cambia nada.
   */
  async assignToAi(callId: string): Promise<Outcome> {
    let cancelled: string[] = [];
    let providerCallId = '';
    try {
      await this.db.tx(async (tx) => {
        const c = await tx.query(
          `SELECT status, provider_call_id AS "providerCallId" FROM calls WHERE id = $1 FOR UPDATE`,
          [callId],
        );
        if (!c.rowCount) throw new Abort('CALL_NOT_FOUND');
        if (!['RINGING', 'QUEUED', 'RECEIVED'].includes(c.rows[0].status)) throw new Abort('NOT_RINGING');
        providerCallId = c.rows[0].providerCallId;

        await tx.query(
          `UPDATE calls SET status = 'WITH_AI', handled_by_ai = true, assigned_at = clock_timestamp() WHERE id = $1`,
          [callId],
        );
        const r = await tx.query(
          `UPDATE call_attempts SET status = 'CANCELLED', responded_at = clock_timestamp()
            WHERE call_id = $1 AND status = 'RINGING' RETURNING agent_id`,
          [callId],
        );
        cancelled = r.rows.map((x) => x.agent_id);
        await this.events.record(tx, callId, 'CALL_TO_AI', null, { from: c.rows[0].status });
        await this.events.recordMany(tx, callId, 'ATTEMPT_CANCELLED', cancelled, { reason: 'TAKEN_BY_AI' });
      });
    } catch (err) {
      if (err instanceof Abort) return this.explain(callId, '', err.code === 'CALL_NOT_FOUND' ? err.code : undefined);
      throw err;
    }
    await this.releaseAgents(callId, providerCallId, cancelled, 'AI');
    const call = await this.notifier.callChanged(callId);
    return { ok: true, call: call! };
  }

  /**
   * La persona pidió hablar con un agente: la llamada sale de la agente IA y vuelve a distribuirse entre los agentes
   * elegibles (suena a todos a la vez y gana el primero que acepta), o espera en la cola si están ocupados.
   * El paso WITH_AI → RECEIVED es condicional (solo lo gana una transacción), igual que aceptar o enviar a la IA.
   */
  async transferFromAi(callId: string): Promise<Outcome> {
    let input: DispatchInput | null = null;
    try {
      await this.db.tx(async (tx) => {
        const c = await tx.query(
          `SELECT status, provider_call_id AS "providerCallId", from_number AS "from",
                  campaign_id AS "campaignId", product
             FROM calls WHERE id = $1 FOR UPDATE`,
          [callId],
        );
        if (!c.rowCount) throw new Abort('CALL_NOT_FOUND');
        if (c.rows[0].status !== 'WITH_AI') throw new Abort('NOT_WITH_AI');
        await tx.query(
          `UPDATE calls SET status = 'RECEIVED', assigned_at = NULL, transferred_at = clock_timestamp() WHERE id = $1`,
          [callId],
        );
        // los intentos de antes de que la IA la tomara se cerraron: la ronda con humanos empieza limpia
        await tx.query(`DELETE FROM call_attempts WHERE call_id = $1`, [callId]);
        await this.events.record(tx, callId, 'CALL_TRANSFERRED', null, { from: 'AI' });
        input = {
          id: callId,
          providerCallId: c.rows[0].providerCallId,
          from: c.rows[0].from,
          campaignId: c.rows[0].campaignId,
          product: c.rows[0].product,
        };
      });
    } catch (err) {
      if (err instanceof Abort) return err.code === 'CALL_NOT_FOUND' ? { ok: false, code: 'CALL_NOT_FOUND' } : { ok: false, code: 'NOT_WITH_AI' };
      throw err;
    }
    await this.dispatch(input!);
    const call = await this.notifier.getCall(callId);
    return { ok: true, call: call! };
  }

  // ---------------------------------------------------------------- colgar

  /**
   * Fin de la llamada.
   *  - prospecto cuelga mientras suena o espera en cola → ABANDONED, se cancelan los intentos
   *  - cualquiera cuelga ya asignada    → COMPLETED, el agente se libera
   */
  async hangup(callId: string, by: 'prospect' | 'agent'): Promise<Outcome> {
    const pre = await this.db.query(
      `SELECT winner_agent_id AS "winner" FROM calls WHERE id = $1`,
      [callId],
    );
    if (!pre.rowCount) return { ok: false, code: 'CALL_NOT_FOUND' };
    const winnerConnected = pre.rows[0].winner
      ? await this.realtime.isAgentConnected(pre.rows[0].winner)
      : false;

    let cancelled: string[] = [];
    let providerCallId = '';
    let released: string | null = null;
    try {
      await this.db.tx(async (tx) => {
        const c = await tx.query(
          `SELECT status, winner_agent_id AS "winner", provider_call_id AS "providerCallId"
             FROM calls WHERE id = $1 FOR UPDATE`,
          [callId],
        );
        const { status, winner } = c.rows[0];
        providerCallId = c.rows[0].providerCallId;

        if (status === 'RINGING' || status === 'QUEUED') {
          if (by !== 'prospect') throw new Abort('NOT_ASSIGNED');
          await tx.query(
            `UPDATE calls SET status = 'ABANDONED', ended_at = clock_timestamp() WHERE id = $1`,
            [callId],
          );
          const r = await tx.query(
            `UPDATE call_attempts SET status = 'CANCELLED', responded_at = clock_timestamp()
              WHERE call_id = $1 AND status = 'RINGING' RETURNING agent_id`,
            [callId],
          );
          cancelled = r.rows.map((x) => x.agent_id);
          await this.events.record(tx, callId, 'CALL_ABANDONED', null, { by });
          await this.events.recordMany(tx, callId, 'ATTEMPT_CANCELLED', cancelled, {
            reason: 'PROSPECT_HANGUP',
          });
          await createCallback(tx, callId, 'ABANDONED', config.callbackTtlMs > 0);
        } else if (status === 'WITH_AI') {
          // la conversación con el agente IA terminó (la cortó la persona o la terminó el administrador)
          await tx.query(
            `UPDATE calls SET status = 'COMPLETED', ended_at = clock_timestamp() WHERE id = $1`,
            [callId],
          );
          await this.events.record(tx, callId, 'CALL_COMPLETED', null, { by, ai: true });
        } else if (status === 'ASSIGNED') {
          await tx.query(
            `UPDATE calls SET status = 'COMPLETED', ended_at = clock_timestamp() WHERE id = $1`,
            [callId],
          );
          // el agente vuelve a disponible de inmediato; si perdió la conexión, queda desconectado
          await tx.query(
            `UPDATE agents SET status = $2 WHERE id = $1 AND status = 'BUSY'`,
            [winner, winnerConnected ? 'AVAILABLE' : 'DISCONNECTED'],
          );
          released = winner;
          await this.events.record(tx, callId, 'CALL_COMPLETED', winner, { by });
        } else {
          throw new Abort('CALL_ENDED');
        }
      });
    } catch (err) {
      if (err instanceof Abort) return { ok: false, code: err.code };
      throw err;
    }

    await this.releaseAgents(callId, providerCallId, cancelled, 'PROSPECT_HANGUP');
    if (released) {
      await this.notifier.agentChanged(released);
      // si colgó el prospecto, el proveedor ya lo sabe (fue quien avisó); solo se corta cuando cuelga el agente
      if (by === 'agent') {
        void this.runProvider(callId, 'hangup', () => this.telephony.hangup(providerCallId));
      }
    }
    const call = await this.notifier.callChanged(callId);
    // el agente que se liberó puede tomar una llamada que esté esperando
    if (released) await this.dispatchQueued();
    return { ok: true, call: call! };
  }

  // ---------------------------------------------------------------- desconexión

  /** Se cayó la última conexión de la consola del agente. */
  async agentDisconnected(agentId: string): Promise<void> {
    // Disponible → desconectado. Si está en llamada se queda ocupado: la llamada sigue siendo suya.
    const u = await this.db.query(
      `UPDATE agents SET status = 'DISCONNECTED'
        WHERE id = $1
          AND (status = 'AVAILABLE'
               OR (status = 'BUSY' AND NOT EXISTS
                    (SELECT 1 FROM calls WHERE winner_agent_id = agents.id AND status = 'ASSIGNED')))`,
      [agentId],
    );

    const ringing = await this.db.query(
      `SELECT a.call_id AS "callId" FROM call_attempts a
         JOIN calls c ON c.id = a.call_id
        WHERE a.agent_id = $1 AND a.status = 'RINGING' AND c.status = 'RINGING'`,
      [agentId],
    );
    for (const { callId } of ringing.rows) {
      const code = await this.closeAttempt(callId, agentId, 'MISSED');
      if (!code) await this.notifier.callChanged(callId);
    }

    if (u.rowCount || ringing.rowCount) await this.notifier.agentChanged(agentId);
  }

  // ---------------------------------------------------------------- utilidades

  /**
   * Toda orden al proveedor pasa por aquí: si falla, se deja constancia en la llamada (PROVIDER_ERROR) y el
   * flujo sigue. La decisión de negocio (quién gana, cómo termina) no depende de que el proveedor responda.
   */
  async runProvider(callId: string, operation: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      this.logger.error(`proveedor: ${operation} falló en la llamada ${callId}: ${message}`);
      try {
        await this.events.record(this.db, callId, 'PROVIDER_ERROR', null, { operation, message });
      } catch {
        // si ni siquiera se puede registrar, ya quedó en el log
      }
    }
  }

  private async releaseAgents(
    callId: string,
    providerCallId: string,
    agentIds: string[],
    reason: string,
  ) {
    for (const agentId of agentIds) {
      this.realtime.toAgent(agentId, 'call:cancelled', { callId, reason });
      void this.runProvider(callId, 'cancelRing', () =>
        this.telephony.cancelRing({ callId, providerCallId, agentId }),
      );
    }
    for (const agentId of agentIds) await this.notifier.agentChanged(agentId);
  }

  private async agentExists(agentId: string) {
    const { rowCount } = await this.db.query('SELECT 1 FROM agents WHERE id = $1', [agentId]);
    return !!rowCount;
  }

  /** Traduce el estado real de la llamada a la razón por la que el agente no la consiguió. */
  private async explain(
    callId: string,
    agentId: string,
    hint?: FailureCode,
    replayOk = false,
  ): Promise<Outcome> {
    const { rows } = await this.db.query(
      `SELECT status, winner_agent_id AS "winner" FROM calls WHERE id = $1`,
      [callId],
    );
    if (!rows.length) return { ok: false, code: 'CALL_NOT_FOUND' };
    const { status, winner } = rows[0];

    if (replayOk && winner === agentId) {
      // reintento del propio ganador: se responde igual que la primera vez
      const call = await this.notifier.getCall(callId);
      return { ok: true, call: call! };
    }
    if (status === 'ASSIGNED' || status === 'WITH_AI' || status === 'COMPLETED') return { ok: false, code: 'ALREADY_TAKEN' };
    if (status === 'NO_ANSWER' || status === 'NO_AGENTS' || status === 'ABANDONED') {
      return { ok: false, code: 'CALL_ENDED' };
    }
    const agent = agentId
      ? await this.db.query('SELECT status FROM agents WHERE id = $1', [agentId])
      : { rows: [{ status: 'AVAILABLE' }] }; // sin agente (por ejemplo, el agente IA) no aplica
    if (agent.rows[0]?.status !== 'AVAILABLE' && hint !== 'NOT_RINGING') {
      return { ok: false, code: 'AGENT_NOT_AVAILABLE' };
    }
    return { ok: false, code: hint ?? 'NOT_RINGING' };
  }
}
