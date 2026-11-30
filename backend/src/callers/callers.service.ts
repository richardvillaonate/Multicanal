import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AgentActiveCache } from '../auth/agent-active.cache';
import { AuthService } from '../auth/auth.service';
import { DistributionService } from '../calls/distribution.service';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CreateCallerDto, UpdateCallerDto } from './callers.dto';

export interface CallerView {
  id: string;
  name: string;
  username: string;
  phone: string | null;
  active: boolean;
  createdAt: string;
  calls: number;
  currentCallId: string | null;
}

const OPEN = `('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI')`;

const VIEW = `
  SELECT k.id, k.name, k.username, k.phone, k.active, k.created_at AS "createdAt",
         (SELECT count(*)::int FROM calls c WHERE c.caller_id = k.id) AS calls,
         (SELECT c.id FROM calls c WHERE c.caller_id = k.id AND c.status IN ${OPEN} LIMIT 1) AS "currentCallId"
    FROM callers k`;

/** Administración de los llamantes: quienes marcan llamadas desde el navegador, con micrófono. */
@Injectable()
export class CallersService {
  constructor(
    private readonly db: Db,
    private readonly auth: AuthService,
    private readonly cache: AgentActiveCache,
    private readonly realtime: RealtimeService,
    private readonly distribution: DistributionService,
  ) {}

  async list(): Promise<CallerView[]> {
    const { rows } = await this.db.query(`${VIEW} ORDER BY k.created_at, k.name`);
    return rows;
  }

  async get(id: string): Promise<CallerView> {
    const { rows } = await this.db.query(`${VIEW} WHERE k.id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Llamante no encontrado');
    return rows[0];
  }

  async create(dto: CreateCallerDto): Promise<CallerView> {
    const hash = await this.auth.hashPassword(dto.password);
    try {
      const { rows } = await this.db.query(
        `INSERT INTO callers (name, username, password_hash, phone) VALUES ($1, $2, $3, $4) RETURNING id`,
        [dto.name.trim(), dto.username, hash, dto.phone ?? null],
      );
      return this.get(rows[0].id);
    } catch (err) {
      this.rethrowUsernameTaken(err);
      throw err;
    }
  }

  async update(id: string, dto: UpdateCallerDto): Promise<CallerView> {
    await this.get(id);
    const sets: string[] = [];
    const params: unknown[] = [id];
    const set = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (dto.name !== undefined) set('name', dto.name.trim());
    if (dto.username !== undefined) set('username', dto.username);
    if (dto.phone !== undefined) set('phone', dto.phone);
    if (dto.active !== undefined) set('active', dto.active);
    if (dto.password !== undefined) set('password_hash', await this.auth.hashPassword(dto.password));
    if (sets.length) {
      try {
        await this.db.query(`UPDATE callers SET ${sets.join(', ')} WHERE id = $1`, params);
      } catch (err) {
        this.rethrowUsernameTaken(err);
        throw err;
      }
    }
    this.cache.forgetCaller(id);
    if (dto.active === false || dto.password !== undefined) await this.cutSession(id, dto.active === false);
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.cutSession(id, true);
    await this.db.query('DELETE FROM callers WHERE id = $1', [id]); // sus llamadas se conservan (caller_id queda vacío)
    this.cache.forgetCaller(id);
  }

  /** Saca al llamante de la aplicación y, si desactivarlo implica cortar su llamada, la cuelga. */
  private async cutSession(id: string, hangUp: boolean) {
    if (hangUp) {
      const { rows } = await this.db.query(`SELECT id FROM calls WHERE caller_id = $1 AND status IN ${OPEN}`, [id]);
      for (const r of rows) await this.distribution.hangup(r.id, 'prospect');
    }
    this.realtime.disconnectCaller(id);
  }

  private rethrowUsernameTaken(err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      throw new ConflictException({ outcome: 'USERNAME_TAKEN', message: 'Ese usuario ya existe' });
    }
  }
}
