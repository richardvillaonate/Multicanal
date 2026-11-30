import { IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';

class Target {
  @IsString()
  @IsNotEmpty()
  campaignId: string;

  @IsString()
  @IsNotEmpty()
  product: string;
}

export class RaceDto extends Target {
  /** Cuántos agentes aceptan a la vez (por defecto 3; como máximo los que estén sonando). */
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(50)
  racers?: number;
}

export class BurstDto extends Target {
  @IsInt()
  @Min(1)
  @Max(1000)
  count: number;
}

export class LatencyDto {
  @IsInt()
  @Min(0)
  @Max(5000)
  ms: number;
}
