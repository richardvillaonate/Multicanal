import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Quita espacios al principio y al final antes de validar. */
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class UpdateAiSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name?: string;

  @IsOptional()
  @IsBoolean()
  speak?: boolean;

  @IsOptional()
  @trim()
  @IsString()
  @Matches(/^[A-Za-z0-9_]{0,60}$/, { message: 'La voz solo puede tener letras, números y guion bajo (ej. ef_dora)' })
  voice?: string;

  @IsOptional()
  @trim()
  @IsString()
  @Matches(/^[\w.:/-]{0,100}$/, { message: 'El modelo no es válido (ej. gemma3:4b)' })
  model?: string;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(600)
  llmTimeoutS?: number;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  greeting?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  fallbackText?: string;
}

export class CreateDocumentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  content: string;

  /** Si se indica, solo se usa en llamadas de esa campaña; vacío = todas. */
  @IsOptional()
  @IsString()
  campaignId?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Nombre del archivo del que se tomó el texto, si se cargó uno. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sourceName?: string;
}

export class UpdateDocumentDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  content?: string;

  /** Cadena vacía = todas las campañas. */
  @IsOptional()
  @IsString()
  campaignId?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class AskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  text: string;

  @IsOptional()
  @IsString()
  campaignId?: string;
}

export class SpeechDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(800)
  text: string;
}

export class CallerSaysDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  text: string;
}
