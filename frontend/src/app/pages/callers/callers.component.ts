import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import { Caller } from '../../core/models';

type Drawer = { mode: 'create' } | { mode: 'edit'; caller: Caller };

@Component({
  selector: 'app-callers',
  imports: [IconComponent],
  templateUrl: './callers.component.html',
  styleUrl: './callers.component.css',
})
export class CallersComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;

  readonly callers = signal<Caller[]>([]);
  readonly query = signal('');
  readonly visible = computed(() => {
    const q = this.query().trim().toLowerCase();
    return this.callers().filter((c) => !q || c.name.toLowerCase().includes(q) || c.username.includes(q) || (c.phone ?? '').includes(q));
  });
  readonly notice = signal<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  readonly drawer = signal<Drawer | null>(null);
  readonly name = signal('');
  readonly username = signal('');
  readonly password = signal('');
  readonly phone = signal('');
  readonly active = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly deleting = signal<Caller | null>(null);

  ngOnInit() {
    this.load();
    this.poll = setInterval(() => this.load(), 5000); // quién está en llamada cambia solo
  }

  ngOnDestroy() {
    if (this.poll) clearInterval(this.poll);
  }

  load() {
    this.api.callers().subscribe((c) => this.callers.set(c));
  }

  onQuery(e: Event) {
    this.query.set((e.target as HTMLInputElement).value);
  }

  openCreate() {
    this.name.set('');
    this.username.set('');
    this.password.set('123456');
    this.phone.set('');
    this.active.set(true);
    this.error.set('');
    this.drawer.set({ mode: 'create' });
  }

  openEdit(c: Caller) {
    this.name.set(c.name);
    this.username.set(c.username);
    this.password.set('');
    this.phone.set(c.phone ?? '');
    this.active.set(c.active);
    this.error.set('');
    this.drawer.set({ mode: 'edit', caller: c });
  }

  close() {
    this.drawer.set(null);
  }

  field(setter: (v: string) => void, e: Event) {
    setter((e.target as HTMLInputElement).value);
  }

  get canSave(): boolean {
    const d = this.drawer();
    if (!d || this.saving()) return false;
    const base = !!this.name().trim() && !!this.username().trim();
    return d.mode === 'create' ? base && this.password().length >= 6 : base && (!this.password() || this.password().length >= 6);
  }

  save() {
    const d = this.drawer();
    if (!d || !this.canSave) return;
    this.saving.set(true);
    this.error.set('');
    const phone = this.phone().trim();
    const request =
      d.mode === 'create'
        ? this.api.createCaller({ name: this.name().trim(), username: this.username().trim().toLowerCase(), password: this.password(), ...(phone ? { phone } : {}) })
        : this.api.updateCaller(d.caller.id, {
            name: this.name().trim(),
            username: this.username().trim().toLowerCase(),
            ...(this.password() ? { password: this.password() } : {}),
            ...(phone ? { phone } : {}),
          });
    request.subscribe({
      next: (c) => {
        this.saving.set(false);
        this.drawer.set(null);
        this.flash('ok', d.mode === 'create' ? `«${c.name}» creado. Entra por /llamante/login con su usuario y contraseña.` : `«${c.name}» actualizado.`);
        this.load();
      },
      error: (err) => {
        this.saving.set(false);
        const m = err.error?.message;
        this.error.set(Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo guardar'));
      },
    });
  }

  toggle(c: Caller) {
    this.api.updateCaller(c.id, { active: !c.active }).subscribe({
      next: () => {
        this.flash('ok', c.active ? `«${c.name}» desactivado: su sesión se cerró y su llamada, si tenía una, se colgó.` : `«${c.name}» activado.`);
        this.load();
      },
      error: (err) => this.flash('bad', err.error?.message ?? 'No se pudo cambiar'),
    });
  }

  confirmDelete() {
    const c = this.deleting();
    if (!c) return;
    this.api.deleteCaller(c.id).subscribe({
      next: () => {
        this.deleting.set(null);
        this.flash('ok', `«${c.name}» eliminado. Sus llamadas quedan en el historial.`);
        this.load();
      },
      error: (err) => {
        this.deleting.set(null);
        this.flash('bad', err.error?.message ?? 'No se pudo eliminar');
      },
    });
  }

  private flash(kind: 'ok' | 'bad', text: string) {
    clearTimeout(this.noticeTimer);
    this.notice.set({ kind, text });
    this.noticeTimer = setTimeout(() => this.notice.set(null), 6000);
  }
}
