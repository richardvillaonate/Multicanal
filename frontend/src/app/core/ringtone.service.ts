import { Injectable, signal } from '@angular/core';

const KEY_ENABLED = 'mc_ring_enabled';
const CYCLE_MS = 3000;
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // sin almacenamiento: la preferencia dura hasta que se cierre la pestaña
  }
};

/**
 * Timbre de llamada entrante. Se genera con Web Audio (dos tonos con un temblor de 20 Hz, como un teléfono de campana),
 * así que no depende de ningún archivo de audio. Suena en ciclos de «doble timbrazo» hasta que se llama a `stop()`.
 *
 * Los navegadores no dejan reproducir sonido hasta que la persona interactúa con la página. Si el agente recarga su
 * consola y entra una llamada antes de su primer clic, `locked` pasa a verdadero para que la pantalla se lo pida; en
 * cuanto hace cualquier clic o pulsa una tecla, el sonido se desbloquea solo.
 */
@Injectable({ providedIn: 'root' })
export class RingtoneService {
  /** El agente puede silenciarlo; se recuerda entre sesiones. */
  readonly enabled = signal(read(KEY_ENABLED) !== 'false');
  /** El navegador bloqueó el audio hasta que haya una interacción. */
  readonly locked = signal(false);
  /** Está sonando (o debería, si no estuviera silenciado o bloqueado). */
  readonly ringing = signal(false);

  private ctx?: AudioContext;
  private timer?: ReturnType<typeof setInterval>;
  private readonly live = new Set<OscillatorNode>();

  constructor() {
    const unlock = () => void this.unlock();
    document.addEventListener('pointerdown', unlock, { passive: true });
    document.addEventListener('keydown', unlock);
  }

  setEnabled(value: boolean) {
    this.enabled.set(value);
    write(KEY_ENABLED, String(value));
    if (!value) this.silence();
    else if (this.ringing()) this.begin();
  }

  /** Empieza a sonar (y sigue hasta `stop`). */
  start() {
    if (this.ringing()) return;
    this.ringing.set(true);
    this.begin();
  }

  stop() {
    this.ringing.set(false);
    this.silence();
  }

  /** Un timbrazo de prueba. Se llama desde un clic, así que el navegador lo permite. */
  async test() {
    await this.unlock();
    if ((!!this.ctx && this.running(this.ctx))) this.cycle();
  }

  /** Desbloquea el audio (se llama solo con el primer clic o tecla). */
  unlock(): Promise<void> {
    // un clic en el aviso y el clic global llegan casi juntos: se atienden como uno solo
    this.unlocking ??= this.doUnlock().finally(() => (this.unlocking = undefined));
    return this.unlocking;
  }

  private unlocking?: Promise<void>;

  private async doUnlock() {
    const ctx = this.context();
    if (!ctx) return;
    const wasBlocked = !this.running(ctx);
    if (wasBlocked) {
      try {
        await ctx.resume();
      } catch {
        // sigue bloqueado
      }
    }
    this.locked.set(!this.running(ctx));
    if (wasBlocked && this.running(ctx) && this.ringing() && this.enabled()) {
      // estaba esperando el desbloqueo: suena de inmediato en lugar de esperar al siguiente ciclo
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      this.begin();
    }
  }

  // ------------------------------------------------------------------ interno

  /** Una función aparte evita que TypeScript dé por hecho el estado después de llamar a resume(). */
  private running(ctx: AudioContext): boolean {
    return ctx.state === 'running';
  }

  private context(): AudioContext | undefined {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return undefined;
      this.ctx = new Ctor();
    }
    return this.ctx;
  }

  private begin() {
    if (!this.enabled() || this.timer) return;
    const ctx = this.context();
    if (!ctx) return;
    if (!this.running(ctx)) {
      ctx.resume().catch(() => undefined);
      // si el navegador no lo permite todavía, se avisa; se reintentará con el primer clic
      setTimeout(() => this.locked.set(!this.running(ctx)), 150);
      if (!this.running(ctx)) {
        this.timer = setInterval(() => this.tick(), CYCLE_MS);
        return;
      }
    }
    this.cycle();
    this.timer = setInterval(() => this.tick(), CYCLE_MS);
  }

  private tick() {
    if ((!!this.ctx && this.running(this.ctx))) {
      this.locked.set(false);
      this.cycle();
    }
  }

  private silence() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const osc of this.live) {
      try {
        osc.stop();
      } catch {
        // ya había terminado
      }
    }
    this.live.clear();
  }

  /** Un «doble timbrazo»: dos ráfagas seguidas y un silencio. */
  private cycle() {
    const ctx = this.ctx;
    if (!ctx || !this.running(ctx)) return;
    const t = ctx.currentTime + 0.02;
    this.burst(ctx, t, 0.42);
    this.burst(ctx, t + 0.56, 0.42);
  }

  private burst(ctx: AudioContext, at: number, seconds: number) {
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, at);
    amp.gain.linearRampToValueAtTime(0.32, at + 0.015); // entrada suave para que no «chasquee»
    amp.gain.setValueAtTime(0.32, at + seconds - 0.04);
    amp.gain.linearRampToValueAtTime(0, at + seconds);
    amp.connect(ctx.destination);

    // el temblor de 20 Hz es lo que da el timbre de campana
    const lfo = ctx.createOscillator();
    const lfoDepth = ctx.createGain();
    lfo.frequency.value = 20;
    lfoDepth.gain.value = 0.12;
    lfo.connect(lfoDepth).connect(amp.gain);

    for (const freq of [480, 620]) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      osc.connect(amp);
      osc.start(at);
      osc.stop(at + seconds);
      this.live.add(osc);
      osc.onended = () => this.live.delete(osc);
    }
    lfo.start(at);
    lfo.stop(at + seconds);
  }
}
