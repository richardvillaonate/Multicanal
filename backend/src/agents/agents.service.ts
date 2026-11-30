import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AgentActiveCache } from '../auth/agent-active.cache';
import { AuthService } from '../auth/auth.service';
import { DistributionService } from '../calls/distribution.service';
import { Notifier } from '../core/notifier.service';
import { AGENT_VIEW_SQL, AgentView } from '../core/views';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CreateAgentDto, UpdateAgentDto } from './agents.dto';

const conflict = (outcome: string, message: string) => new ConflictException({ outcome, message });

@Injectable()
export class AgentsService {
  constructor(
    private readonly db: Db,
    private readonly notifier: Notifier,
    private readonly auth: AuthService,
    private readonly distribution: DistributionService,
    private readonly realtime: RealtimeService,
    private readonly activeCache: AgentActiveCache,
  ) {}

  async list(): Promise<AgentView[]> {
    const { rows } = await this.db.query(`${AGENT_VIEW_SQL} ORDER BY a.created_at, a.name`);
    return rows;
  }

  async get(id: string): Promise<AgentView> {
    const agent = await this.notifier.getAgent(id);
    if (!agent) throw new NotFoundException('Agente no encontrado');
    return agent;
  }

  async create(dto: CreateAgentDto): Promise<AgentView> {
    await this.assertCatalog(dto.campaigns, dto.products);
    const passwordHash = await this.auth.hashPassword(dto.password);
    let rows;
    try {
      ({ rows } = await this.db.query(
        `INSERT INTO agents (name, username, password_hash, phone, status, campaigns, products)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          dto.name.trim(),
          dto.username,
          passwordHash,
          dto.phone ?? null,
          dto.status ?? 'DISCONNECTED',
          dto.campaigns ?? [],
          dto.products ?? [],
        ],
      ));
    } catch (err) {
      this.rethrowUsernameTaken(err);
      throw err;
    }
    const agent = (await this.notifier.agentChanged(rows[0].id))!;
    if (agent.status === 'AVAILABLE') await this.distribution.dispatchQueued();
    return agent;
  }

  async update(id: string, dto: UpdateAgentDto): Promise<AgentView> {
    const current = await this.get(id);
    await this.assertCatalog(dto.campaigns, dto.products);

    const deactivating = dto.active === false && current.active;
    if (deactivating && current.currentCallId) {
      throw conflict('AGENT_ON_CALL', 'El agente está en una llamada; podrás desactivarlo cuando termine');
    }
    if (dto.status) {
      // Mientras tiene una llamada asignada, su estado lo gobierna la llamada.
      if (current.currentCallId) {
        throw conflict('AGENT_ON_CALL', 'El agente está en una llamada; su estado cambia cuando ella termine');
      }
      if (!current.active && dto.active !== true && dto.status !== 'DISCONNECTED') {
        throw conflict('AGENT_INACTIVE', 'El agente está desactivado: actívalo primero');
      }
    }

    const passwordHash = dto.password ? await this.auth.hashPassword(dto.password) : null;
    try {
      await this.db.query(
        `UPDATE agents SET
           name          = COALESCE($2, name),
           username      = COALESCE($3, username),
           password_hash = COALESCE($4, password_hash),
           phone         = COALESCE($5, phone),
           campaigns     = COALESCE($6, campaigns),
           products      = COALESCE($7, products),
           active        = COALESCE($8, active),
           status        = CASE WHEN COALESCE($8, active) = false THEN 'DISCONNECTED' ELSE COALESCE($9, status) END
         WHERE id = $1`,
        [
          id,
          dto.name?.trim() ?? null,
          dto.username ?? null,
          passwordHash,
          dto.phone ?? null,
          dto.campaigns ?? null,
          dto.products ?? null,
          dto.active ?? null,
          dto.status ?? null,
        ],
      );
    } catch (err) {
      this.rethrowUsernameTaken(err);
      throw err;
    }
    this.activeCache.forget(id);

    if (deactivating) {
      // deja de sonarle lo que estuviera sonando y se cierran sus consolas abiertas
      await this.distribution.agentDisconnected(id);
      this.realtime.disconnectAgent(id);
    }

    const agent = (await this.notifier.agentChanged(id))!;
    // si quedó disponible (o cambió lo que atiende) puede tomar llamadas que esperan en cola
    if (agent.active && agent.status === 'AVAILABLE') await this.distribution.dispatchQueued();
    return agent;
  }

  /**
   * Elimina a un agente que nunca recibió una llamada. Si ya tiene historial se debe desactivar: así no se pierde el
   * registro de a quién se le ofreció y quién contestó cada llamada.
   */
  async remove(id: string): Promise<void> {
    const agent = await this.get(id);
    if (agent.currentCallId) throw conflict('AGENT_ON_CALL', 'El agente está en una llamada; podrás eliminarlo cuando termine');
    const history = await this.db.query(
      `SELECT (SELECT count(*)::int FROM call_attempts WHERE agent_id = $1) AS attempts,
              (SELECT count(*)::int FROM calls WHERE winner_agent_id = $1) AS won`,
      [id],
    );
    const { attempts, won } = history.rows[0];
    if (attempts > 0 || won > 0) {
      throw conflict(
        'HAS_HISTORY',
        `«${agent.name}» ya recibió ${attempts} llamadas y no se puede eliminar. Desactívalo: deja de recibir llamadas y se conserva el historial.`,
      );
    }
    await this.db.query('DELETE FROM agents WHERE id = $1', [id]);
    this.activeCache.forget(id);
    this.realtime.disconnectAgent(id);
    this.notifier.agentRemoved(id);
  }

  /** Aplica una acción a varios agentes; los que no se pueden se devuelven con el motivo. */
  async bulk(ids: string[], action: 'delete' | 'enable' | 'disable') {
    const names = new Map(
      (await this.db.query('SELECT id, name FROM agents WHERE id = ANY($1)', [ids])).rows.map((r) => [r.id, r.name as string]),
    );
    let done = 0;
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        if (action === 'delete') await this.remove(id);
        else await this.update(id, { active: action === 'enable' });
        done++;
      } catch (err) {
        const body = err instanceof HttpException ? (err.getResponse() as { outcome?: string; message?: string }) : {};
        skipped.push({ id, name: names.get(id) ?? id, reason: body.message ?? (err as Error).message });
      }
    }
    return { done, skipped };
  }

  /** Llamadas que están sonando ahora mismo para este agente. */
  async ringing(agentId: string) {
    await this.get(agentId);
    const { rows } = await this.db.query(
      `SELECT c.id AS "callId", c.from_number AS "from", c.campaign_id AS "campaignId",
              c.product, c.ringing_at AS "ringingAt", c.ring_deadline AS "ringDeadline",
              round(extract(epoch FROM c.ringing_at - c.received_at) * 1000)::int AS "waitedMs"
         FROM call_attempts a
         JOIN calls c ON c.id = a.call_id
        WHERE a.agent_id = $1 AND a.status = 'RINGING' AND c.status = 'RINGING'
        ORDER BY c.ringing_at`,
      [agentId],
    );
    return rows;
  }

  /** El agente abrió su consola: pasa de desconectado a disponible (si su usuario está activo). */
  async markConnected(agentId: string) {
    const { rowCount } = await this.db.query(
      `UPDATE agents SET status = 'AVAILABLE' WHERE id = $1 AND status = 'DISCONNECTED' AND active`,
      [agentId],
    );
    if (rowCount) {
      await this.notifier.agentChanged(agentId);
      await this.distribution.dispatchQueued();
    }
  }

  async exists(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query('SELECT 1 FROM agents WHERE id = $1', [id]);
    return !!rowCount;
  }

  /** ¿Puede abrir su consola? Debe existir y estar activo. */
  async canConnect(id: string): Promise<boolean> {
    const { rows } = await this.db.query('SELECT active FROM agents WHERE id = $1', [id]);
    return rows[0]?.active === true;
  }

  /** Agentes que figuran como disponibles u ocupados (los que deberían tener su consola conectada). */
  async liveAgentIds(): Promise<string[]> {
    const { rows } = await this.db.query(`SELECT id FROM agents WHERE status IN ('AVAILABLE', 'BUSY')`);
    return rows.map((r) => r.id);
  }

  // ---------------------------------------------------------------- utilidades

  private rethrowUsernameTaken(err: unknown) {
    if ((err as { code?: string }).code === '23505') throw conflict('USERNAME_TAKEN', 'Ese usuario ya existe');
  }

  /** Las campañas y productos asignados deben existir en el catálogo. */
  private async assertCatalog(campaigns?: string[], products?: string[]) {
    await this.assertExist('campaigns', 'Campañas', campaigns);
    await this.assertExist('products', 'Productos', products);
  }

  private async assertExist(table: 'campaigns' | 'products', label: string, ids?: string[]) {
    if (!ids?.length) return;
    const { rows } = await this.db.query(`SELECT id FROM ${table} WHERE id = ANY($1)`, [ids]);
    const known = new Set(rows.map((r) => r.id));
    const unknown = ids.filter((c) => !known.has(c));
    if (unknown.length) throw new BadRequestException(`${label} inexistentes: ${unknown.join(', ')}`);
  }
}
