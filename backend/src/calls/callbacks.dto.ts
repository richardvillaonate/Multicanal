import { IsIn, IsOptional, IsUUID } from 'class-validator';

export const CALLBACK_OUTCOMES = [
  'CONTACTED_INTERESTED',
  'CONTACTED_NOT_INTERESTED',
  'NO_ANSWER',
  'WRONG_NUMBER',
  'DO_NOT_CONTACT',
] as const;

export class CallbackActorDto {
  /** El administrador indica en nombre de qué agente actúa; un agente usa siempre el suyo. */
  @IsOptional()
  @IsUUID()
  agentId?: string;
}

export class CompleteCallbackDto extends CallbackActorDto {
  @IsIn(CALLBACK_OUTCOMES)
  outcome: (typeof CALLBACK_OUTCOMES)[number];
}
