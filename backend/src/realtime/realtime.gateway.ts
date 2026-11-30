import { Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AgentsService } from '../agents/agents.service';
import { AuthService } from '../auth/auth.service';
import { DistributionService, Outcome } from '../calls/distribution.service';
import { config } from '../config';
import { Db } from '../db/db.service';
import { MONITOR_ROOM, RealtimeService, agentRoom, callerRoom } from './realtime.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (o: Outcome) => (o.ok ? { ok: true, call: o.call } : { ok: false, code: o.code });

/**
 * Se conecta con auth { token }:
 *  - token de agente: entra a la sala de ese agente (la identidad sale del token, no del cliente)
 *  - token de administrador: entra a la sala del panel de monitoreo
 */
@WebSocketGateway({ cors: { origin: true } })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger(RealtimeGateway.name);
  /** Agentes que perdieron la conexión y están en periodo de gracia, esperando que vuelvan. */
  private readonly pending = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly realtime: RealtimeService,
    private readonly agents: AgentsService,
    private readonly distribution: DistributionService,
    private readonly auth: AuthService,
    private readonly db: Db,
  ) {}

  afterInit(server: Server) {
    this.realtime.server = server;
    // Al reiniciar el backend se pierden los avisos de desconexión (y los temporizadores de gracia). Pasado un
    // tiempo para que las consolas se reconecten, quien no volvió se marca desconectado.
    if (config.startupReconcileMs > 0) {
      this.reconcileTimer = setTimeout(() => void this.reconcile(), config.startupReconcileMs);
      this.reconcileTimer.unref();
    }
  }

  private reconcileTimer?: NodeJS.Timeout;

  /** Marca como desconectado a todo agente que figura conectado pero no tiene ninguna consola abierta. */
  async reconcile(): Promise<void> {
    try {
      for (const id of await this.agents.liveAgentIds()) {
        if (!(await this.realtime.isAgentConnected(id))) await this.distribution.agentDisconnected(id);
      }
    } catch (err) {
      this.logger.warn(`no se pudo conciliar el estado de los agentes: ${(err as Error).message}`);
    }
  }

  async handleConnection(socket: Socket) {
    const token = socket.handshake.auth?.token;
    const user = typeof token === 'string' ? this.auth.verify(token) : null;
    if (!user) return this.refuse(socket);

    if (user.role === 'admin') {
      await socket.join(MONITOR_ROOM);
      return;
    }
    if (user.role === 'caller') {
      const callerId = user.callerId;
      const { rows } = callerId && UUID.test(callerId) ? await this.db.query('SELECT active FROM callers WHERE id = $1', [callerId]) : { rows: [] };
      if (!rows[0]?.active) return this.refuse(socket);
      socket.data.callerId = callerId;
      await socket.join(callerRoom(callerId!));
      return;
    }
    const agentId = user.agentId;
    if (!agentId || !UUID.test(agentId) || !(await this.agents.canConnect(agentId))) {
      return this.refuse(socket);
    }
    socket.data.agentId = agentId;
    this.cancelPending(agentId); // volvió a tiempo (por ejemplo, recargó la página)
    await socket.join(agentRoom(agentId));
    await this.agents.markConnected(agentId);
  }

  private refuse(socket: Socket) {
    socket.emit('error:auth', { message: 'Sesión no válida' });
    socket.disconnect(true);
  }

  async handleDisconnect(socket: Socket) {
    const agentId: string | undefined = socket.data.agentId;
    if (!agentId) return;
    try {
      // Si el agente tiene otra pestaña abierta no se considera desconectado.
      if (await this.realtime.isAgentConnected(agentId)) return;
    } catch (err) {
      this.logger.warn(`no se pudo revisar la conexión de ${agentId}: ${(err as Error).message}`);
      return;
    }

    // Periodo de gracia: recargar la página o un corte breve de red no debe tumbar sus llamadas.
    // Mientras tanto sus llamadas siguen sonando y, si vuelve, las recupera al reconectar.
    this.cancelPending(agentId);
    if (config.disconnectGraceMs <= 0) return this.confirmDisconnect(agentId);
    const timer = setTimeout(() => void this.confirmDisconnect(agentId), config.disconnectGraceMs);
    timer.unref();
    this.pending.set(agentId, timer);
  }

  /** Terminó la gracia: si el agente sigue sin conexión, se da por desconectado. */
  private async confirmDisconnect(agentId: string) {
    this.pending.delete(agentId);
    try {
      if (await this.realtime.isAgentConnected(agentId)) return;
      await this.distribution.agentDisconnected(agentId);
    } catch (err) {
      this.logger.warn(`no se pudo procesar la desconexión de ${agentId}: ${(err as Error).message}`);
    }
  }

  private cancelPending(agentId: string) {
    const timer = this.pending.get(agentId);
    if (timer) clearTimeout(timer);
    this.pending.delete(agentId);
  }

  onModuleDestroy() {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    this.pending.forEach((timer) => clearTimeout(timer));
    this.pending.clear();
  }

  @SubscribeMessage('call:accept')
  async accept(@ConnectedSocket() socket: Socket, @MessageBody() body: { callId?: string }) {
    return this.run(socket, body, (callId, agentId) => this.distribution.accept(callId, agentId));
  }

  @SubscribeMessage('call:reject')
  async reject(@ConnectedSocket() socket: Socket, @MessageBody() body: { callId?: string }) {
    return this.run(socket, body, (callId, agentId) => this.distribution.reject(callId, agentId));
  }

  @SubscribeMessage('call:hangup')
  async hangup(@ConnectedSocket() socket: Socket, @MessageBody() body: { callId?: string }) {
    return this.run(socket, body, (callId) => this.distribution.hangup(callId, 'agent'));
  }

  /**
   * El navegador del agente confirma que le llegó el timbre. Con esa marca (T2') se mide la latencia que percibe
   * el agente, no solo la del servidor al emitir. Solo cuenta la primera confirmación de cada intento.
   */
  @SubscribeMessage('call:received')
  async received(@ConnectedSocket() socket: Socket, @MessageBody() body: { callId?: string }) {
    const agentId: string | undefined = socket.data.agentId;
    if (!agentId) return { ok: false, code: 'NOT_AN_AGENT' };
    if (typeof body?.callId !== 'string' || !UUID.test(body.callId)) return { ok: false, code: 'INVALID_CALL_ID' };
    const { rows } = await this.db.query(
      `UPDATE call_attempts a SET acked_at = clock_timestamp()
         FROM calls c
        WHERE a.call_id = $1 AND a.agent_id = $2 AND a.acked_at IS NULL AND c.id = a.call_id AND c.ringing_at IS NOT NULL
    RETURNING (extract(epoch FROM a.acked_at - c.ringing_at) * 1000)::float8 AS ms`,
      [body.callId, agentId],
    );
    if (!rows[0]) return { ok: false, code: 'NOTHING_TO_ACK' };
    await this.db.query(`INSERT INTO call_events (call_id, agent_id, type, detail) VALUES ($1, $2, 'AGENT_ACKED', $3)`, [
      body.callId,
      agentId,
      JSON.stringify({ sinceRingMs: Math.round(rows[0].ms) }),
    ]);
    return { ok: true };
  }

  /**
   * Audio en vivo entre la persona que llama y el agente (WebRTC): el servidor solo reenvía los mensajes de
   * señalización (oferta, respuesta, candidatos ICE); el audio va directo de un navegador al otro. Solo se reenvía
   * entre las dos partes de una llamada ASIGNADA, y el destino sale de la base, no del mensaje.
   */
  @SubscribeMessage('rtc:signal')
  async rtcSignal(@ConnectedSocket() socket: Socket, @MessageBody() body: { callId?: string; data?: unknown }) {
    if (typeof body?.callId !== 'string' || !UUID.test(body.callId)) return { ok: false, code: 'INVALID_CALL_ID' };
    if (!body.data || typeof body.data !== 'object' || JSON.stringify(body.data).length > 20_000) {
      return { ok: false, code: 'INVALID_SIGNAL' };
    }
    const { rows } = await this.db.query(
      `SELECT status, winner_agent_id AS agent, caller_id AS caller FROM calls WHERE id = $1`,
      [body.callId],
    );
    const call = rows[0];
    if (!call || call.status !== 'ASSIGNED' || !call.agent || !call.caller) return { ok: false, code: 'NOT_IN_CALL' };

    const payload = { callId: body.callId, data: body.data };
    if (socket.data.agentId && socket.data.agentId === call.agent) {
      this.realtime.toCaller(call.caller, 'rtc:signal', payload);
      return { ok: true };
    }
    if (socket.data.callerId && socket.data.callerId === call.caller) {
      this.realtime.toAgent(call.agent, 'rtc:signal', payload);
      return { ok: true };
    }
    return { ok: false, code: 'NOT_IN_CALL' };
  }

  private async run(
    socket: Socket,
    body: { callId?: string },
    action: (callId: string, agentId: string) => Promise<Outcome>,
  ) {
    const agentId: string | undefined = socket.data.agentId;
    if (!agentId) return { ok: false, code: 'NOT_AN_AGENT' };
    if (typeof body?.callId !== 'string' || !UUID.test(body.callId)) {
      return { ok: false, code: 'INVALID_CALL_ID' };
    }
    return reply(await action(body.callId, agentId));
  }
}
