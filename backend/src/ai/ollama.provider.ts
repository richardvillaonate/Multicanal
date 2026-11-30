import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { AiProvider, ChatMessage, ChatOptions, ProviderHealth } from './ai.ports';

const sameModel = (a: string, b: string) => a === b || a === `${b}:latest` || b === `${a}:latest`;

/** Modelo de texto servido por Ollama (POST /api/chat). */
@Injectable()
export class OllamaProvider extends AiProvider {
  async chat(messages: ChatMessage[], options: ChatOptions): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${config.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: options.model,
          messages,
          stream: false,
          // respuestas cortas y prudentes: en CPU cada token cuesta, y por teléfono no se lee un párrafo
          options: { num_predict: options.maxTokens ?? 160, temperature: options.temperature ?? 0.3, num_ctx: 2048 },
        }),
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError') {
        throw new Error(`Ollama tardó más de ${Math.round(options.timeoutMs / 1000)} s en responder`);
      }
      throw new Error(`No se pudo conectar con Ollama: ${(err as Error).message}`);
    }
    if (!res.ok) throw new Error(`Ollama respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { message?: { content?: string } };
    const text = body.message?.content?.trim();
    if (!text) throw new Error('Ollama devolvió una respuesta vacía');
    return text;
  }

  async models(): Promise<string[]> {
    const res = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Ollama respondió ${res.status}`);
    const body = (await res.json()) as { models?: { name: string }[] };
    return (body.models ?? []).map((m) => m.name);
  }

  async health(model: string): Promise<ProviderHealth> {
    try {
      const models = await this.models();
      const present = models.some((m) => sameModel(m, model));
      return present
        ? { ok: true, message: `Ollama responde y tiene el modelo ${model}`, details: { models } }
        : {
            ok: false,
            message: `Ollama responde, pero no tiene el modelo ${model}. La primera vez se descarga solo (mira el avance con: docker compose logs -f ollama-init); si no, descárgalo con: docker compose exec ollama ollama pull ${model}`,
            details: { models },
          };
    } catch (err) {
      return { ok: false, message: `No se pudo conectar con Ollama: ${(err as Error).message}` };
    }
  }
}
