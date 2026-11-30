/**
 * Contratos con la IA local. El resto de la aplicación solo conoce estas dos clases: Ollama y Kokoro son la
 * implementación de hoy y se pueden cambiar por otro proveedor (otro servidor de modelos, una API en la nube…)
 * escribiendo una clase nueva, sin tocar a Leia.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  model: string;
  /** Si el modelo no responde a tiempo, se aborta y quien llama usa su respuesta de respaldo. */
  timeoutMs: number;
  maxTokens?: number;
  temperature?: number;
}

export interface ProviderHealth {
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

/** Modelo de texto (LLM). */
export abstract class AiProvider {
  abstract chat(messages: ChatMessage[], options: ChatOptions): Promise<string>;
  abstract health(model: string): Promise<ProviderHealth>;
  /** Modelos disponibles en el servidor (para elegirlos en el administrador). */
  abstract models(): Promise<string[]>;
}

export interface SpeechOptions {
  voice: string;
  timeoutMs: number;
}

export interface SpeechResult {
  audio: Buffer;
  contentType: string;
}

/** Voz (texto a voz). */
export abstract class SpeechSynthesizer {
  abstract synthesize(text: string, options: SpeechOptions): Promise<SpeechResult>;
  abstract health(voice: string): Promise<ProviderHealth>;
  /** Voces disponibles (para elegirlas en el administrador). */
  abstract voices(): Promise<string[]>;
}

export interface TranscribeOptions {
  /** Idioma esperado (código ISO, por ejemplo «es»). */
  language: string;
  timeoutMs: number;
}

/** Voz a texto (reconocimiento de voz): lo que dice la persona por el micrófono. */
export abstract class SpeechRecognizer {
  /** Devuelve el texto dicho en el audio; vacío si no se entendió nada. */
  abstract transcribe(audio: Buffer, mimeType: string, options: TranscribeOptions): Promise<string>;
  abstract health(): Promise<ProviderHealth>;
}

/** Hay demasiadas peticiones esperando: se responde de inmediato con el texto de respaldo en vez de apilarlas. */
export class BusyError extends Error {
  constructor(what: string) {
    super(`${what} está ocupado atendiendo otras peticiones`);
  }
}
