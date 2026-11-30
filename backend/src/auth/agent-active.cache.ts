import { Injectable } from '@nestjs/common';
import { Db } from '../db/db.service';

const TTL_MS = 3000;

/**
 * ¿Sigue activo este agente? Un token de sesión dura horas, pero si el administrador desactiva o elimina al agente
 * su sesión debe dejar de servir enseguida. Se consulta con un caché cortito para no golpear la base en cada petición.
 */
@Injectable()
export class AgentActiveCache {
  private readonly cache = new Map<string, { at: number; active: boolean }>();

  constructor(private readonly db: Db) {}

  async isActive(agentId: string): Promise<boolean> {
    const hit = this.cache.get(agentId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.active;
    const { rows } = await this.db.query('SELECT active FROM agents WHERE id = $1', [agentId]);
    const active = rows[0]?.active === true;
    this.cache.set(agentId, { at: Date.now(), active });
    return active;
  }

  forget(agentId: string) {
    this.cache.delete(agentId);
  }

  private readonly callers = new Map<string, { at: number; active: boolean }>();

  /** Lo mismo para los llamantes: desactivarlos o eliminarlos corta su sesión. */
  async isCallerActive(callerId: string): Promise<boolean> {
    const hit = this.callers.get(callerId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.active;
    const { rows } = await this.db.query('SELECT active FROM callers WHERE id = $1', [callerId]);
    const active = rows[0]?.active === true;
    this.callers.set(callerId, { at: Date.now(), active });
    return active;
  }

  forgetCaller(callerId: string) {
    this.callers.delete(callerId);
  }
}
