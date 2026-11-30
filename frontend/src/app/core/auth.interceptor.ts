import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { Role } from './models';

/** /admin usa la sesión de administrador, /llamante la del llamante; el resto, la del agente. */
const roleForCurrentPage = (): Role =>
  location.pathname.startsWith('/admin') ? 'admin' : location.pathname.startsWith('/llamante') ? 'caller' : 'agent';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  if (!req.url.startsWith('/api') || req.url.includes('/auth/')) return next(req);

  const role = roleForCurrentPage();
  const token = auth.token(role);
  const authed = token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;

  return next(authed).pipe(
    catchError((err) => {
      // la sesión venció, no es válida o el administrador desactivó al agente: se sale diciendo por qué
      if (err.status === 401) auth.logout(role, true, err.error?.message ?? 'Tu sesión venció. Ingresa de nuevo.');
      return throwError(() => err);
    }),
  );
};
