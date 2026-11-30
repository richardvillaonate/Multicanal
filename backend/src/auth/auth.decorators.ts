import { ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import { AuthUser, Role } from './auth.types';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';

/** Endpoint sin sesión (login, salud). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Roles que pueden usar el endpoint. Si no se indica, es solo para el administrador. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);
