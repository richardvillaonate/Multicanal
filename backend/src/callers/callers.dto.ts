import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const PHONE = /^\+[1-9][0-9]{7,14}$/;
const PHONE_MSG = 'El teléfono debe estar en formato internacional, por ejemplo +13055550100';
const USERNAME = /^[a-z0-9._-]{3,40}$/;
const USERNAME_MSG = 'El usuario debe tener entre 3 y 40 caracteres: minúsculas, números, punto, guion o guion bajo';

export class CreateCallerDto {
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

  /** Número desde el que «llama» (aparece como origen de la llamada). Si se omite, se genera uno. */
  @IsOptional()
  @Matches(PHONE, { message: PHONE_MSG })
  phone?: string;
}

export class UpdateCallerDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @Matches(USERNAME, { message: USERNAME_MSG })
  username?: string;

  @IsOptional()
  @IsString()
  @MinLength(6, { message: 'La contraseña debe tener al menos 6 caracteres' })
  @MaxLength(100)
  password?: string;

  @IsOptional()
  @Matches(PHONE, { message: PHONE_MSG })
  phone?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/** La persona que llama inicia una llamada. */
export class PlaceCallDto {
  @IsString()
  @IsNotEmpty()
  campaignId: string;

  @IsString()
  @IsNotEmpty()
  product: string;

  /** Pasar la llamada directo a la agente IA en lugar de sonarle a los agentes. */
  @IsOptional()
  @IsBoolean()
  withAi?: boolean;
}

export class CallerHangupDto {
  @IsOptional()
  @IsIn(['prospect'])
  by?: 'prospect';
}
