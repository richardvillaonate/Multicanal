import { Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal } from '@angular/core';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import { AiFacts, AiMessage, Call } from '../../core/models';
import { MicButtonComponent } from '../../core/mic-button.component';

/**
 * Llamada con la agente IA. El prospecto es simulado: lo que «dice» se escribe aquí y Leia responde
 * con texto y, si está activada la voz, con audio.
 */
@Component({
  selector: 'app-ai-call',
  imports: [IconComponent, MicButtonComponent],
  templateUrl: './ai-call.component.html',
  styleUrl: './ai-call.component.css',
})
export class AiCallComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private audio?: HTMLAudioElement;
  private audioUrl?: string;

  readonly call = input.required<Call>();
  readonly closed = output<void>();

  readonly name = signal('Leia');
  readonly speak = signal(false);
  readonly muted = signal(false);
  readonly messages = signal<AiMessage[]>([]);
  readonly facts = signal<AiFacts | null>(null);
  readonly text = signal('');
  readonly loading = signal(true);
  readonly thinking = signal(false);
  readonly playing = signal<number | null>(null);
  readonly error = signal('');
  readonly voiceError = signal('');
  readonly ended = signal(false);

  readonly canSend = computed(() => !!this.text().trim() && !this.thinking() && !this.loading() && !this.ended());

  constructor() {
    // Si la llamada termina desde otro lado (colgó el prospecto), se refleja aquí.
    effect(() => {
      const s = this.call().status;
      if (s !== 'WITH_AI' && !this.loading()) this.ended.set(true);
    });
  }

  ngOnInit() {
    const c = this.call();
    if (c.status === 'WITH_AI') {
      // Se reabre una conversación en curso: no se vuelve a reproducir el último mensaje.
      this.api.aiMessages(c.id).subscribe({
        next: (r) => {
          this.loading.set(false);
          this.messages.set(r.messages);
          this.api.aiStatus().subscribe((s) => {
            this.name.set(s.name);
            this.speak.set(s.speak);
          });
        },
        error: (err) => this.fail(err),
      });
      return;
    }
    this.api.aiStart(c.id).subscribe({
      next: (r) => {
        this.loading.set(false);
        this.messages.set(r.messages);
        this.facts.set(r.facts);
        this.name.set(r.settings.name);
        this.speak.set(r.settings.speak);
        const last = r.messages[r.messages.length - 1];
        if (r.settings.speak && last?.role === 'agent') this.play(last);
      },
      error: (err) => this.fail(err),
    });
  }

  private fail(err: { error?: { message?: string | string[] } }) {
    this.loading.set(false);
    this.error.set(this.message(err));
  }

  ngOnDestroy() {
    this.stopAudio();
  }

  onText(e: Event) {
    this.text.set((e.target as HTMLInputElement).value);
  }

  say() {
    if (!this.canSend()) return;
    const text = this.text().trim();
    this.text.set('');
    this.thinking.set(true);
    this.error.set('');
    this.api.aiSay(this.call().id, text).subscribe({
      next: (r) => {
        this.thinking.set(false);
        this.messages.update((m) => [...m, ...(r.caller ? [r.caller] : []), r.reply]);
        this.facts.set(r.facts);
        if (this.speak() && !this.muted()) this.play(r.reply);
      },
      error: (err) => {
        this.thinking.set(false);
        this.text.set(text);
        this.error.set(this.message(err));
      },
    });
  }

  /** El administrador habla por el micrófono en nombre del prospecto. */
  onRecorded(blob: Blob) {
    if (!this.canSend() && (this.thinking() || this.loading() || this.ended())) return;
    this.thinking.set(true);
    this.error.set('');
    this.api.aiVoice(this.call().id, blob).subscribe({
      next: (r) => {
        this.thinking.set(false);
        this.messages.update((m) => [...m, r.caller, r.reply]);
        this.facts.set(r.facts);
        if (this.speak() && !this.muted()) this.play(r.reply);
      },
      error: (err) => {
        this.thinking.set(false);
        const m = this.message(err);
        this.error.set(err.error?.outcome === 'NO_SPEECH' ? m : `No se pudo entender el audio (${m}). Puedes escribirlo.`);
      },
    });
  }

  /** Pasa la llamada de la agente IA a los agentes (vuelve a sonar). */
  transfer() {
    if (this.thinking() || this.loading() || this.ended()) return;
    this.thinking.set(true);
    this.error.set('');
    this.api.aiTransfer(this.call().id).subscribe({
      next: (r) => {
        this.thinking.set(false);
        this.messages.update((m) => [...m, r.reply]);
        if (this.speak() && !this.muted()) this.play(r.reply);
      },
      error: (err) => {
        this.thinking.set(false);
        this.error.set(this.message(err));
      },
    });
  }

  /** La llamada ya no está con la agente IA porque pasó a los agentes. */
  readonly movedOn = computed(() => ['RECEIVED', 'QUEUED', 'RINGING', 'ASSIGNED'].includes(this.call().status));

  hangup() {
    this.stopAudio();
    this.api.hangup(this.call().id, 'agent').subscribe({
      next: () => {
        this.ended.set(true);
        this.closed.emit();
      },
      error: (err) => this.error.set(this.message(err)),
    });
  }

  /** Reproduce lo que dijo Leia. Si la voz falla, la conversación sigue en texto. */
  play(m: AiMessage) {
    this.stopAudio();
    this.voiceError.set('');
    this.playing.set(m.id);
    this.api.aiSpeech(m.text).subscribe({
      next: (blob) => {
        if (this.playing() !== m.id) return;
        this.audioUrl = URL.createObjectURL(blob);
        const audio = new Audio(this.audioUrl);
        this.audio = audio;
        audio.onended = () => this.stopAudio();
        audio.onerror = () => this.stopAudio();
        audio.play().catch(() => {
          this.stopAudio();
          this.voiceError.set('El navegador bloqueó el audio. Pulsa «Escuchar» en el mensaje.');
        });
      },
      error: (err) => {
        this.playing.set(null);
        this.voiceError.set(`Sin voz esta vez (${this.message(err)}). Sigue la conversación en texto.`);
      },
    });
  }

  private stopAudio() {
    this.audio?.pause();
    this.audio = undefined;
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = undefined;
    this.playing.set(null);
  }

  toggleMute() {
    this.muted.update((v) => !v);
    if (this.muted()) this.stopAudio();
  }

  private message(err: { error?: { message?: string | string[] } }): string {
    const m = err.error?.message;
    return Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo completar la acción');
  }
}
