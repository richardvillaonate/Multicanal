import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { Role } from '../../core/models';

@Component({
  selector: 'app-login',
  imports: [RouterLink],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly role: Role = inject(ActivatedRoute).snapshot.data['role'];
  readonly username = signal('');
  readonly password = signal('');
  readonly error = signal('');
  /** Motivo por el que se llegó aquí (por ejemplo, «tu usuario fue desactivado»). */
  readonly info = signal(inject(AuthService).takeNotice() ?? '');
  readonly loading = signal(false);

  constructor() {
    // si ya hay sesión de este rol, se va directo a su pantalla
    if (this.auth.session(this.role)) void this.router.navigateByUrl(this.home());
  }

  private home() {
    return this.role === 'admin' ? '/admin/monitoreo' : this.role === 'caller' ? '/llamante/consola' : '/agente/consola';
  }

  onUsername(e: Event) {
    this.username.set((e.target as HTMLInputElement).value);
  }

  onPassword(e: Event) {
    this.password.set((e.target as HTMLInputElement).value);
  }

  submit(e: Event) {
    e.preventDefault();
    if (this.loading()) return;
    this.error.set('');
    this.loading.set(true);
    this.auth.login(this.role, this.username().trim(), this.password()).subscribe({
      next: () => {
        this.loading.set(false);
        void this.router.navigateByUrl(this.home());
      },
      error: (err) => {
        this.loading.set(false);
        this.error.set(
          err.error?.message ?? (err.status === 401 ? 'Usuario o contraseña incorrectos' : 'No se pudo iniciar sesión'),
        );
      },
    });
  }
}
