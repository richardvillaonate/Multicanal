import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AGENT_STATUSES } from '../constants';

const PHONE = /^\+[1-9][0-9]{7,14}$/;
const PHONE_MSG = 'El teléfono debe estar en formato internacional, por ejemplo +13055550100';
const USERNAME = /^[a-z0-9._-]{3,40}$/;
const USERNAME_MSG = 'El usuario debe tener entre 3 y 40 caracteres: minúsculas, números, punto, guion o guion bajo';

export class CreateAgentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @Matches(USERNAME, { message: USERNAME_MSG })
  username: string;

  @IsString()
  @MinLength(6, { message: 'La contraseña debe tener al menos 6 caracteres' })
  @MaxLength(100)
  password: string;

  /** A este número se conecta la llamada cuando el agente la gana (con un proveedor real). */
  @IsOptional()
  @Matches(PHONE, { message: PHONE_MSG })
  phone?: string;

  @IsOptional()
  @IsIn(AGENT_STATUSES)
  status?: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  campaigns?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  products?: string[];
}

export class UpdateAgentDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  /** Cambiar el usuario con el que entra (solo administrador). */
  @IsOptional()
  @Matches(USERNAME, { message: USERNAME_MSG })
  username?: string;

  /** Restablecer la contraseña (solo administrador). */
  @IsOptional()
  @IsString()
  @MinLength(6, { message: 'La contraseña debe tener al menos 6 caracteres' })
  @MaxLength(100)
  password?: string;

  @IsOptional()
  @Matches(PHONE, { message: PHONE_MSG })
  phone?: string;

  @IsOptional()
  @IsIn(AGENT_STATUSES)
  status?: string;

  /** Activar o desactivar al agente (solo administrador). */
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  campaigns?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  products?: string[];
}

export class BulkAgentsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];

  @IsIn(['delete', 'enable', 'disable'])
  action: 'delete' | 'enable' | 'disable';
}
