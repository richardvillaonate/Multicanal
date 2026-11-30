import {
  AiProvider,
  ChatMessage,
  ChatOptions,
  ProviderHealth,
  SpeechOptions,
  SpeechRecognizer,
  SpeechResult,
  SpeechSynthesizer,
  TranscribeOptions,
} from '../src/ai/ai.ports';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Modelo de texto de pruebas: anota lo que recibe y responde lo que la prueba indique. */
export class FakeAi extends AiProvider {
  calls: { messages: ChatMessage[]; options: ChatOptions }[] = [];
  reply: string | ((messages: ChatMessage[]) => string) = 'Con gusto te ayudo.';
  failWith?: Error;
  delayMs = 0;

  reset() {
    this.calls = [];
    this.reply = 'Con gusto te ayudo.';
    this.failWith = undefined;
    this.delayMs = 0;
  }

  async chat(messages: ChatMessage[], options: ChatOptions) {
    this.calls.push({ messages, options });
    if (this.delayMs) await sleep(this.delayMs);
    if (this.failWith) throw this.failWith;
    return typeof this.reply === 'function' ? this.reply(messages) : this.reply;
  }

  async health(model: string): Promise<ProviderHealth> {
    return { ok: true, message: `Fake responde y tiene el modelo ${model}` };
  }

  async models() {
    return ['gemma3:4b', 'otro:1b'];
  }
}

/** Motor de voz de pruebas. */
export class FakeTts extends SpeechSynthesizer {
  calls: { text: string; options: SpeechOptions }[] = [];
  failWith?: Error;

  reset() {
    this.calls = [];
    this.failWith = undefined;
  }

  async synthesize(text: string, options: SpeechOptions): Promise<SpeechResult> {
    this.calls.push({ text, options });
    if (this.failWith) throw this.failWith;
    return { audio: Buffer.from(`ID3-audio-falso:${options.voice}:${text}`), contentType: 'audio/mpeg' };
  }

  async health(voice: string): Promise<ProviderHealth> {
    return { ok: true, message: `Fake responde y tiene la voz ${voice}` };
  }

  async voices() {
    return ['ef_dora', 'em_alex'];
  }
}

/** Reconocimiento de voz de pruebas: devuelve el texto que se le indique (o el contenido del audio, si es texto). */
export class FakeStt extends SpeechRecognizer {
  calls: { size: number; mimeType: string; options: TranscribeOptions }[] = [];
  text: string | null = null;
  failWith?: Error;

  reset() {
    this.calls = [];
    this.text = null;
    this.failWith = undefined;
  }

  async transcribe(audio: Buffer, mimeType: string, options: TranscribeOptions): Promise<string> {
    this.calls.push({ size: audio.length, mimeType, options });
    if (this.failWith) throw this.failWith;
    return this.text ?? audio.toString('utf8').replace(/^audio:/, '').trim();
  }

  async health(): Promise<ProviderHealth> {
    return { ok: true, message: 'Fake STT responde' };
  }
}
