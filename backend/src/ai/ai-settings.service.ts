import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { Db } from '../db/db.service';
import { DEFAULTS } from './leia.prompt';

export interface EffectiveAiSettings {
  enabled: boolean;
  name: string;
  speak: boolean;
  voice: string;
  model: string;
  llmTimeoutS: number;
  greeting: string;
  instructions: string;
  fallbackText: string;
}

export interface AiSettingsPatch {
  enabled?: boolean;
  name?: string;
  speak?: boolean;
  voice?: string;
  model?: string;
  llmTimeoutS?: number;
  greeting?: string;
  instructions?: string;
  fallbackText?: string;
}

/**
 * Ajustes de Leia que se editan desde el administrador. Lo que se deja vacío usa el valor por defecto
 * (el de las variables de entorno para el modelo y la voz). Las direcciones de Ollama y Kokoro NO se editan aquí:
 * son infraestructura y salen del entorno.
 */
@Injectable()
export class AiSettingsService {
  constructor(private readonly db: Db) {}

  defaults() {
    return {
      voice: config.kokoroVoice,
      model: config.ollamaModel,
      llmTimeoutS: config.ollamaTimeoutSeconds,
      ...DEFAULTS,
    };
  }

  async get(): Promise<EffectiveAiSettings> {
    await this.db.query('INSERT INTO ai_settings (id) VALUES (1) ON CONFLICT DO NOTHING');
    const { rows } = await this.db.query('SELECT * FROM ai_settings WHERE id = 1');
    const r = rows[0];
    const d = this.defaults();
    return {
      enabled: r.enabled,
      name: r.name,
      speak: r.speak,
      voice: r.voice || d.voice,
      model: r.model || d.model,
      llmTimeoutS: r.llm_timeout_s || d.llmTimeoutS,
      greeting: r.greeting || d.greeting,
      instructions: r.instructions ?? d.instructions,
      fallbackText: r.fallback_text || d.fallbackText,
    };
  }

  async update(patch: AiSettingsPatch): Promise<EffectiveAiSettings> {
    await this.get(); // asegura que exista la fila
    // un texto vacío significa «volver al valor por defecto»
    const blank = (v: string | undefined) => (v === undefined ? undefined : v.trim() === '' ? null : v.trim());
    await this.db.query(
      `UPDATE ai_settings SET
         enabled       = COALESCE($1, enabled),
         name          = COALESCE($2, name),
         speak         = COALESCE($3, speak),
         voice         = CASE WHEN $4::boolean THEN $5 ELSE voice END,
         model         = CASE WHEN $6::boolean THEN $7 ELSE model END,
         llm_timeout_s = CASE WHEN $8::boolean THEN $9 ELSE llm_timeout_s END,
         greeting      = CASE WHEN $10::boolean THEN $11 ELSE greeting END,
         instructions  = CASE WHEN $12::boolean THEN $13 ELSE instructions END,
         fallback_text = CASE WHEN $14::boolean THEN $15 ELSE fallback_text END,
         updated_at    = clock_timestamp()
       WHERE id = 1`,
      [
        patch.enabled ?? null,
        patch.name?.trim() || null,
        patch.speak ?? null,
        patch.voice !== undefined, blank(patch.voice) ?? null,
        patch.model !== undefined, blank(patch.model) ?? null,
        patch.llmTimeoutS !== undefined, patch.llmTimeoutS ?? null,
        patch.greeting !== undefined, blank(patch.greeting) ?? null,
        patch.instructions !== undefined, blank(patch.instructions) ?? null,
        patch.fallbackText !== undefined, blank(patch.fallbackText) ?? null,
      ],
    );
    return this.get();
  }
}
