import { Injectable } from '@nestjs/common';
import { Db } from '../db/db.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StatsService } from '../stats/stats.service';
import { AGENT_VIEW_SQL, AgentView, CALL_VIEW_SQL, CallView } from './views';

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

  async callChanged(id: string) {
    const call = await this.getCall(id);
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
