import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AuthUser } from '../auth/auth.types';
import { CallbackActorDto, CompleteCallbackDto } from './callbacks.dto';
import { CallbacksService } from './callbacks.service';

/** Devoluciones de llamada: el administrador las ve todas; un agente, las que puede tomar y las suyas. */
@Controller('callbacks')
export class CallbacksController {
  constructor(private readonly callbacks: CallbacksService) {}

  /** Un agente actúa siempre como él mismo; el administrador debe decir como cuál. */
  private actor(user: AuthUser, bodyAgentId?: string): string {
    if (user.role === 'agent') {
      if (bodyAgentId && bodyAgentId !== user.agentId) throw new ForbiddenException('No puedes actuar en nombre de otro agente');
      return user.agentId!;
    }
    if (!bodyAgentId) throw new BadRequestException('Falta agentId');
    return bodyAgentId;
  }

  @Get()
  @Roles('admin', 'agent')
  list(@CurrentUser() user: AuthUser) {
    return this.callbacks.list(user.role === 'agent' ? user.agentId : undefined);
  }

  @Post(':id/claim')
  @Roles('admin', 'agent')
  @HttpCode(200)
  claim(@Param('id', ParseUUIDPipe) id: string, @Body() body: CallbackActorDto, @CurrentUser() user: AuthUser) {
    return this.callbacks.claim(id, this.actor(user, body.agentId));
  }

  @Post(':id/release')
  @Roles('admin', 'agent')
  @HttpCode(200)
  release(@Param('id', ParseUUIDPipe) id: string, @Body() body: CallbackActorDto, @CurrentUser() user: AuthUser) {
    return this.callbacks.release(id, this.actor(user, body.agentId));
  }

  @Post(':id/complete')
  @Roles('admin', 'agent')
  @HttpCode(200)
  complete(@Param('id', ParseUUIDPipe) id: string, @Body() body: CompleteCallbackDto, @CurrentUser() user: AuthUser) {
    return this.callbacks.complete(id, this.actor(user, body.agentId), body.outcome);
  }
}
