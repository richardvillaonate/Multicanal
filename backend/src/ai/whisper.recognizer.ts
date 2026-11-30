import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { ProviderHealth, SpeechRecognizer, TranscribeOptions } from './ai.ports';

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

/**
 * Voz a texto con faster-whisper-server («speaches»), que imita la API de OpenAI:
 * POST /v1/audio/transcriptions (multipart: file, model, language).
 */
@Injectable()
export class WhisperRecognizer extends SpeechRecognizer {
  async transcribe(audio: Buffer, mimeType: string, options: TranscribeOptions): Promise<string> {
    const base = mimeType.split(';')[0].trim().toLowerCase();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: base }), `voz.${EXTENSIONS[base] ?? 'webm'}`);
    form.append('model', config.whisperModel);
    form.append('language', options.language);
    form.append('response_format', 'json');
    form.append('temperature', '0');

    let res: Response;
    try {
      res = await fetch(`${config.whisperUrl}/v1/audio/transcriptions`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError') {
        throw new Error(`El reconocimiento de voz tardó más de ${Math.round(options.timeoutMs / 1000)} s`);
      }
      throw new Error(`No se pudo conectar con el reconocimiento de voz: ${(err as Error).message}`);
    }
    if (!res.ok) throw new Error(`El reconocimiento de voz respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  }

  async health(): Promise<ProviderHealth> {
    try {
      const res = await fetch(`${config.whisperUrl}/health`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return { ok: false, message: `El reconocimiento de voz respondió ${res.status}` };
      // que responda no basta: el modelo de voz hay que haberlo descargado una vez
      const list = await fetch(`${config.whisperUrl}/v1/models`, { signal: AbortSignal.timeout(5000) });
      if (list.ok) {
        const body = (await list.json()) as { data?: { id?: string }[] };
        const models = (body.data ?? []).map((m) => m.id ?? '');
        if (!models.includes(config.whisperModel)) {
          return {
            ok: false,
            message: `El reconocimiento de voz responde, pero falta descargar el modelo ${config.whisperModel}`,
            details: { models },
          };
        }
      }
      return { ok: true, message: `El reconocimiento de voz responde (modelo ${config.whisperModel})` };
    } catch (err) {
      return { ok: false, message: `No se pudo conectar con el reconocimiento de voz: ${(err as Error).message}` };
    }
  }
}
