import {
  Body,
  CanActivate,
  Controller,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { config } from '../config';
import { BurstDto, LatencyDto, RaceDto } from './simulator.dto';
import { SimulatorService } from './simulator.service';

/** Con SIMULATOR_ENABLED=false (por defecto en producción) estas rutas no existen. */
@Injectable()
class SimulatorEnabled implements CanActivate {
  canActivate() {
    if (!config.simulatorEnabled) throw new NotFoundException();
    return true;
  }
}

/** Solo administrador (por defecto de todo el sistema). */
@UseGuards(SimulatorEnabled)
@Controller('simulator')
export class SimulatorController {
  constructor(private readonly simulator: SimulatorService) {}

  @Post('race')
  @HttpCode(200)
  race(@Body() dto: RaceDto) {
    return this.simulator.race(dto);
  }

  @Post('burst')
  @HttpCode(200)
  burst(@Body() dto: BurstDto) {
    return this.simulator.burst(dto);
  }

  @Put('agents/:id/latency')
  latency(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LatencyDto) {
    return this.simulator.setLatency(id, dto.ms);
  }
}
