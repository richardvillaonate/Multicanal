import { BusyError } from './ai.ports';

/**
 * Deja pasar como máximo `max` tareas a la vez y hace esperar a las demás, hasta `maxQueue`. Más allá de eso falla con
 * BusyError. El servidor de modelos corre en CPU con un solo modelo cargado y una sola petición en paralelo: si entran
 * varias llamadas con IA a la vez no se apilan sin límite (nadie esperaría minutos al teléfono), se contesta con el respaldo.
 */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly max: number,
    private readonly maxQueue: number,
    private readonly name: string,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) {
      if (this.waiting.length >= this.maxQueue) throw new BusyError(this.name);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next(); // el cupo pasa directo al siguiente en la cola
      else this.running--;
    }
  }

  get load() {
    return { running: this.running, waiting: this.waiting.length };
  }
}
