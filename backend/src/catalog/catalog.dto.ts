import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const CODE = /^[A-Z0-9][A-Z0-9_-]{1,38}$/;
const CODE_MSG = 'El código debe tener entre 2 y 39 caracteres: MAYÚSCULAS, números, guion o guion bajo (ej. AUTO-FL)';

export class CreateCatalogItemDto {
  /** Código estable (no cambia después): lo usan los agentes, las llamadas y los números publicados. */
  @Matches(CODE, { message: CODE_MSG })
  id: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateCatalogItemDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
