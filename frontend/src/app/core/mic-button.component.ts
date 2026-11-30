import { Component, OnDestroy, input, output, signal } from '@angular/core';
import { IconComponent } from './icon.component';
import { MicRecorder, micErrorText, micSupported } from './voice';

/**
 * Botón de micrófono: un toque empieza a grabar, otro toque (o el silencio, cuando la persona termina de hablar)
 * envía el audio. Con `busy` queda en espera mientras se transcribe y se responde.
 */
@Component({
  selector: 'app-mic-button',
  imports: [IconComponent],
  template: `
    <button type="button" class="mic" [class.rec]="rec.recording()" [disabled]="disabled() || busy() || !supported"
            (click)="toggle()" [attr.aria-pressed]="rec.recording()"
            [attr.title]="supported ? '' : 'Este navegador no puede usar el micrófono aquí'">
      <span class="ring" [style.transform]="'scale(' + (1 + rec.level() * 0.9) + ')'"></span>
      <app-icon [name]="supported ? 'mic' : 'mic-off'" [size]="22" />
    </button>
    <span class="label">
      @if (!supported) { Sin micrófono }
      @else if (busy()) { Procesando… }
      @else if (rec.recording()) { Te escucho… toca para enviar }
      @else { {{ idleLabel() }} }
    </span>
    @if (error()) { <span class="err">{{ error() }}</span> }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .mic { position: relative; width: 52px; height: 52px; border-radius: 50%; padding: 0; border: 0; display: grid; place-items: center;
           background: linear-gradient(135deg, #2f8bff, #1c5fd1); color: #fff; box-shadow: 0 6px 16px rgba(47,139,255,.4); }
    .mic:hover:not(:disabled) { filter: brightness(1.08); }
    .mic:disabled { opacity: .5; box-shadow: none; }
    .mic.rec { background: linear-gradient(135deg, #ef4b3f, #c42a20); box-shadow: 0 6px 16px rgba(239,75,63,.45); }
    .ring { position: absolute; inset: 0; border-radius: 50%; border: 2px solid currentColor; opacity: .35; transition: transform .08s; pointer-events: none; }
    .label { font-weight: 600; color: var(--muted); font-size: 13px; }
    .err { flex-basis: 100%; color: var(--bad); font-size: 12.5px; font-weight: 550; }
  `,
})
export class MicButtonComponent implements OnDestroy {
  readonly disabled = input(false);
  readonly busy = input(false);
  readonly idleLabel = input('Toca para hablar');
  /** Cortar solo al terminar de hablar. */
  readonly auto = input(true);
  readonly recorded = output<Blob>();

  readonly rec = new MicRecorder();
  readonly error = signal('');
  readonly supported = micSupported();

  async toggle() {
    if (this.rec.recording()) {
      this.rec.stop();
      return;
    }
    this.error.set('');
    try {
      const result = await this.rec.start({ silenceMs: this.auto() ? 1500 : undefined, maxMs: 30_000 });
      const blob = await result;
      if (blob && blob.size > 0) this.recorded.emit(blob);
    } catch (err) {
      this.error.set(micErrorText(err));
    }
  }

  ngOnDestroy() {
    this.rec.cancel();
  }
}
