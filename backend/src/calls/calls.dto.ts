import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

/** Lo que enviaría el proveedor telefónico cuando entra una llamada. */
export class InboundCallDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  providerCallId: string;

  @Matches(/^\+?[0-9]{7,15}$/, { message: 'from debe ser un número de teléfono' })
  from: string;

  @IsString()
  @IsNotEmpty()
  campaignId: string;

  @IsString()
  @IsNotEmpty()
  product: string;

  /** Tiempo que el proveedor (simulado) tardó en conectar la llamada. */
  @IsOptional()
  @IsInt()
  @Min(0)
  providerConnectMs?: number;
}

export class AgentActionDto {
  /** El administrador indica en nombre de qué agente actúa; un agente usa siempre el suyo. */
  @IsOptional()
  @IsUUID()
  agentId?: string;
}

export class HangupDto {
  @IsOptional()
  @IsIn(['prospect', 'agent'])
  by?: 'prospect' | 'agent';
}
