import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { ProviderHealth, SpeechOptions, SpeechResult, SpeechSynthesizer } from './ai.ports';

/** Voz servida por kokoro-fastapi (compatible con la API de audio de OpenAI): POST /v1/audio/speech. */
@Injectable()
export class KokoroSynthesizer extends SpeechSynthesizer {
  async synthesize(text: string, options: SpeechOptions): Promise<SpeechResult> {
    let res: Response;
    try {
      res = await fetch(`${config.kokoroUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'kokoro', input: text, voice: options.voice, response_format: 'mp3' }),
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError') {
        throw new Error(`Kokoro tardó más de ${Math.round(options.timeoutMs / 1000)} s en generar el audio`);
      }
      throw new Error(`No se pudo conectar con Kokoro: ${(err as Error).message}`);
    }
    if (!res.ok) throw new Error(`Kokoro respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new Error('Kokoro devolvió un audio vacío');
    return { audio, contentType: res.headers.get('content-type') ?? 'audio/mpeg' };
  }

  async voices(): Promise<string[]> {
    const res = await fetch(`${config.kokoroUrl}/v1/audio/voices`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Kokoro respondió ${res.status}`);
    // v0.10.0 responde objetos ({ id, name, ... }); otras versiones, solo los nombres.
    const body = (await res.json()) as { voices?: Array<string | { id?: string; name?: string }> };
    return (body.voices ?? [])
      .map((v) => (typeof v === 'string' ? v : (v.id ?? v.name ?? '')))
      .filter((v) => v.length > 0);
  }

  async health(voice: string): Promise<ProviderHealth> {
    try {
      const voices = await this.voices();
      return voices.includes(voice)
        ? { ok: true, message: `Kokoro responde y tiene la voz ${voice}`, details: { voices: voices.length } }
        : { ok: false, message: `Kokoro responde, pero no tiene la voz ${voice}`, details: { voices } };
    } catch (err) {
      return { ok: false, message: `No se pudo conectar con Kokoro: ${(err as Error).message}` };
    }
  }
}
