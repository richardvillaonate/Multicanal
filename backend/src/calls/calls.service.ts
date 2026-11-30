import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EventsService } from '../core/events.service';
import { Notifier } from '../core/notifier.service';
import { CALL_VIEW_SQL, CallView } from '../core/views';
import { Db } from '../db/db.service';
import { RedisService } from '../redis/redis.service';
import { InboundCallDto } from './calls.dto';
import { CallbacksService } from './callbacks.service';
import { DistributionService } from './distribution.service';

const DEDUPE_TTL_SECONDS = 3600;

@Injectable()
export class CallsService {
  constructor(
    private readonly db: Db,
    private readonly redis: RedisService,
    private readonly events: EventsService,
    private readonly notifier: Notifier,
    private readonly distribution: DistributionService,
    private readonly callbacks: CallbacksService,
  ) {}

  /**
   * Punto de entrada que hace de webhook del proveedor. Es idempotente por providerCallId:
   * Redis responde rápido a los reenvíos y la restricción UNIQUE de Postgres decide de verdad.
   */
  async inbound(dto: InboundCallDto, opts: { callerId?: string; skipDispatch?: boolean } = {}): Promise<{ call: CallView; duplicate: boolean }> {
    const catalog = await this.db.query(
      `SELECT (SELECT active FROM campaigns WHERE id = $1) AS campaign,
              (SELECT active FROM products WHERE id = $2) AS product`,
      [dto.campaignId, dto.product],
    );
    const { campaign, product } = catalog.rows[0];
    if (campaign === null) throw new BadRequestException(`Campaña inexistente: ${dto.campaignId}`);
    if (campaign === false) throw new BadRequestException(`La campaña ${dto.campaignId} está desactivada`);
    if (product === null) throw new BadRequestException(`Producto inexistente: ${dto.product}`);
    if (product === false) throw new BadRequestException(`El producto ${dto.product} está desactivado`);

    if (await this.seenBefore(dto.providerCallId)) {
      const existing = await this.findByProviderId(dto.providerCallId);
      if (existing) return this.duplicate(existing);
    }

    const ins = await this.db.query(
      `INSERT INTO calls (provider_call_id, from_number, campaign_id, product, status, provider_connect_ms, caller_id)
       VALUES ($1, $2, $3, $4, 'RECEIVED', $5, $6)
       ON CONFLICT (provider_call_id) DO NOTHING
       RETURNING id`,
      [dto.providerCallId, dto.from, dto.campaignId, dto.product, dto.providerConnectMs ?? null, opts.callerId ?? null],
    );
    if (!ins.rowCount) {
      const existing = await this.findByProviderId(dto.providerCallId);
      return this.duplicate(existing!);
    }

    const id: string = ins.rows[0].id;
    await this.events.record(this.db, id, 'CALL_RECEIVED', null, {
      providerCallId: dto.providerCallId,
      from: dto.from,
      campaignId: dto.campaignId,
      product: dto.product,
    });
    // «Llamar a Leia»: la llamada no se distribuye entre los agentes, pasa directo a la agente IA
    if (opts.skipDispatch) {
      await this.closeReturnedCallbacks(id, dto);
      return { call: (await this.notifier.getCall(id))!, duplicate: false };
    }
    await this.distribution.dispatch({
      id,
      providerCallId: dto.providerCallId,
      from: dto.from,
      campaignId: dto.campaignId,
      product: dto.product,
    });
    // Va DESPUÉS de hacer sonar a los agentes a propósito: es bookkeeping y no debe retrasar el timbre de esta llamada
    await this.closeReturnedCallbacks(id, dto);
    return { call: (await this.notifier.getCall(id))!, duplicate: false };
  }

  /**
   * Si este prospecto estaba esperando una devolución, ya no hace falta devolverle la llamada: llamó él. Sus devoluciones
   * abiertas de esa campaña se cierran y la llamada nueva deja constancia.
   */
  private async closeReturnedCallbacks(callId: string, dto: InboundCallDto) {
    const returned = await this.callbacks.markReturned(dto.from, dto.campaignId, callId);
    if (returned.length) {
      await this.events.record(this.db, callId, 'CALLBACK_RETURNED', returned.find((r) => r.agentId)?.agentId ?? null, {
        callbacks: returned.map((r) => r.id),
      });
    }
  }

  async list(limit = 200): Promise<CallView[]> {
    const { rows } = await this.db.query(`${CALL_VIEW_SQL} ORDER BY c.received_at DESC LIMIT $1`, [
      Math.min(Math.max(limit, 1), 1000),
    ]);
    return rows;
  }

  async detail(id: string) {
    const call = await this.notifier.getCall(id);
    if (!call) throw new NotFoundException('Llamada no encontrada');
    const attempts = await this.db.query(
      `SELECT a.agent_id AS "agentId", g.name AS "agentName", a.status,
              a.notified_at AS "notifiedAt", a.responded_at AS "respondedAt"
         FROM call_attempts a JOIN agents g ON g.id = a.agent_id
        WHERE a.call_id = $1 ORDER BY a.notified_at NULLS LAST, g.name`,
      [id],
    );
    const events = await this.db.query(
      `SELECT e.type, e.agent_id AS "agentId", g.name AS "agentName", e.detail, e.at
         FROM call_events e LEFT JOIN agents g ON g.id = e.agent_id
        WHERE e.call_id = $1 ORDER BY e.id`,
      [id],
    );
    const ai = await this.db.query(
      `SELECT id, role, text, source, detail, at FROM ai_messages WHERE call_id = $1 ORDER BY id`,
      [id],
    );
    return { call, attempts: attempts.rows, events: events.rows, aiMessages: ai.rows };
  }

  private async seenBefore(providerCallId: string): Promise<boolean> {
    try {
      const first = await this.redis.client.set(
        `inbound:${providerCallId}`,
        '1',
        'EX',
        DEDUPE_TTL_SECONDS,
        'NX',
      );
      return first === null;
    } catch {
      return false; // sin Redis se sigue funcionando: la base decide
    }
  }

  /** Id interno de una llamada a partir del identificador que le dio el proveedor. */
  async idByProviderCallId(providerCallId: string): Promise<string | null> {
    const { rows } = await this.db.query('SELECT id FROM calls WHERE provider_call_id = $1', [
      providerCallId,
    ]);
    return rows[0]?.id ?? null;
  }

  private async findByProviderId(providerCallId: string): Promise<CallView | null> {
    const { rows } = await this.db.query(`${CALL_VIEW_SQL} WHERE c.provider_call_id = $1`, [
      providerCallId,
    ]);
    return rows[0] ?? null;
  }

  private async duplicate(existing: CallView) {
    await this.events.record(this.db, existing.id, 'DUPLICATE_WEBHOOK', null, {
      providerCallId: existing.providerCallId,
    });
    return { call: existing, duplicate: true };
  }
}
