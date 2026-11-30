import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AgentActiveCache } from './agent-active.cache';
import { AuthService } from './auth.service';
import { IS_PUBLIC, ROLES } from './auth.decorators';
import { Role } from './auth.types';

/** Seguro por defecto: todo exige sesión y, salvo que se diga otra cosa, rol de administrador. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly activeAgents: AgentActiveCache,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true; // el WebSocket valida su propio token al conectar

    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers['authorization'] ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const user = token ? this.auth.verify(token) : null;
    if (!user) throw new UnauthorizedException('Inicia sesión para continuar');

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets) ?? ['admin'];
    if (!roles.includes(user.role)) throw new ForbiddenException('No tienes permiso para esta acción');

    // si el administrador desactivó o eliminó al agente, su sesión deja de servir
    if (user.role === 'agent' && !(user.agentId && (await this.activeAgents.isActive(user.agentId)))) {
      throw new UnauthorizedException('Tu usuario está desactivado o ya no existe');
    }

    if (user.role === 'caller' && !(user.callerId && (await this.activeAgents.isCallerActive(user.callerId)))) {
      throw new UnauthorizedException('Tu usuario está desactivado o ya no existe');
    }

    req.user = user;
    return true;
  }
}
