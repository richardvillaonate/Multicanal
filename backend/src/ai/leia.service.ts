import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { unwrap } from '../calls/calls.controller';
import { DistributionService } from '../calls/distribution.service';
import { config } from '../config';
import { Db } from '../db/db.service';
import { ProvidersService } from '../providers/providers.service';
import { AiProvider, BusyError, ChatMessage, SpeechRecognizer, SpeechResult, SpeechSynthesizer } from './ai.ports';
import { AiSettingsService, EffectiveAiSettings } from './ai-settings.service';
import { KnowledgeService } from './knowledge.service';
import { Limiter } from './limiter';
import {
  Facts,
  KnowledgeChunk,
  applyTemplate,
  buildSystemPrompt,
  factLines,
  NO_HUMANS_TEXT,
  OFFER_HUMAN_TEXT,
  TRANSFER_TEXT,
  fallbackReply,
  isYes,
  offersHandover,
  promisesHandover,
  tidy,
  wantsHuman,
  ungroundedNumbers,
} from './leia.prompt';

export interface Reply {
  text: string;
  /** greeting: saludo armado con la plantilla · llm: lo redactó el modelo · fallback: texto de respaldo armado por el código */
  source: 'greeting' | 'llm' | 'fallback';
  /** Por qué se usó el respaldo (el modelo falló, tardó, estaba ocupado o inventó una cifra). */
  reason?: string;
  sources: string[];
  latencyMs: number;
}

export interface AiMessage {
  id: number;
  role: 'caller' | 'agent';
  text: string;
  source: string | null;
  detail: Record<string, unknown>;
  at: string;
}

const MAX_HISTORY = 6;

@Injectable()
export class LeiaService {
  private readonly logger = new Logger(LeiaService.name);
  // un modelo, una petición en paralelo; hasta 2 esperando. Más allá, respaldo inmediato.
  private readonly llm = new Limiter(1, 2, 'El modelo de texto');
  private readonly tts = new Limiter(2, 4, 'El motor de voz');
  private readonly stt = new Limiter(1, 2, 'El reconocimiento de voz');

  constructor(
    private readonly db: Db,
    private readonly settings: AiSettingsService,
    private readonly knowledge: KnowledgeService,
    private readonly ai: AiProvider,
    private readonly speech: SpeechSynthesizer,
    private readonly recognizer: SpeechRecognizer,
    private readonly distribution: DistributionService,
    private readonly providers: ProvidersService,
  ) {}

  // ------------------------------------------------------------------ interruptores

  /** Interruptor del servidor (AI_ENABLED). Apagado = no se hace ninguna llamada a los servicios de IA. */
  assertServerEnabled() {
    if (!config.aiEnabled) {
      throw new ConflictException({
        outcome: 'AI_DISABLED',
        message: 'La IA está apagada en el servidor: define AI_ENABLED=true y levanta los servicios (docker compose --profile ai up -d ollama kokoro).',
      });
    }
  }

  /** Para atender llamadas hacen falta los dos: el servidor encendido y Leia activada en el administrador. */
  async assertCallsEnabled(): Promise<EffectiveAiSettings> {
    this.assertServerEnabled();
    const s = await this.settings.get();
    if (!s.enabled) {
      throw new ConflictException({ outcome: 'AI_OFF', message: `${s.name} está desactivada: actívala en el módulo Agente IA.` });
    }
    return s;
  }

  // ------------------------------------------------------------------ cifras que calcula el código

  async facts(callId: string): Promise<Facts> {
    const { rows } = await this.db.query(
      `SELECT camp.name AS campaign, COALESCE(prod.name, c.product) AS product,
              (SELECT count(*)::int FROM agents a WHERE a.active AND a.status = 'AVAILABLE'
                 AND c.campaign_id = ANY(a.campaigns) AND c.product = ANY(a.products)) AS "agentsAvailable",
              (SELECT count(*)::int FROM agents a WHERE a.active AND a.status = 'BUSY'
                 AND c.campaign_id = ANY(a.campaigns) AND c.product = ANY(a.products)) AS "agentsBusy",
              (SELECT count(*)::int FROM calls q WHERE q.status = 'QUEUED'
                 AND q.campaign_id = c.campaign_id AND q.product = c.product) AS "callsWaiting",
              round(extract(epoch FROM clock_timestamp() - c.received_at))::int AS "elapsedSeconds"
         FROM calls c
         JOIN campaigns camp ON camp.id = c.campaign_id
         LEFT JOIN products prod ON prod.id = c.product
        WHERE c.id = $1`,
      [callId],
    );
    if (!rows[0]) throw new NotFoundException('La llamada no existe');
    return { ...rows[0], time: this.now() };
  }

  /** Datos de ejemplo para probar a Leia fuera de una llamada. */
  async sampleFacts(campaignId?: string): Promise<Facts> {
    const campaign = campaignId
      ? (await this.db.query('SELECT name FROM campaigns WHERE id = $1', [campaignId])).rows[0]?.name
      : undefined;
    if (campaignId && !campaign) throw new BadRequestException(`Campaña inexistente: ${campaignId}`);
    const agents = await this.db.query(
      `SELECT count(*) FILTER (WHERE status = 'AVAILABLE')::int AS available,
              count(*) FILTER (WHERE status = 'BUSY')::int AS busy
         FROM agents WHERE active AND ($1::text IS NULL OR $1 = ANY(campaigns))`,
      [campaignId ?? null],
    );
    return {
      campaign: campaign ?? 'prueba',
      product: 'prueba',
      time: this.now(),
      agentsAvailable: agents.rows[0].available,
      agentsBusy: agents.rows[0].busy,
      callsWaiting: 0,
      elapsedSeconds: 0,
    };
  }

  private now() {
    return new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  // ------------------------------------------------------------------ respuesta

  /**
   * Responde a lo que dijo la persona. El modelo redacta con el conocimiento encontrado y las cifras calculadas;
   * si falla, tarda, está ocupado o inventa una cifra, se usa un texto de respaldo armado por el código.
   */
  async reply(args: {
    settings: EffectiveAiSettings;
    facts: Facts;
    campaignId: string | null;
    history: { role: 'caller' | 'agent'; text: string }[];
    text: string;
  }): Promise<Reply> {
    const started = Date.now();
    const { settings, facts, history, text } = args;
    const found = await this.knowledge.search(text, args.campaignId);
    // Si ninguna palabra coincide, el modelo recibe el extracto de una base pequeña y decide; el respaldo del código,
    // en cambio, solo cita lo que de verdad coincidió.
    const chunks = found.length ? found : await this.knowledge.overview(args.campaignId);
    const sources = [...new Set(chunks.map((c) => c.title))];
    const fallback = (reason: string): Reply => ({
      text: fallbackReply({ chunks: found, fallbackText: settings.fallbackText }),
      source: 'fallback',
      reason,
      sources: [...new Set(found.map((c) => c.title))],
      latencyMs: Date.now() - started,
    });

    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt({ name: settings.name, instructions: settings.instructions, facts, chunks }) },
      ...history.slice(-MAX_HISTORY).map<ChatMessage>((m) => ({ role: m.role === 'caller' ? 'user' : 'assistant', content: m.text })),
      { role: 'user', content: text },
    ];

    let raw: string;
    try {
      raw = await this.llm.run(() =>
        this.ai.chat(messages, { model: settings.model, timeoutMs: settings.llmTimeoutS * 1000 }),
      );
    } catch (err) {
      const reason = err instanceof BusyError ? 'el modelo está ocupado' : (err as Error).message;
      this.logger.warn(`Leia usa el texto de respaldo: ${reason}`);
      return fallback(reason);
    }

    const answer = tidy(raw);
    // Las cifras las pone el código: si el modelo dijo algún número que no viene de los datos, del conocimiento o de lo
    // que dijo la persona, no se confía en esa respuesta.
    const allowed = [
      ...factLines(facts),
      ...chunks.map((c: KnowledgeChunk) => c.content),
      ...history.filter((m) => m.role === 'caller').map((m) => m.text),
      text,
    ].join('\n');
    const bad = ungroundedNumbers(answer, allowed);
    if (bad.length) return fallback(`el modelo mencionó cifras que no vienen de los datos (${bad.join(', ')})`);

    return { text: answer, source: 'llm', sources, latencyMs: Date.now() - started };
  }

  /** Probar a Leia sin una llamada. */
  async ask(text: string, campaignId?: string): Promise<{ reply: Reply; facts: Facts }> {
    this.assertServerEnabled();
    const settings = await this.settings.get();
    const facts = await this.sampleFacts(campaignId);
    const reply = await this.reply({ settings, facts, campaignId: campaignId ?? null, history: [], text });
    return { reply, facts };
  }

  // ------------------------------------------------------------------ voz

  async speak(text: string): Promise<SpeechResult> {
    this.assertServerEnabled();
    const settings = await this.settings.get();
    return this.tts.run(() =>
      this.speech.synthesize(text, { voice: settings.voice, timeoutMs: config.kokoroTimeoutSeconds * 1000 }),
    );
  }

  // ------------------------------------------------------------------ voz → texto

  /** Lo que se dice en un audio (micrófono). Vacío si no se entendió nada. */
  async listen(audio: Buffer, mimeType: string): Promise<string> {
    this.assertServerEnabled();
    return this.stt.run(() =>
      this.recognizer.transcribe(audio, mimeType, {
        language: config.whisperLanguage,
        timeoutMs: config.whisperTimeoutSeconds * 1000,
      }),
    );
  }

  /**
   * Prueba de todo el camino de la voz: se genera un audio con la voz de la agente y se vuelve a convertir en texto.
   * Si las dos piezas funcionan, el texto que vuelve se parece al que salió.
   */
  async testVoiceChain() {
    this.assertServerEnabled();
    const phrase = 'Hola, esta es una prueba de voz.';
    const started = Date.now();
    try {
      const { audio, contentType } = await this.speak(phrase);
      const transcript = await this.listen(audio, contentType);
      const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '');
      const ok = norm(transcript).includes('prueba');
      return {
        ok,
        message: ok ? 'La voz se generó y se entendió bien' : 'La voz se generó, pero lo que se entendió no coincide',
        said: phrase,
        heard: transcript,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return { ok: false, message: (err as Error).message, said: phrase, heard: '', latencyMs: Date.now() - started };
    }
  }

  /** La persona habla por el micrófono: se transcribe y Leia responde como si lo hubiera escrito. */
  async voice(callId: string, audio: Buffer, mimeType: string) {
    await this.assertCallsEnabled();
    const text = (await this.listen(audio, mimeType)).trim();
    if (text.replace(/[^\p{L}\p{N}]/gu, '').length < 2) {
      throw new UnprocessableEntityException({ outcome: 'NO_SPEECH', message: 'No se entendió nada. Habla más cerca del micrófono e inténtalo de nuevo.' });
    }
    return { transcript: text, ...(await this.say(callId, text.slice(0, 500))) };
  }

  /** Estado resumido para las pantallas de quien llama (sin direcciones internas). */
  async publicStatus() {
    const s = await this.settings.get();
    return { ready: config.aiEnabled && s.enabled, name: s.name, speak: s.speak };
  }

  /** Un llamante solo puede usar a Leia en SU llamada; el administrador, en cualquiera. */
  async assertCallAccess(callId: string, user: AuthUser) {
    if (user.role === 'admin') return;
    if (user.role === 'agent') {
      // un agente ve lo que habló la persona con la agente IA solo si la llamada es suya (le suena o la ganó)
      const { rowCount } = await this.db.query(
        `SELECT 1 FROM calls c WHERE c.id = $1
            AND (c.winner_agent_id = $2 OR EXISTS (SELECT 1 FROM call_attempts a WHERE a.call_id = c.id AND a.agent_id = $2))`,
        [callId, user.agentId],
      );
      if (!rowCount) throw new ForbiddenException('No tienes permiso para esta acción');
      return;
    }
    const { rows } = await this.db.query('SELECT caller_id AS c FROM calls WHERE id = $1', [callId]);
    if (!rows[0] || rows[0].c !== user.callerId) throw new NotFoundException('La llamada no existe');
  }

  /** Para convertir texto en voz, un llamante necesita estar en una llamada con Leia. */
  async assertMaySpeak(user: AuthUser) {
    if (user.role === 'admin') return;
    // con Leia, o recién pasada a los agentes (para que se le oiga el «te comunico con un agente»)
    const { rowCount } = await this.db.query(
      `SELECT 1 FROM calls WHERE caller_id = $1 AND handled_by_ai AND status IN ('WITH_AI', 'RECEIVED', 'QUEUED', 'RINGING')`,
      [user.callerId],
    );
    if (!rowCount) throw new ForbiddenException('No tienes una llamada con la agente IA');
  }

  // ------------------------------------------------------------------ llamada con Leia

  /** Pasa una llamada que suena o espera en cola a Leia y le da el saludo. */
  async start(callId: string) {
    const settings = await this.assertCallsEnabled();

    // Sin audio bidireccional con un proveedor real todavía: Leia atiende llamadas simuladas.
    const active = await this.providers.runtimeActive();
    if (active.type.type !== 'simulated') {
      throw new ConflictException({
        outcome: 'AI_NEEDS_SIMULATED',
        message: 'Leia solo atiende llamadas simuladas: con un proveedor real todavía no hay audio de ida y vuelta.',
      });
    }

    const call = unwrap(await this.distribution.assignToAi(callId));
    const facts = await this.facts(callId);
    const text = applyTemplate(settings.greeting, {
      name: settings.name,
      campaign: facts.campaign,
      product: facts.product,
    });
    const message = await this.addMessage(callId, 'agent', text, 'greeting');
    return { call, messages: [message], facts, settings: { name: settings.name, speak: settings.speak } };
  }

  /** La persona dice algo; Leia responde. */
  async say(callId: string, text: string) {
    const settings = await this.assertCallsEnabled();
    const { rows } = await this.db.query(`SELECT status, campaign_id AS "campaignId" FROM calls WHERE id = $1`, [callId]);
    if (!rows[0]) throw new NotFoundException('La llamada no existe');
    if (rows[0].status !== 'WITH_AI') {
      throw new ConflictException({ outcome: 'NOT_WITH_AI', message: `Esta llamada no está con ${settings.name}` });
    }

    const history = (await this.transcript(callId)).map((m) => ({ role: m.role, text: m.text }));
    const caller = await this.addMessage(callId, 'caller', text.trim(), null);
    // si pide hablar con una persona, no hace falta el modelo: la llamada vuelve a los agentes
    // (o si dice «sí» a que Leia le ofreció comunicarlo con una persona)
    const lastAgent = [...history].reverse().find((m) => m.role === 'agent');
    if (wantsHuman(text) || (lastAgent && offersHandover(lastAgent.text) && isYes(text))) {
      return { caller, ...(await this.transfer(callId)) };
    }
    const facts = await this.facts(callId);
    const reply = await this.reply({ settings, facts, campaignId: rows[0].campaignId, history, text: text.trim() });
    // El modelo no puede pasar la llamada: si dice que lo está haciendo («te estoy comunicando con un agente») sin que la
    // persona lo haya pedido, no se le deja prometer algo que no ocurre; se convierte en una pregunta y, si dice «sí», se pasa.
    if (reply.source === 'llm' && promisesHandover(reply.text)) {
      reply.text = OFFER_HUMAN_TEXT;
      reply.reason = 'el modelo prometió pasar la llamada sin que se lo pidieran: se convirtió en una pregunta';
    }
    const answer = await this.addMessage(callId, 'agent', reply.text, reply.source, {
      reason: reply.reason,
      sources: reply.sources,
      latencyMs: reply.latencyMs,
    });
    return { caller, reply: answer, facts, transferred: false, call: null };
  }

  /**
   * Pasa la llamada de Leia a los agentes: vuelve a sonar a todos los elegibles (o espera en cola si están ocupados) y,
   * cuando uno acepta, hablan directo con la persona. Si no hay ningún agente conectado para esa campaña y producto,
   * no se suelta la llamada: Leia lo dice y sigue atendiendo.
   */
  async transfer(callId: string) {
    const facts = await this.facts(callId);
    if (facts.agentsAvailable + facts.agentsBusy === 0) {
      const reply = await this.addMessage(callId, 'agent', NO_HUMANS_TEXT, 'fallback', { reason: 'no hay agentes conectados' });
      return { reply, facts, transferred: false, call: null };
    }
    const reply = await this.addMessage(callId, 'agent', TRANSFER_TEXT, 'transfer');
    const call = unwrap(await this.distribution.transferFromAi(callId));
    return { reply, facts, transferred: true, call };
  }

  async transcript(callId: string): Promise<AiMessage[]> {
    const { rows } = await this.db.query(
      'SELECT id, role, text, source, detail, at FROM ai_messages WHERE call_id = $1 ORDER BY id',
      [callId],
    );
    return rows;
  }

  private async addMessage(callId: string, role: 'caller' | 'agent', text: string, source: string | null, detail: object = {}) {
    const { rows } = await this.db.query(
      `INSERT INTO ai_messages (call_id, role, text, source, detail) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, role, text, source, detail, at`,
      [callId, role, text, source, JSON.stringify(detail)],
    );
    return rows[0] as AiMessage;
  }

  // ------------------------------------------------------------------ estado

  load() {
    return { llm: this.llm.load, tts: this.tts.load };
  }
}
