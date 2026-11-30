import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { Socket } from 'socket.io-client';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IconComponent } from '../../core/icon.component';
import { CALL_STATUS_LABEL } from '../../core/labels';
import { AiMessage, AiPublicStatus, AiSayReply, Call, Catalog } from '../../core/models';
import { MicButtonComponent } from '../../core/mic-button.component';
import { RtcSession } from '../../core/rtc-session';
import { SocketService } from '../../core/socket.service';
import { micErrorText, playBlob } from '../../core/voice';

const OPEN = ['RECEIVED', 'QUEUED', 'RINGING', 'ASSIGNED', 'WITH_AI'];
const END_TEXT: Record<string, string> = {
  COMPLETED: 'La llamada terminó.',
  ABANDONED: 'Colgaste antes de que te contestaran.',
  NO_ANSWER: 'Ningún agente contestó a tiempo.',
  NO_AGENTS: 'No había agentes disponibles. Inténtalo de nuevo en un momento.',
};

@Component({
  selector: 'app-caller-console',
  imports: [IconComponent, MicButtonComponent],
  templateUrl: './caller-console.component.html',
  styleUrl: './caller-console.component.css',
})
export class CallerConsoleComponent implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly api = inject(ApiService);
  private readonly sockets = inject(SocketService);
  private socket?: Socket;
  private ticker?: ReturnType<typeof setInterval>;
  private player?: { stop: () => void };

  private readonly remote = viewChild.required<ElementRef<HTMLAudioElement>>('remote');

  readonly statusLabel = CALL_STATUS_LABEL;
  readonly me = signal<{ id: string; name: string; phone: string } | null>(null);
  readonly call = signal<Call | null>(null);
  readonly catalog = signal<Catalog>({ campaigns: [], products: [] });
  readonly campaign = signal('');
  readonly product = signal('');
  readonly ai = signal<AiPublicStatus | null>(null);
  readonly connected = signal(false);
  readonly now = signal(Date.now());
  readonly placing = signal(false);
  readonly error = signal('');
  readonly lastEnd = signal('');

  // conversación con la agente IA
  readonly messages = signal<AiMessage[]>([]);
  readonly thinking = signal(false);
  readonly speaking = signal(false);
  readonly voiceNote = signal('');
  readonly text = signal('');

  // audio en vivo con el agente
  readonly rtc = signal<RtcSession | null>(null);

  readonly open = computed(() => {
    const c = this.call();
    return !!c && OPEN.includes(c.status);
  });
  readonly aiName = computed(() => this.ai()?.name ?? 'Leia');
  readonly canTalk = computed(() => !this.thinking() && !this.speaking());

  constructor() {
    // el audio en vivo se abre cuando un agente toma la llamada y se cierra cuando deja de estar asignada
    effect(() => {
      const c = this.call();
      const assigned = !!c && c.status === 'ASSIGNED';
      const current = this.rtc();
      if (assigned && (!current || this.rtcCallId !== c!.id)) this.startRtc(c!.id);
      else if (!assigned && current) this.stopRtc();
    });
  }

  private rtcCallId = '';

  ngOnInit() {
    this.api.catalog().subscribe((c) => {
      this.catalog.set(c);
      this.campaign.set(c.campaigns[0]?.id ?? '');
      this.product.set(c.products[0]?.id ?? '');
    });
    this.api.callerAi().subscribe({ next: (s) => this.ai.set(s), error: () => this.ai.set(null) });
    this.ticker = setInterval(() => this.now.set(Date.now()), 500);

    this.socket = this.sockets.connect('caller');
    this.socket.on('connect', () => {
      this.connected.set(true);
      this.sync();
    });
    this.socket.on('disconnect', () => this.connected.set(false));
    this.socket.on('call:updated', (c: Call) => this.onCall(c));
  }

  ngOnDestroy() {
    this.stopRtc();
    this.player?.stop();
    this.socket?.disconnect();
    if (this.ticker) clearInterval(this.ticker);
  }

  /** Al abrir o reconectar: quién soy y cómo va mi llamada. */
  private sync() {
    this.api.callerMe().subscribe((r) => {
      this.me.set(r.caller);
      if (r.call && OPEN.includes(r.call.status)) this.onCall(r.call);
      else if (!this.open()) this.call.set(null);
    });
  }

  private onCall(c: Call) {
    const current = this.call();
    if (current && current.id !== c.id && this.open()) return; // llegó el aviso de otra llamada: se ignora
    const wasOpen = this.open();
    this.call.set(c);
    if (c.status === 'WITH_AI' && !this.messages().length) this.loadMessages(c.id);
    if (wasOpen && !OPEN.includes(c.status)) {
      this.lastEnd.set(END_TEXT[c.status] ?? 'La llamada terminó.');
      this.player?.stop();
    }
  }

  private loadMessages(callId: string) {
    this.api.aiMessages(callId).subscribe((r) => this.messages.set(r.messages));
  }

  field(setter: (v: string) => void, e: Event) {
    setter((e.target as HTMLSelectElement).value);
  }

  // ------------------------------------------------------------------ marcar y colgar

  place(withAi: boolean) {
    if (this.placing() || !this.campaign() || !this.product()) return;
    this.placing.set(true);
    this.error.set('');
    this.lastEnd.set('');
    this.messages.set([]);
    this.voiceNote.set('');
    this.api.callerPlace({ campaignId: this.campaign(), product: this.product(), withAi }).subscribe({
      next: (r) => {
        this.placing.set(false);
        this.call.set(r.call);
        if (r.messages) {
          this.messages.set(r.messages);
          const greeting = r.messages[r.messages.length - 1];
          if (r.settings?.speak && greeting) void this.speak(greeting.text);
        }
      },
      error: (err) => {
        this.placing.set(false);
        const m = err.error?.message;
        this.error.set(Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo marcar la llamada'));
      },
    });
  }

  hangup() {
    const c = this.call();
    if (!c) return;
    this.player?.stop();
    this.api.callerHangup(c.id).subscribe({
      next: (r) => {
        this.call.set(r.call);
        this.lastEnd.set(END_TEXT[r.call.status] ?? 'La llamada terminó.');
      },
      error: (err) => this.error.set(err.error?.message ?? 'No se pudo colgar'),
    });
  }

  newCall() {
    this.call.set(null);
    this.messages.set([]);
    this.lastEnd.set('');
    this.error.set('');
  }

  logout() {
    this.auth.logout('caller');
  }

  // ------------------------------------------------------------------ audio en vivo con el agente

  private startRtc(callId: string) {
    if (!this.socket) return;
    this.stopRtc();
    const session = new RtcSession(this.socket, callId, false, this.remote().nativeElement);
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

  stateText(r: RtcSession): string {
    switch (r.state()) {
      case 'waiting': return 'Esperando que el agente conecte el audio…';
      case 'connecting': return 'Conectando el audio…';
      case 'connected': return 'Audio conectado: puedes hablar';
      case 'failed': return 'No se pudo conectar el audio';
      default: return '';
    }
  }

  // ------------------------------------------------------------------ conversación con la agente IA

  onText(e: Event) {
    this.text.set((e.target as HTMLInputElement).value);
  }

  say() {
    const c = this.call();
    const text = this.text().trim();
    if (!c || !text || !this.canTalk()) return;
    this.text.set('');
    this.thinking.set(true);
    this.voiceNote.set('');
    this.api.aiSay(c.id, text).subscribe({
      next: (r) => this.gotReply(r),
      error: (err) => {
        this.thinking.set(false);
        this.text.set(text);
        this.voiceNote.set(err.error?.message ?? 'No se pudo enviar el mensaje');
      },
    });
  }

  /** La persona habló por el micrófono: se transcribe, la agente responde y se le oye. */
  onRecorded(blob: Blob) {
    const c = this.call();
    if (!c || !this.canTalk()) return;
    this.thinking.set(true);
    this.voiceNote.set('');
    this.api.aiVoice(c.id, blob).subscribe({
      next: (r) => this.gotReply(r),
      error: (err) => {
        this.thinking.set(false);
        const m = err.error?.message;
        this.voiceNote.set(
          err.error?.outcome === 'NO_SPEECH'
            ? m
            : `No se pudo entender el audio${m ? ` (${m})` : ''}. Puedes escribir tu mensaje.`,
        );
      },
    });
  }

  private gotReply(r: AiSayReply) {
    this.thinking.set(false);
    this.messages.update((m) => [...m, ...(r.caller ? [r.caller] : []), r.reply]);
    if (r.transferred && r.call) this.call.set(r.call); // la llamada vuelve a sonar a los agentes
    if (this.ai()?.speak) void this.speak(r.reply.text);
  }

  /** «Hablar con un agente»: la llamada sale de la agente IA y vuelve a sonar a los agentes. */
  transfer() {
    const c = this.call();
    if (!c || this.thinking()) return;
    this.thinking.set(true);
    this.voiceNote.set('');
    this.api.aiTransfer(c.id).subscribe({
      next: (r) => this.gotReply(r),
      error: (err) => {
        this.thinking.set(false);
        this.voiceNote.set(err.error?.message ?? 'No se pudo pasar la llamada a un agente');
      },
    });
  }

  /** La llamada ya pasó por la agente IA (para decir «te comunicamos con un agente» y no «sonando…»). */
  readonly fromAi = computed(() => !!this.call()?.transferredAt);

  /** Lee en voz alta lo que dijo la agente. Si la voz falla, se sigue en texto. */
  async speak(text: string) {
    this.player?.stop();
    this.speaking.set(true);
    this.api.aiSpeech(text).subscribe({
      next: (blob) => {
        const p = playBlob(blob, () => this.speaking.set(false));
        this.player = p;
        p.started.catch(() => this.voiceNote.set('El navegador bloqueó el audio. Toca «Escuchar» en el mensaje.'));
      },
      error: () => {
        this.speaking.set(false);
        this.voiceNote.set('Sin voz esta vez. Sigue la conversación en texto.');
      },
    });
  }

  replay(m: AiMessage) {
    void this.speak(m.text);
  }

  stopSpeaking() {
    this.player?.stop();
    this.speaking.set(false);
  }

  elapsed(c: Call): string {
    const from = c.assignedAt ?? c.receivedAt;
    const sec = Math.max(0, Math.floor((this.now() - new Date(from).getTime()) / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  micError(err: unknown) {
    return micErrorText(err);
  }
}
