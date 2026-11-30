import { Injectable, inject } from '@angular/core';
import { Socket, io } from 'socket.io-client';
import { AuthService } from './auth.service';
import { Role } from './models';

@Injectable({ providedIn: 'root' })
export class SocketService {
  private readonly auth = inject(AuthService);

  /** Conecta con el token de la sesión de ese rol. Si el servidor lo rechaza, cierra la sesión. */
  connect(role: Role): Socket {
    const socket = io({ auth: { token: this.auth.token(role) }, transports: ['websocket'] });
    socket.on('error:auth', (e?: { message?: string }) => this.auth.logout(role, true, e?.message ?? 'Tu sesión ya no es válida. Ingresa de nuevo.'));
    return socket;
  }
}
