import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config';
import { Notifier } from '../core/notifier.service';
import { CALLBACK_VIEW_SQL, CallbackView } from '../core/views';
import { Db } from '../db/db.service';

const conflict = (outcome: string, message: string) => new ConflictException({ outcome, message });

/**
 * Devoluciones de llamada. Mismo principio que la asignación de llamadas: quién la toma lo decide una actualización
 * condicionada en PostgreSQL (`WHERE status = 'PENDING'`), así que dos agentes que pulsan «Tomar» a la vez no pueden
 * quedarse con la misma tarea.
 */
@Injectable()
export class CallbacksService {
  constructor(
    private readonly db: Db,
    private readonly notifier: Notifier,
  ) {}

  /** Administrador: las abiertas y las últimas cerradas. Agente: las que puede tomar y las que tiene tomadas. */
  async list(agentId?: string): Promise<CallbackView[]> {
    if (agentId) {
      const { rows } = await this.db.query(
        `${CALLBACK_VIEW_SQL}
          WHERE (b.status = 'CLAIMED' AND b.agent_id = $1)
             OR (b.status = 'PENDING' AND EXISTS (
                  SELECT 1 FROM agents a WHERE a.id = $1 AND a.active
                     AND b.campaign_id = ANY(a.campaigns) AND b.product = ANY(a.products)))
          ORDER BY b.created_at LIMIT 200`,
        [agentId],
      );
      return rows;
    }
    const { rows } = await this.db.query(
      `(${CALLBACK_VIEW_SQL} WHERE b.status IN ('PENDING', 'CLAIMED') ORDER BY b.created_at LIMIT 200)
       UNION ALL
       (${CALLBACK_VIEW_SQL} WHERE b.status NOT IN ('PENDING', 'CLAIMED') ORDER BY b.done_at DESC NULLS LAST, b.created_at DESC LIMIT 50)`,
    );
    return rows;
  }

  /** El agente se queda con la tarea. Solo una transacción la gana y solo si el agente atiende esa campaña y producto. */
  async claim(id: string, agentId: string): Promise<CallbackView> {
    const u = await this.db.query(
      `UPDATE callbacks b SET status = 'CLAIMED', agent_id = $2, claimed_at = clock_timestamp()
        WHERE b.id = $1 AND b.status = 'PENDING'
          AND EXISTS (SELECT 1 FROM agents a WHERE a.id = $2 AND a.active
                         AND b.campaign_id = ANY(a.campaigns) AND b.product = ANY(a.products))
    RETURNING b.id`,
      [id, agentId],
    );
    if (!u.rowCount) await this.explainClaim(id, agentId);
    return (await this.notifier.callbackChanged(id))!;
  }

  /** El agente devuelve la tarea a la bolsa para que la tome otro. */
  async release(id: string, agentId: string): Promise<CallbackView> {
    const u = await this.db.query(
      `UPDATE callbacks SET status = 'PENDING', agent_id = NULL, claimed_at = NULL
        WHERE id = $1 AND status = 'CLAIMED' AND agent_id = $2 RETURNING id`,
      [id, agentId],
    );
    if (!u.rowCount) await this.explainOwned(id);
    return (await this.notifier.callbackChanged(id))!;
  }

  /**
   * El agente la resuelve con un resultado de la lista única. Si el prospecto pidió que no lo contacten
   * (DO_NOT_CONTACT), se cancelan todas las demás devoluciones abiertas de ese número: una baja detiene todo.
   */
  async complete(id: string, agentId: string, outcome: string): Promise<CallbackView> {
    const cancelled: string[] = [];
    const done = await this.db.tx(async (tx) => {
      const u = await tx.query(
        `UPDATE callbacks SET status = 'DONE', outcome = $3, done_at = clock_timestamp()
          WHERE id = $1 AND status = 'CLAIMED' AND agent_id = $2 RETURNING from_number`,
        [id, agentId, outcome],
      );
      if (!u.rowCount) return false;
      if (outcome === 'DO_NOT_CONTACT') {
        const r = await tx.query(
          `UPDATE callbacks SET status = 'CANCELLED', done_at = clock_timestamp()
            WHERE from_number = $1 AND id <> $2 AND status IN ('PENDING', 'CLAIMED') RETURNING id`,
          [u.rows[0].from_number, id],
        );
        cancelled.push(...r.rows.map((x) => x.id));
      }
      return true;
    });
    if (!done) await this.explainOwned(id);
    for (const other of cancelled) await this.notifier.callbackChanged(other);
    return (await this.notifier.callbackChanged(id))!;
  }

  /** Las que nadie tomó en CALLBACK_TTL_MS pasan a vencidas: el prospecto ya no está caliente. */
  async expireOld(): Promise<number> {
    if (config.callbackTtlMs <= 0) return 0;
    const { rows } = await this.db.query(
      `UPDATE callbacks SET status = 'EXPIRED', done_at = clock_timestamp()
        WHERE status = 'PENDING' AND created_at < clock_timestamp() - ($1::int * interval '1 millisecond')
    RETURNING id`,
      [config.callbackTtlMs],
    );
    for (const r of rows) await this.notifier.callbackChanged(r.id);
    return rows.length;
  }

  /**
   * El prospecto volvió a llamar: sus devoluciones abiertas de esa campaña se cierran como «devueltas» y apuntan a la
   * llamada nueva, que entra al reparto como cualquier otra. Así nadie le devuelve una llamada que él ya hizo.
   */
  async markReturned(from: string, campaignId: string, newCallId: string): Promise<{ id: string; agentId: string | null }[]> {
    const { rows } = await this.db.query(
      `UPDATE callbacks SET status = 'RETURNED', returned_call_id = $3, done_at = clock_timestamp()
        WHERE from_number = $1 AND campaign_id = $2 AND status IN ('PENDING', 'CLAIMED') AND call_id <> $3
    RETURNING id, agent_id AS "agentId"`,
      [from, campaignId, newCallId],
    );
    for (const r of rows) await this.notifier.callbackChanged(r.id);
    return rows;
  }

  private async explainClaim(id: string, agentId: string): Promise<never> {
    const { rows } = await this.db.query('SELECT status, agent_id AS "agentId" FROM callbacks WHERE id = $1', [id]);
    if (!rows.length) throw new NotFoundException('Devolución no encontrada');
    if (rows[0].status !== 'PENDING') {
      throw conflict(rows[0].agentId === agentId ? 'ALREADY_YOURS' : 'ALREADY_TAKEN', 'Esta devolución ya no está disponible');
    }
    throw new ForbiddenException('No atiendes la campaña o el producto de esta devolución');
  }

  private async explainOwned(id: string): Promise<never> {
    const { rows } = await this.db.query('SELECT status FROM callbacks WHERE id = $1', [id]);
    if (!rows.length) throw new NotFoundException('Devolución no encontrada');
    throw conflict('NOT_YOURS', 'Esta devolución no está tomada por ti');
  }
}
