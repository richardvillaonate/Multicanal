import {
  BadGatewayException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AuthUser } from '../auth/auth.types';
import { config } from '../config';
import { AiProvider, BusyError, SpeechRecognizer, SpeechSynthesizer } from './ai.ports';
import { AiSettingsService } from './ai-settings.service';
import {
  AskDto,
  CallerSaysDto,
  CreateDocumentDto,
  SpeechDto,
  UpdateAiSettingsDto,
  UpdateDocumentDto,
} from './ai.dto';
import { KnowledgeService } from './knowledge.service';
import { LeiaService } from './leia.service';

/** Módulo del agente IA (Leia). Solo administrador (el guardia global lo exige por defecto). */
@Controller('ai')
export class AiController {
  constructor(
    private readonly leia: LeiaService,
    private readonly settings: AiSettingsService,
    private readonly knowledge: KnowledgeService,
    private readonly ai: AiProvider,
    private readonly speech: SpeechSynthesizer,
    private readonly recognizer: SpeechRecognizer,
  ) {}

  // ---------------------------------------------------------------- estado y ajustes

  /** Resumen sin tocar ningún servicio de IA: sirve aunque estén apagados. */
  @Get('status')
  async status() {
    const s = await this.settings.get();
    return {
      serverEnabled: config.aiEnabled,
      enabled: s.enabled,
      ready: config.aiEnabled && s.enabled,
      name: s.name,
      model: s.model,
      voice: s.voice,
      speak: s.speak,
      urls: { ollama: config.ollamaUrl, kokoro: config.kokoroUrl, whisper: config.whisperUrl },
      sttModel: config.whisperModel,
      documents: await this.knowledge.stats(),
      load: this.leia.load(),
    };
  }

  /** Comprueba de verdad que Ollama y Kokoro responden (y tienen el modelo y la voz). Apagado = no llama a nadie. */
  @Get('health')
  async health() {
    if (!config.aiEnabled) return { serverEnabled: false };
    const s = await this.settings.get();
    const [llm, tts, stt] = await Promise.all([this.ai.health(s.model), this.speech.health(s.voice), this.recognizer.health()]);
    return { serverEnabled: true, llm, tts, stt };
  }

  /** Modelos y voces disponibles, para elegirlos en el formulario. */
  @Get('options')
  async options() {
    const s = await this.settings.get();
    if (!config.aiEnabled) return { models: [s.model], voices: [s.voice] };
    const [models, voices] = await Promise.all([
      this.ai.models().catch(() => [] as string[]),
      this.speech.voices().catch(() => [] as string[]),
    ]);
    return { models: models.length ? models : [s.model], voices: voices.length ? voices : [s.voice] };
  }

  @Get('settings')
  async getSettings() {
    return { ...(await this.settings.get()), defaults: this.settings.defaults() };
  }

  @Patch('settings')
  async updateSettings(@Body() dto: UpdateAiSettingsDto) {
    return { ...(await this.settings.update(dto)), defaults: this.settings.defaults() };
  }

  // ---------------------------------------------------------------- pruebas reales

  /** Una llamada real al modelo de texto. */
  @Post('test/llm')
  @HttpCode(200)
  async testLlm() {
    this.leia.assertServerEnabled();
    const s = await this.settings.get();
    const started = Date.now();
    try {
      const reply = await this.ai.chat(
        [{ role: 'user', content: 'Responde únicamente con la palabra: listo' }],
        { model: s.model, timeoutMs: s.llmTimeoutS * 1000, maxTokens: 12, temperature: 0 },
      );
      return { ok: true, message: `El modelo ${s.model} respondió`, reply, latencyMs: Date.now() - started };
    } catch (err) {
      return { ok: false, message: (err as Error).message, latencyMs: Date.now() - started };
    }
  }

  /** Una llamada real al motor de voz. */
  @Post('test/tts')
  @HttpCode(200)
  async testTts() {
    this.leia.assertServerEnabled();
    const s = await this.settings.get();
    const started = Date.now();
    try {
      const { audio } = await this.speech.synthesize(`Hola, soy ${s.name}. Esta es una prueba de voz.`, {
        voice: s.voice,
        timeoutMs: config.kokoroTimeoutSeconds * 1000,
      });
      return { ok: true, message: `La voz ${s.voice} generó ${audio.length} bytes de audio`, bytes: audio.length, latencyMs: Date.now() - started };
    } catch (err) {
      return { ok: false, message: (err as Error).message, latencyMs: Date.now() - started };
    }
  }

  /** Prueba real de todo el camino de la voz: genera un audio y lo vuelve a convertir en texto. */
  @Post('test/stt')
  @HttpCode(200)
  testStt() {
    return this.leia.testVoiceChain();
  }

  /** Probar a Leia: pregunta → respuesta, con las fuentes que usó y de dónde salió el texto. */
  @Post('ask')
  @HttpCode(200)
  ask(@Body() dto: AskDto) {
    return this.leia.ask(dto.text, dto.campaignId || undefined);
  }

  /** Texto a voz: devuelve el audio (mp3). */
  @Post('speech')
  @Roles('admin', 'caller')
  @HttpCode(200)
  async speak(@Body() dto: SpeechDto, @Res() res: Response, @CurrentUser() user: AuthUser) {
    await this.leia.assertMaySpeak(user);
    let result;
    try {
      result = await this.leia.speak(dto.text);
    } catch (err) {
      // la llamada sigue: sin voz se muestra solo el texto
      if (err instanceof BusyError) throw new ServiceUnavailableException(err.message);
      if (err instanceof Error && 'getStatus' in err) throw err; // p. ej. «IA apagada»
      throw new BadGatewayException((err as Error).message);
    }
    res.status(200).type(result.contentType).set('Cache-Control', 'no-store').send(result.audio);
  }

  // ---------------------------------------------------------------- base de conocimiento

  @Get('documents')
  documents() {
    return this.knowledge.list();
  }

  @Post('documents')
  createDocument(@Body() dto: CreateDocumentDto) {
    return this.knowledge.create(dto);
  }

  @Get('documents/:id')
  document(@Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.get(id);
  }

  @Patch('documents/:id')
  updateDocument(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDocumentDto) {
    return this.knowledge.update(id, dto);
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async removeDocument(@Param('id', ParseUUIDPipe) id: string) {
    await this.knowledge.remove(id);
  }

  // ---------------------------------------------------------------- llamadas con Leia

  /** Envía una llamada que suena o espera en cola a Leia. */
  @Post('calls/:id/start')
  @HttpCode(200)
  start(@Param('id', ParseUUIDPipe) id: string) {
    return this.leia.start(id);
  }

  @Get('calls/:id/messages')
  @Roles('admin', 'caller', 'agent')
  async messages(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.leia.assertCallAccess(id, user);
    return { messages: await this.leia.transcript(id) };
  }

  /** Lo que dice la persona; devuelve lo que responde Leia. */
  @Post('calls/:id/messages')
  @Roles('admin', 'caller')
  @HttpCode(200)
  async say(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CallerSaysDto, @CurrentUser() user: AuthUser) {
    await this.leia.assertCallAccess(id, user);
    return this.leia.say(id, dto.text);
  }

  /** «Quiero hablar con un agente»: la llamada sale de la agente IA y vuelve a sonar a los agentes. */
  @Post('calls/:id/transfer')
  @Roles('admin', 'caller')
  @HttpCode(200)
  async transfer(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.leia.assertCallAccess(id, user);
    return this.leia.transfer(id);
  }

  /** Lo que dice la persona por el micrófono: el cuerpo es el audio (audio/webm, audio/wav…). */
  @Post('calls/:id/voice')
  @Roles('admin', 'caller')
  @HttpCode(200)
  async voice(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @CurrentUser() user: AuthUser) {
    await this.leia.assertCallAccess(id, user);
    const audio = req.body;
    if (!Buffer.isBuffer(audio) || audio.length < 800) {
      throw new UnprocessableEntityException({ outcome: 'NO_SPEECH', message: 'No llegó audio. Revisa el micrófono e inténtalo de nuevo.' });
    }
    try {
      return await this.leia.voice(id, audio, String(req.headers['content-type'] ?? 'audio/webm'));
    } catch (err) {
      if (err instanceof BusyError) throw new ServiceUnavailableException(err.message);
      if (err instanceof Error && 'getStatus' in err) throw err;
      throw new BadGatewayException((err as Error).message);
    }
  }
}
