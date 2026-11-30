import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { Socket } from 'socket.io-client';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IconComponent } from '../../core/icon.component';
import { RingtoneService } from '../../core/ringtone.service';
import { AGENT_STATUSES, AGENT_STATUS_LABEL, CALLBACK_OUTCOMES, CALLBACK_OUTCOME_LABEL, CALLBACK_REASON_LABEL } from '../../core/labels';
import { AckResponse, Agent, AgentStatus, AiMessage, Call, Callback, CallbackOutcome, RingingCall } from '../../core/models';
import { RtcSession } from '../../core/rtc-session';
import { SocketService } from '../../core/socket.service';

interface Notice {
  id: number;
  text: string;
  kind: 'info' | 'warn';
}

const ACK_TEXT: Record<string, string> = {
  ALREADY_TAKEN: 'Otro agente llegó primero: la llamada ya fue tomada.',
  CALL_ENDED: 'La llamada ya terminó.',
  AGENT_NOT_AVAILABLE: 'No estás disponible, por eso no pudiste tomar la llamada.',
  NOT_RINGING: 'Esa llamada ya no está sonando para ti.',
};

@Component({
  selector: 'app-agent-console',
  imports: [IconComponent],
  templateUrl: './agent-console.component.html',
  styleUrl: './agent-console.component.css',
})
export class AgentConsoleComponent implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly api = inject(ApiService);
  private readonly sockets = inject(SocketService);
  readonly ringtone = inject(RingtoneService);
  private socket?: Socket;
  private ticker?: ReturnType<typeof setInterval>;
  private noticeSeq = 0;

  readonly statuses = AGENT_STATUSES;
  readonly label = AGENT_STATUS_LABEL;
  readonly outcomes = CALLBACK_OUTCOMES;
  readonly outcomeLabel = CALLBACK_OUTCOME_LABEL;
  readonly reasonLabel = CALLBACK_REASON_LABEL;

  /** Devoluciones que puede tomar y las que ya tiene. */
  readonly callbacks = signal<Callback[]>([]);
  readonly myCallbacks = computed(() => this.callbacks().filter((c) => c.status === 'CLAIMED' && c.agentId === this.agent()?.id));
  readonly openCallbacks = computed(() => this.callbacks().filter((c) => c.status === 'PENDING'));

  readonly agent = signal<Agent | null>(null);
  readonly connected = signal(false);
  /** Corte simulado: la consola se desconecta y se queda así hasta que el agente pulsa «Reconectar». */
  readonly cut = signal(false);
  readonly notFound = signal(false);
  readonly ringing = signal<RingingCall[]>([]);
  readonly active = signal<Call | null>(null);
  readonly notices = signal<Notice[]>([]);
  /** Lo que la persona habló con la agente IA antes de que la pasaran con un agente, por llamada. */
  readonly transcripts = signal<Record<string, AiMessage[]>>({});
  readonly now = signal(Date.now());

  readonly ringingSorted = computed(() => this.ringing());

  // audio en vivo con la persona que llama (si la llamada viene de un llamante del navegador)
  private readonly remote = viewChild.required<ElementRef<HTMLAudioElement>>('remote');
  readonly rtc = signal<RtcSession | null>(null);
  private rtcCallId = '';

  constructor() {
    effect(() => {
      const c = this.active();
      const live = !!c && c.status === 'ASSIGNED' && !!c.callerId;
      if (live && (!this.rtc() || this.rtcCallId !== c!.id)) this.startRtc(c!.id);
      else if (!live && this.rtc()) this.stopRtc();
    });

    // suena mientras haya al menos una llamada sonando para este agente
    effect(() => {
      if (this.ringing().length > 0) this.ringtone.start();
      else this.ringtone.stop();
    });
  }

  ngOnInit() {
    const id = this.auth.agent()!.agentId!;
    this.api.agent(id).subscribe({
      next: (a) => this.agent.set(a),
      error: () => this.notFound.set(true),
    });
    this.ticker = setInterval(() => this.now.set(Date.now()), 250);

    this.socket = this.sockets.connect('agent');
    this.socket.on('connect', () => {
      this.connected.set(true);
      this.cut.set(false);
      this.sync(id);
    });
    this.socket.on('disconnect', (reason: string) => {
      this.connected.set(false);
      // Si fue el servidor quien cerró la conexión (por ejemplo, desactivaron al agente) el navegador no reintenta solo:
      // se consulta la sesión y, si ya no sirve, el interceptor lleva a la pantalla de ingreso con el motivo.
      if (reason === 'io server disconnect') this.api.agent(id).subscribe({ next: () => this.socket?.connect(), error: () => undefined });
    });

    this.socket.on('callback:updated', (cb: Callback) => this.upsertCallback(cb));

    this.socket.on('call:ringing', (c: RingingCall) => {
      this.ringing.update((list) => (list.some((x) => x.callId === c.callId) ? list : [...list, c]));
      // confirma al servidor que le llegó el timbre: así se mide la latencia que percibe el agente
      this.socket?.emit('call:received', { callId: c.callId });
      if (c.fromAi) this.loadTranscript(c.callId); // para saber de qué hablaban antes de contestar
    });
    this.socket.on('call:taken', (p: { callId: string; winnerName: string | null }) => {
      this.drop(p.callId);
      this.notify(`La llamada fue tomada por ${p.winnerName ?? 'otro agente'}.`, 'warn');
    });
    this.socket.on('call:cancelled', (p: { callId: string; reason: string }) => {
      this.drop(p.callId);
      this.notify(
        p.reason === 'PROSPECT_HANGUP'
          ? 'El prospecto colgó antes de que contestaras.'
          : p.reason === 'AI'
            ? 'La llamada fue atendida por el agente IA.'
            : 'La llamada venció sin respuesta.',
        'info',
      );
    });
    this.socket.on('agent:updated', (a: Agent) => {
      this.agent.set(a);
      if (!a.currentCallId) this.active.set(null);
    });
    this.socket.on('call:assigned', (p: { callId: string }) => {
      this.drop(p.callId);
      this.loadActive(p.callId);
    });
  }

  logout() {
    this.auth.logout('agent');
  }

  private startRtc(callId: string) {
    if (!this.socket) return;
    this.stopRtc();
    const session = new RtcSession(this.socket, callId, true, this.remote().nativeElement);
    this.rtcCallId = callId;
    this.rtc.set(session);
    void session.start();
  }

  private stopRtc() {
    this.rtc()?.close();
    this.rtc.set(null);
    this.rtcCallId = '';
  }

  toggleMute() {
    const r = this.rtc();
    if (r) r.setMuted(!r.muted());
  }

  rtcText(r: RtcSession): string {
    switch (r.state()) {
      case 'waiting': return 'Esperando a que la persona conecte el audio…';
      case 'connecting': return 'Conectando el audio…';
      case 'connected': return 'Audio conectado: puedes hablar';
      case 'failed': return 'No se pudo conectar el audio';
      default: return '';
    }
  }

  /** Una devolución cambió: queda en la lista solo si el agente puede tomarla o ya es suya. */
  private upsertCallback(cb: Callback) {
    const id = this.agent()?.id;
    const relevant = cb.status === 'PENDING' || (cb.status === 'CLAIMED' && cb.agentId === id);
    this.callbacks.update((list) => {
      const rest = list.filter((c) => c.id !== cb.id);
      return relevant ? [...rest, cb].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : rest;
    });
  }

  claimCallback(cb: Callback) {
    this.api.claimCallback(cb.id).subscribe({
      error: (err) => this.notify(err.error?.outcome === 'ALREADY_TAKEN' ? 'Otro agente tomó esa devolución primero.' : (err.error?.message ?? 'No se pudo tomar la devolución'), 'warn'),
    });
  }

  releaseCallback(cb: Callback) {
    this.api.releaseCallback(cb.id).subscribe({ error: (err) => this.notify(err.error?.message ?? 'No se pudo soltar la devolución', 'warn') });
  }

  completeCallback(cb: Callback, event: Event) {
    const select = event.target as HTMLSelectElement;
    const outcome = select.value as CallbackOutcome;
    if (!outcome) return;
    this.api.completeCallback(cb.id, outcome).subscribe({
      error: (err) => {
        select.value = '';
        this.notify(err.error?.message ?? 'No se pudo guardar el resultado', 'warn');
      },
    });
  }

  /** Simula perder la conexión (por ejemplo, justo antes o justo después de aceptar) y volver. */
  toggleCut() {
    if (this.cut()) {
      this.socket?.connect();
      return;
    }
    this.cut.set(true);
    this.socket?.disconnect();
  }

  ngOnDestroy() {
    this.stopRtc();
    this.ringtone.stop();
    this.socket?.disconnect();
    if (this.ticker) clearInterval(this.ticker);
  }

  /** Al abrir o reconectar: lo que estaba sonando y la llamada en curso, si la hay. */
  private sync(id: string) {
    this.api.callbacks().subscribe({ next: (list) => this.callbacks.set(list), error: () => undefined });
    this.api.ringing(id).subscribe((list) => this.ringing.set(list));
    this.api.agent(id).subscribe((a) => {
      this.agent.set(a);
      if (a.currentCallId) this.loadActive(a.currentCallId);
    });
  }

  private loadActive(callId: string) {
    this.api.callDetail(callId).subscribe((d) => {
      this.active.set(d.call);
      if (d.call.handledByAi) this.loadTranscript(callId);
    });
  }

  /** Conversación previa con la agente IA (solo existe si la llamada pasó por ella). */
  loadTranscript(callId: string) {
    if (this.transcripts()[callId]) return;
    this.api.aiMessages(callId).subscribe({
      next: (r) => this.transcripts.update((t) => ({ ...t, [callId]: r.messages })),
      error: () => undefined,
    });
  }

  transcriptOf(callId: string): AiMessage[] {
    return this.transcripts()[callId] ?? [];
  }

  private drop(callId: string) {
    this.ringing.update((list) => list.filter((c) => c.callId !== callId));
  }

  private notify(text: string, kind: Notice['kind']) {
    const id = ++this.noticeSeq;
    this.notices.update((n) => [{ id, text, kind }, ...n].slice(0, 4));
    setTimeout(() => this.notices.update((n) => n.filter((x) => x.id !== id)), 6000);
  }

  accept(call: RingingCall) {
    this.socket?.emit('call:accept', { callId: call.callId }, (res: AckResponse) => {
      this.drop(call.callId);
      if (res.ok && res.call) this.active.set(res.call);
      else this.notify(ACK_TEXT[res.code ?? ''] ?? 'No se pudo tomar la llamada.', 'warn');
    });
  }

  reject(call: RingingCall) {
    this.socket?.emit('call:reject', { callId: call.callId }, (res: AckResponse) => {
      this.drop(call.callId);
      if (!res.ok) this.notify(ACK_TEXT[res.code ?? ''] ?? 'No se pudo rechazar.', 'warn');
    });
  }

  finish() {
    const call = this.active();
    if (!call) return;
    this.socket?.emit('call:hangup', { callId: call.id }, (res: AckResponse) => {
      if (res.ok) this.active.set(null);
      else this.notify(ACK_TEXT[res.code ?? ''] ?? 'No se pudo terminar la llamada.', 'warn');
    });
  }

  setStatus(e: Event) {
    const a = this.agent();
    if (!a) return;
    const status = (e.target as HTMLSelectElement).value as AgentStatus;
    this.api.updateAgent(a.id, { status }).subscribe({
      error: (err) => {
        this.notify(err.error?.message ?? 'No se pudo cambiar el estado.', 'warn');
        this.api.agent(a.id).subscribe((fresh) => this.agent.set(fresh));
      },
    });
  }

  /** Porcentaje de tiempo de timbrado que le queda a la llamada (para la barra). */
  pctLeft(c: RingingCall): number {
    const total = new Date(c.ringDeadline).getTime() - new Date(c.ringingAt).getTime();
    const left = new Date(c.ringDeadline).getTime() - this.now();
    return total > 0 ? Math.max(0, Math.min(100, (left / total) * 100)) : 0;
  }

  /** Duración de la llamada en curso, mm:ss. */
  elapsed(c: Call): string {
    if (!c.assignedAt) return '00:00';
    const sec = Math.max(0, Math.floor((this.now() - new Date(c.assignedAt).getTime()) / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  secondsLeft(c: RingingCall): number {
    return Math.max(0, Math.ceil((new Date(c.ringDeadline).getTime() - this.now()) / 1000));
  }
}
