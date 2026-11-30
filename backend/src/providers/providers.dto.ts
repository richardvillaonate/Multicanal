import { IsBoolean, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateProviderDto {
  /** Tipo de proveedor: simulated, twilio, telnyx… */
  @IsString()
  @IsNotEmpty()
  type: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  /** Parte de la URL de sus webhooks (/api/webhooks/<slug>/voice). No se puede cambiar después. */
  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, {
    message: 'El identificador debe tener entre 3 y 40 caracteres: minúsculas, números y guiones',
  })
  slug?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateProviderDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  /** Solo los campos que cambian. Un secreto vacío se interpreta como «dejar el que ya está». */
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class ActivateProviderDto {
  /** Confirma el cambio aunque haya llamadas en curso. */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
