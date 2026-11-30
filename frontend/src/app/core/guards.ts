import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export const adminGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.admin() ? true : inject(Router).createUrlTree(['/admin/login']);
};

export const agentGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.agent() ? true : inject(Router).createUrlTree(['/agente/login']);
};

export const callerGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.caller() ? true : inject(Router).createUrlTree(['/llamante/login']);
};
