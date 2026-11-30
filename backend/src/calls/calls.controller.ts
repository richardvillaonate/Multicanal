import {
  BadRequestException,
  Body,
  ForbiddenException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AuthUser } from '../auth/auth.types';
import { Db } from '../db/db.service';
import { AgentActionDto, HangupDto, InboundCallDto } from './calls.dto';
import { CallsService } from './calls.service';
import { DistributionService, FailureCode, Outcome } from './distribution.service';

const MESSAGES: Record<FailureCode, string> = {
  CALL_NOT_FOUND: 'La llamada no existe',
  AGENT_NOT_FOUND: 'El agente no existe',
  ALREADY_TAKEN: 'La llamada ya fue tomada por otro agente',
  CALL_ENDED: 'La llamada ya terminó',
  AGENT_NOT_AVAILABLE: 'El agente no está disponible',
  NOT_RINGING: 'La llamada no estaba sonando para este agente',
  NOT_ASSIGNED: 'La llamada todavía no tiene agente asignado',
  NOT_WITH_AI: 'La llamada no está con la agente IA',
};

export function unwrap(outcome: Outcome) {
  if (outcome.ok) return outcome.call;
  const notFound = outcome.code === 'CALL_NOT_FOUND' || outcome.code === 'AGENT_NOT_FOUND';
  throw new HttpException(
    { outcome: outcome.code, message: MESSAGES[outcome.code] },
    notFound ? 404 : 409,
  );
}

@Controller('calls')
export class CallsController {
  constructor(
    private readonly calls: CallsService,
    private readonly distribution: DistributionService,
    private readonly db: Db,
  ) {}

  /** Un agente actúa siempre como él mismo; el administrador debe decir como cuál. */
  private actingAgent(user: AuthUser, bodyAgentId?: string): string {
    if (user.role === 'agent') {
      if (bodyAgentId && bodyAgentId !== user.agentId) {
        throw new ForbiddenException('No puedes actuar en nombre de otro agente');
      }
      return user.agentId!;
    }
    if (!bodyAgentId) throw new BadRequestException('Falta agentId');
    return bodyAgentId;
  }

  /** Webhook del proveedor: llamada nueva (201) o reenvío de una ya conocida (200). */
  @Post('inbound')
  async inbound(@Body() dto: InboundCallDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.calls.inbound(dto);
    res.status(result.duplicate ? 200 : 201);
    return result;
  }

  @Get()
  list(@Query('limit') limit?: string) {
    return this.calls.list(limit ? Number(limit) : undefined);
  }

  @Get(':id')
  @Roles('admin', 'agent')
  async detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    if (user.role === 'agent') {
      const { rowCount } = await this.db.query(
        'SELECT 1 FROM call_attempts WHERE call_id = $1 AND agent_id = $2',
        [id, user.agentId],
      );
      if (!rowCount) throw new ForbiddenException('No tienes permiso para esta acción');
      const { call } = await this.calls.detail(id);
      return { call, attempts: [], events: [] }; // el agente no ve a los demás ni la bitácora interna
    }
    return this.calls.detail(id);
  }

  @Post(':id/accept')
  @Roles('admin', 'agent')
  @HttpCode(200)
  async accept(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AgentActionDto,
    @CurrentUser() user: AuthUser,
  ) {
    const call = unwrap(await this.distribution.accept(id, this.actingAgent(user, body.agentId)));
    return { outcome: 'ASSIGNED', call };
  }

  @Post(':id/reject')
  @Roles('admin', 'agent')
  @HttpCode(200)
  async reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AgentActionDto,
    @CurrentUser() user: AuthUser,
  ) {
    const call = unwrap(await this.distribution.reject(id, this.actingAgent(user, body.agentId)));
    return { outcome: 'REJECTED', call };
  }

  @Post(':id/hangup')
  @Roles('admin', 'agent')
  @HttpCode(200)
  async hangup(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: HangupDto,
    @CurrentUser() user: AuthUser,
  ) {
    let by = body.by;
    if (user.role === 'agent') {
      const { rows } = await this.db.query('SELECT winner_agent_id AS w FROM calls WHERE id = $1', [id]);
      if (rows[0]?.w !== user.agentId) throw new ForbiddenException('Esa llamada no es tuya');
      by = 'agent';
    }
    if (!by) throw new BadRequestException('Falta by');
    const call = unwrap(await this.distribution.hangup(id, by));
    return { outcome: call.status, call };
  }
}
