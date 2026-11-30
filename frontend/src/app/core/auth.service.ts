import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { tap } from 'rxjs';
import { ApiService } from './api.service';
import { Role, Session } from './models';

const KEY = (role: Role) => `mc_session_${role}`;
const NOTICE_KEY = 'mc_login_notice';

/**
 * La sesión vive en sessionStorage: cada pestaña tiene la suya. Así puedes tener
 * varias pestañas con agentes distintos (y una de administrador) a la vez.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);

  readonly admin = signal<Session | null>(this.read('admin'));
  readonly agent = signal<Session | null>(this.read('agent'));
  readonly caller = signal<Session | null>(this.read('caller'));

  private store(role: Role) {
    return role === 'admin' ? this.admin : role === 'agent' ? this.agent : this.caller;
  }

  private read(role: Role): Session | null {
    try {
      const raw = sessionStorage.getItem(KEY(role));
      return raw ? (JSON.parse(raw) as Session) : null;
    } catch {
      return null;
    }
  }

  session(role: Role): Session | null {
    return this.store(role)();
  }

  token(role: Role): string | null {
    return this.session(role)?.token ?? null;
  }

  login(role: Role, username: string, password: string) {
    return this.api.login(role, username, password).pipe(
      tap((s) => {
        sessionStorage.setItem(KEY(role), JSON.stringify(s));
        this.store(role).set(s);
      }),
    );
  }

  /** Mensaje que se muestra en la pantalla de ingreso tras una salida forzada (usuario desactivado, sesión vencida…). */
  takeNotice(): string | null {
    try {
      const text = sessionStorage.getItem(NOTICE_KEY);
      sessionStorage.removeItem(NOTICE_KEY);
      return text;
    } catch {
      return null;
    }
  }

  logout(role: Role, redirect = true, reason?: string) {
    if (reason) {
      try {
        sessionStorage.setItem(NOTICE_KEY, reason);
      } catch {
        // sin almacenamiento: simplemente no se muestra el motivo
      }
    }
    sessionStorage.removeItem(KEY(role));
    this.store(role).set(null);
    if (redirect) void this.router.navigateByUrl(role === 'admin' ? '/admin/login' : role === 'agent' ? '/agente/login' : '/llamante/login');
  }
}
