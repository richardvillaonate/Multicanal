import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AuthUser } from '../auth/auth.types';
import { BulkAgentsDto, CreateAgentDto, UpdateAgentDto } from './agents.dto';
import { AgentsService } from './agents.service';

/** Un agente solo puede ver y tocar lo suyo. */
function assertSelf(user: AuthUser, id: string) {
  if (user.role === 'agent' && user.agentId !== id) {
    throw new ForbiddenException('No tienes permiso para esta acción');
  }
}

@Controller('agents')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  list() {
    return this.agents.list();
  }

  @Post()
  create(@Body() dto: CreateAgentDto) {
    return this.agents.create(dto);
  }

  /** Una acción sobre varios agentes: eliminar, activar o desactivar. */
  @Post('bulk')
  @HttpCode(200)
  bulk(@Body() dto: BulkAgentsDto) {
    return this.agents.bulk(dto.ids, dto.action);
  }

  @Get(':id')
  @Roles('admin', 'agent')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    assertSelf(user, id);
    return this.agents.get(id);
  }

  @Patch(':id')
  @Roles('admin', 'agent')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAgentDto,
    @CurrentUser() user: AuthUser,
  ) {
    assertSelf(user, id);
    if (user.role === 'agent') {
      // el agente solo cambia su propio estado
      const { status } = dto;
      return this.agents.update(id, { status });
    }
    return this.agents.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.agents.remove(id);
  }

  @Get(':id/ringing')
  @Roles('admin', 'agent')
  ringing(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    assertSelf(user, id);
    return this.agents.ringing(id);
  }
}
