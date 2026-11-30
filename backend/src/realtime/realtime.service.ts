import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';

export const MONITOR_ROOM = 'monitor';
export const agentRoom = (agentId: string) => `agent:${agentId}`;
export const callerRoom = (callerId: string) => `caller:${callerId}`;

/** Emite por Socket.IO. Con el adaptador de Redis llega a clientes de cualquier instancia. */
@Injectable()
export class RealtimeService {
  server!: Server;

  toMonitor(event: string, payload: unknown) {
    this.server?.to(MONITOR_ROOM).emit(event, payload);
  }

  toAgent(agentId: string, event: string, payload: unknown) {
    this.server?.to(agentRoom(agentId)).emit(event, payload);
  }

  /** Cierra todas las conexiones de la consola de ese agente (en cualquier instancia). */
  disconnectAgent(agentId: string) {
    this.server?.in(agentRoom(agentId)).disconnectSockets(true);
  }

  async isAgentConnected(agentId: string): Promise<boolean> {
    if (!this.server) return false;
    const sockets = await this.server.in(agentRoom(agentId)).fetchSockets();
    return sockets.length > 0;
  }

  toCaller(callerId: string, event: string, payload: unknown) {
    this.server?.to(callerRoom(callerId)).emit(event, payload);
  }

  /** Cierra las conexiones de ese llamante (por ejemplo, si el administrador lo desactiva). */
  disconnectCaller(callerId: string) {
    this.server?.in(callerRoom(callerId)).disconnectSockets(true);
  }
}
