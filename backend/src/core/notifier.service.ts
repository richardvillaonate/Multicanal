import { Injectable } from '@nestjs/common';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StatsService } from '../stats/stats.service';
import { AGENT_VIEW_SQL, AgentView, CALLBACK_VIEW_SQL, CALL_VIEW_SQL, CallView, CallbackView } from './views';

/** Lee el estado ya confirmado en la base y lo publica al panel y a las consolas. */
@Injectable()
export class Notifier {
  constructor(
    private readonly db: Db,
    private readonly realtime: RealtimeService,
    private readonly stats: StatsService,
  ) {}

  async getCall(id: string): Promise<CallView | null> {
    const { rows } = await this.db.query(`${CALL_VIEW_SQL} WHERE c.id = $1`, [id]);
    return rows[0] ?? null;
  }

  async getAgent(id: string): Promise<AgentView | null> {
    const { rows } = await this.db.query(`${AGENT_VIEW_SQL} WHERE a.id = $1`, [id]);
    return rows[0] ?? null;
  }

  async getCallback(id: string): Promise<CallbackView | null> {
    const { rows } = await this.db.query(`${CALLBACK_VIEW_SQL} WHERE b.id = $1`, [id]);
    return rows[0] ?? null;
  }

  /**
   * Una devolución cambió: la ve el panel y los agentes a los que les sirve (los que atienden esa campaña y producto,
   * más el que la tiene tomada, aunque ya no figure entre ellos).
   */
  async callbackChanged(id: string) {
    const cb = await this.getCallback(id);
    if (!cb) return null;
    this.realtime.toMonitor('callback:updated', cb);
    const { rows } = await this.db.query(
      `SELECT id FROM agents WHERE active AND ($1 = ANY(campaigns) AND $2 = ANY(products) OR id = $3)`,
      [cb.campaignId, cb.product, cb.agentId],
    );
    for (const a of rows) this.realtime.toAgent(a.id, 'callback:updated', cb);
    this.stats.scheduleBroadcast();
    return cb;
  }

  async callChanged(id: string) {
    const call = await this.getCall(id);
    // si la llamada terminó sin atenderse, nació una devolución: se avisa a quien corresponda
    if (call && ['NO_ANSWER', 'NO_AGENTS', 'ABANDONED'].includes(call.status)) {
      const { rows } = await this.db.query('SELECT id FROM callbacks WHERE call_id = $1', [id]);
      if (rows[0]) await this.callbackChanged(rows[0].id);
    }
    if (call) {
      this.realtime.toMonitor('call:updated', call);
      // la persona que llama sigue su propia llamada
      if (call.callerId) this.realtime.toCaller(call.callerId, 'call:updated', call);
    }
    this.stats.scheduleBroadcast();
    return call;
  }

  /** Un agente se eliminó: los paneles lo quitan de sus listas. */
  agentRemoved(id: string) {
    this.realtime.toMonitor('agent:removed', { id });
    this.stats.scheduleBroadcast();
  }

  async agentChanged(id: string) {
    const agent = await this.getAgent(id);
    if (agent) {
      this.realtime.toMonitor('agent:updated', agent);
      this.realtime.toAgent(id, 'agent:updated', agent);
    }
    this.stats.scheduleBroadcast();
    return agent;
  }
}
