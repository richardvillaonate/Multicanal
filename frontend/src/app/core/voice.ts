import { signal } from '@angular/core';

/** Mensajes claros para los fallos más comunes del micrófono. */
export function micErrorText(err: unknown): string {
  const name = (err as DOMException)?.name;
  if (!navigator.mediaDevices?.getUserMedia) {
    return 'Este navegador no puede usar el micrófono aquí. Abre la aplicación desde http://localhost o con https.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'El micrófono está bloqueado. Permítelo en el candado de la barra de direcciones.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No se encontró ningún micrófono.';
  if (name === 'NotReadableError') return 'El micrófono está siendo usado por otra aplicación.';
  return `No se pudo usar el micrófono: ${(err as Error)?.message ?? 'error desconocido'}`;
}

export function micSupported(): boolean {
  return !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
}

function pickMime(): string | undefined {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

export interface RecordOptions {
  /** Corta solo cuando la persona termina de hablar (silencio de este tamaño después de haber hablado). */
  silenceMs?: number;
  /** Tope de duración. */
  maxMs?: number;
}

/**
 * Graba lo que la persona dice por el micrófono. Mide el volumen (para dibujar el indicador) y puede cortar solo
 * al detectar que terminó de hablar, como en una llamada.
 */
export class MicRecorder {
  readonly recording = signal(false);
  /** Volumen actual, de 0 a 1. */
  readonly level = signal(0);

  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private ctx?: AudioContext;
  private timer?: ReturnType<typeof setInterval>;
  private chunks: Blob[] = [];
  private resolve?: (blob: Blob | null) => void;

  /** Empieza a grabar. Falla (con un mensaje claro) si no hay permiso o micrófono. */
  async start(options: RecordOptions = {}): Promise<Promise<Blob | null>> {
    if (this.recording()) throw new Error('Ya se está grabando');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const mime = pickMime();
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    const done = new Promise<Blob | null>((resolve) => (this.resolve = resolve));
    this.recorder.onstop = () => {
      const type = this.recorder?.mimeType || mime || 'audio/webm';
      const blob = this.chunks.length ? new Blob(this.chunks, { type }) : null;
      this.release();
      this.resolve?.(blob);
    };
    this.recorder.start(250);
    this.recording.set(true);
    this.watch(options);
    return done;
  }

  /** Termina la grabación y entrega el audio. */
  stop() {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
  }

  /** Descarta la grabación. */
  cancel() {
    this.chunks = [];
    const resolve = this.resolve;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = () => {
        this.release();
        resolve?.(null);
      };
      this.recorder.stop();
    } else {
      this.release();
    }
  }

  private watch(options: RecordOptions) {
    const started = Date.now();
    let heard = false;
    let lastVoice = started;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      this.ctx = new Ctx();
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
      this.ctx.createMediaStreamSource(this.stream!).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      this.timer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        const rms = Math.sqrt(sum / data.length);
        this.level.set(Math.min(1, rms * 5));
        const now = Date.now();
        if (rms > 0.02) {
          heard = true;
          lastVoice = now;
        }
        if (options.maxMs && now - started >= options.maxMs) this.stop();
        else if (options.silenceMs && heard && now - lastVoice >= options.silenceMs) this.stop();
        else if (options.silenceMs && !heard && now - started >= 10_000) this.stop(); // nadie habló
      }, 80);
    } catch {
      // sin análisis de volumen igual se graba: se corta a mano o por el tope
      if (options.maxMs) this.timer = setTimeout(() => this.stop(), options.maxMs) as unknown as ReturnType<typeof setInterval>;
    }
  }

  private release() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = undefined;
    this.recorder = undefined;
    this.recording.set(false);
    this.level.set(0);
  }
}

/** Reproduce un audio (mp3) y avisa cuando termina. Devuelve una función para detenerlo. */
export function playBlob(blob: Blob, onEnd: () => void): { stop: () => void; started: Promise<void> } {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  let finished = false;
  const end = () => {
    if (finished) return;
    finished = true;
    URL.revokeObjectURL(url);
    onEnd();
  };
  audio.onended = end;
  audio.onerror = end;
  const started = audio.play().catch((err) => {
    end();
    throw err;
  });
  return {
    stop: () => {
      audio.pause();
      end();
    },
    started,
  };
}
