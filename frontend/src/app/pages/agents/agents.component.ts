import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { forkJoin } from 'rxjs';
import { Socket } from 'socket.io-client';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import { AGENT_STATUSES, AGENT_STATUS_LABEL } from '../../core/labels';
import { Agent, AgentStatus, BulkResult, CatalogItem } from '../../core/models';
import { SocketService } from '../../core/socket.service';

const FIRST_NAMES = ['Ana', 'Luis', 'María', 'Carlos', 'Sofía', 'Jorge', 'Laura', 'Pedro', 'Camila', 'Andrés', 'Valentina', 'Diego', 'Daniela', 'Mateo', 'Paula', 'Felipe', 'Natalia', 'Sebastián', 'Carolina', 'Julián'];
const LAST_NAMES = ['Ruiz', 'Pérez', 'Gómez', 'Rojas', 'Torres', 'Díaz', 'Vargas', 'Castro', 'Moreno', 'Herrera', 'Ramírez', 'Suárez', 'Ortiz', 'Mendoza', 'Silva', 'Cruz', 'Navarro', 'Peña', 'Cardona', 'Molina'];

/** Contraseña que reciben todos los agentes generados automáticamente. */
const GENERATED_PASSWORD = '123456';

const slug = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '');

const pick = <T>(items: T[], min: number, max: number): T[] => {
  const n = min + Math.floor(Math.random() * (max - min + 1));
  return [...items].sort(() => Math.random() - 0.5).slice(0, Math.min(n, items.length));
};

type Filter = 'ALL' | AgentStatus | 'INACTIVE';
type Drawer = { mode: 'create' } | { mode: 'edit'; agent: Agent };

@Component({
  selector: 'app-agents',
  imports: [IconComponent],
  templateUrl: './agents.component.html',
  styleUrl: './agents.component.css',
})
export class AgentsComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly sockets = inject(SocketService);
  private socket?: Socket;

  readonly statuses = AGENT_STATUSES;
  readonly label = AGENT_STATUS_LABEL;

  readonly agents = signal<Agent[]>([]);
  readonly campaigns = signal<CatalogItem[]>([]);
  readonly products = signal<CatalogItem[]>([]);
  readonly notice = signal<{ kind: 'ok' | 'bad'; text: string; details?: string[] } | null>(null);
  readonly generating = signal(false);

  // ---- búsqueda, filtro y selección
  readonly query = signal('');
  readonly filter = signal<Filter>('ALL');
  readonly selected = signal<Set<string>>(new Set());

  readonly visible = computed(() => {
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    return this.agents().filter(
      (a) =>
        (f === 'ALL' || (f === 'INACTIVE' ? !a.active : a.active && a.status === f)) &&
        (!q || a.name.toLowerCase().includes(q) || (a.username ?? '').includes(q) || (a.phone ?? '').includes(q)),
    );
  });
  readonly counts = computed(() => {
    const c = { AVAILABLE: 0, BUSY: 0, DISCONNECTED: 0, INACTIVE: 0 };
    for (const a of this.agents()) {
      if (!a.active) c.INACTIVE++;
      else c[a.status]++;
    }
    return c;
  });
  readonly allVisibleSelected = computed(() => {
    const v = this.visible();
    return v.length > 0 && v.every((a) => this.selected().has(a.id));
  });
  readonly selectedCount = computed(() => this.selected().size);

  // ---- crear y editar
  readonly drawer = signal<Drawer | null>(null);
  readonly name = signal('');
  readonly username = signal('');
  readonly password = signal('');
  readonly phone = signal('');
  readonly pickedCampaigns = signal<string[]>([]);
  readonly pickedProducts = signal<string[]>([]);
  readonly active = signal(true);
  readonly saving = signal(false);
  readonly formError = signal('');

  readonly editing = computed(() => {
    const d = this.drawer();
    return d?.mode === 'edit' ? d.agent : null;
  });

  // ---- eliminar
  readonly deleting = signal<Agent | null>(null);
  readonly deleteError = signal('');
  readonly bulkDeleting = signal(false);
  readonly busy = signal(false);

  ngOnInit() {
    this.load();
    this.api.catalogItems('campaigns').subscribe((c) => this.campaigns.set(c));
    this.api.catalogItems('products').subscribe((p) => this.products.set(p));
    this.socket = this.sockets.connect('admin');
    this.socket.on('connect', () => this.load());
    this.socket.on('agent:updated', (a: Agent) =>
      this.agents.update((list) => {
        const i = list.findIndex((x) => x.id === a.id);
        if (i < 0) return [...list, a];
        const copy = [...list];
        copy[i] = a;
        return copy;
      }),
    );
    this.socket.on('agent:removed', (p: { id: string }) => {
      this.agents.update((list) => list.filter((a) => a.id !== p.id));
      this.selected.update((s) => {
        const copy = new Set(s);
        copy.delete(p.id);
        return copy;
      });
    });
  }

  ngOnDestroy() {
    this.socket?.disconnect();
  }

  private load() {
    this.api.agents().subscribe((a) => this.agents.set(a));
  }

  // ------------------------------------------------------------------ búsqueda, filtro, selección

  onQuery(e: Event) {
    this.query.set((e.target as HTMLInputElement).value);
  }

  setFilter(f: Filter) {
    this.filter.set(f);
  }

  isSelected(id: string) {
    return this.selected().has(id);
  }

  toggleSelect(id: string) {
    this.selected.update((s) => {
      const copy = new Set(s);
      if (copy.has(id)) copy.delete(id);
      else copy.add(id);
      return copy;
    });
  }

  toggleAll() {
    if (this.allVisibleSelected()) {
      this.selected.update((s) => {
        const copy = new Set(s);
        this.visible().forEach((a) => copy.delete(a.id));
        return copy;
      });
    } else {
      this.selected.update((s) => new Set([...s, ...this.visible().map((a) => a.id)]));
    }
  }

  clearSelection() {
    this.selected.set(new Set());
  }

  // ------------------------------------------------------------------ crear y editar

  openCreate() {
    this.formError.set('');
    this.name.set('');
    this.username.set('');
    this.password.set('');
    this.phone.set('');
    this.pickedCampaigns.set([]);
    this.pickedProducts.set([]);
    this.active.set(true);
    this.drawer.set({ mode: 'create' });
  }

  openEdit(a: Agent) {
    this.formError.set('');
    this.name.set(a.name);
    this.username.set(a.username ?? '');
    this.password.set('');
    this.phone.set(a.phone ?? '');
    this.pickedCampaigns.set([...a.campaigns]);
    this.pickedProducts.set([...a.products]);
    this.active.set(a.active);
    this.drawer.set({ mode: 'edit', agent: a });
  }

  closeDrawer() {
    this.drawer.set(null);
  }

  onName(e: Event) {
    this.name.set((e.target as HTMLInputElement).value);
  }
  onUsername(e: Event) {
    this.username.set((e.target as HTMLInputElement).value.toLowerCase());
  }
  onPassword(e: Event) {
    this.password.set((e.target as HTMLInputElement).value);
  }
  onPhone(e: Event) {
    this.phone.set((e.target as HTMLInputElement).value);
  }
  onActive(e: Event) {
    this.active.set((e.target as HTMLInputElement).checked);
  }

  toggle(list: 'campaigns' | 'products', id: string) {
    const sig = list === 'campaigns' ? this.pickedCampaigns : this.pickedProducts;
    sig.update((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  }

  get canSave(): boolean {
    if (this.saving() || !this.name().trim() || !this.username().trim()) return false;
    return this.drawer()?.mode === 'edit' ? !this.password() || this.password().length >= 6 : this.password().length >= 6;
  }

  save() {
    const d = this.drawer();
    if (!d) return;
    this.formError.set('');
    this.saving.set(true);
    const base = {
      name: this.name().trim(),
      username: this.username().trim(),
      phone: this.phone().trim() || undefined,
      campaigns: this.pickedCampaigns(),
      products: this.pickedProducts(),
    };
    const request =
      d.mode === 'create'
        ? this.api.createAgent({ ...base, password: this.password() })
        : this.api.updateAgent(d.agent.id, {
            ...base,
            password: this.password() || undefined,
            active: this.active(),
          });
    request.subscribe({
      next: (a) => {
        this.saving.set(false);
        this.drawer.set(null);
        this.flash('ok', d.mode === 'create' ? `Agente «${a.name}» creado.` : `Cambios guardados en «${a.name}».`);
        this.load();
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(this.message(err));
      },
    });
  }

  // ------------------------------------------------------------------ acciones por fila

  setStatus(agent: Agent, e: Event) {
    const status = (e.target as HTMLSelectElement).value as AgentStatus;
    this.api.updateAgent(agent.id, { status }).subscribe({
      error: (err) => {
        this.flash('bad', this.message(err));
        this.load(); // vuelve a mostrar el estado real
      },
    });
  }

  toggleOf(agent: Agent, list: 'campaigns' | 'products', id: string) {
    const current = agent[list];
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    this.api.updateAgent(agent.id, { [list]: next }).subscribe({
      error: (err) => this.flash('bad', this.message(err)),
    });
  }

  setActive(agent: Agent, active: boolean) {
    this.api.updateAgent(agent.id, { active }).subscribe({
      next: () => this.flash('ok', active ? `«${agent.name}» activado.` : `«${agent.name}» desactivado: ya no recibe llamadas ni puede entrar.`),
      error: (err) => this.flash('bad', this.message(err)),
    });
  }

  // ------------------------------------------------------------------ eliminar

  askDelete(a: Agent) {
    this.deleteError.set('');
    this.bulkDeleting.set(false);
    this.deleting.set(a);
  }

  askBulkDelete() {
    this.deleteError.set('');
    this.deleting.set(null);
    this.bulkDeleting.set(true);
  }

  cancelDelete() {
    this.deleting.set(null);
    this.bulkDeleting.set(false);
  }

  confirmDelete() {
    const a = this.deleting();
    if (!a) return;
    this.busy.set(true);
    this.api.deleteAgent(a.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.deleting.set(null);
        this.flash('ok', `Agente «${a.name}» eliminado.`);
      },
      error: (err) => {
        this.busy.set(false);
        this.deleteError.set(this.message(err));
      },
    });
  }

  /** Si no se puede eliminar por tener historial, se ofrece desactivarlo. */
  deactivateInstead() {
    const a = this.deleting();
    if (!a) return;
    this.deleting.set(null);
    this.setActive(a, false);
  }

  // ------------------------------------------------------------------ acciones sobre varios

  bulk(action: 'enable' | 'disable') {
    this.runBulk(action);
  }

  confirmBulkDelete() {
    this.runBulk('delete');
  }

  private runBulk(action: 'delete' | 'enable' | 'disable') {
    const ids = [...this.selected()];
    if (!ids.length) return;
    this.busy.set(true);
    this.api.bulkAgents(ids, action).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.bulkDeleting.set(false);
        this.clearSelection();
        this.summarize(action, r);
        this.load();
      },
      error: (err) => {
        this.busy.set(false);
        this.bulkDeleting.set(false);
        this.flash('bad', this.message(err));
      },
    });
  }

  private summarize(action: 'delete' | 'enable' | 'disable', r: BulkResult) {
    const verb = { delete: 'eliminados', enable: 'activados', disable: 'desactivados' }[action];
    const text = `${r.done} agentes ${verb}.` + (r.skipped.length ? ` No se pudo con ${r.skipped.length}:` : '');
    this.show(
      { kind: r.skipped.length ? 'bad' : 'ok', text, details: r.skipped.map((s) => `${s.name}: ${s.reason}`) },
      r.skipped.length ? 0 : 6000, // con omitidos se queda hasta que se cierre
    );
  }

  // ------------------------------------------------------------------ generar agentes de prueba

  /** Crea agentes de prueba: nombre único, 1-2 campañas y 1-2 productos al azar (solo activos), ya disponibles. */
  generate(count = 100) {
    const campaigns = this.campaigns().filter((c) => c.active).map((c) => c.id);
    const products = this.products().filter((p) => p.active).map((p) => p.id);
    if (!campaigns.length || !products.length) {
      this.flash('bad', 'Necesitas al menos una campaña y un producto activos para generar agentes.');
      return;
    }
    this.notice.set(null);
    this.generating.set(true);

    const names = new Set<string>();
    while (names.size < count) {
      const first = FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)];
      const last = LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)];
      names.add(names.size < FIRST_NAMES.length * LAST_NAMES.length ? `${first} ${last}` : `${first} ${last} ${names.size}`);
    }

    // usuario = nombre.apellido; si ya existe (en la base o en este lote) se le agrega un número
    const taken = new Set(this.agents().map((a) => a.username));
    const usernameFor = (name: string) => {
      const base = slug(name);
      let candidate = base;
      for (let n = 2; taken.has(candidate); n++) candidate = `${base}${n}`;
      taken.add(candidate);
      return candidate;
    };

    forkJoin(
      [...names].map((n) =>
        this.api.createAgent({
          name: n,
          username: usernameFor(n),
          password: GENERATED_PASSWORD,
          status: 'AVAILABLE',
          campaigns: pick(campaigns, 1, 2),
          products: pick(products, 1, 2),
        }),
      ),
    ).subscribe({
      next: (created) => {
        this.generating.set(false);
        this.flash('ok', `Se crearon ${created.length} agentes disponibles. Contraseña de todos: ${GENERATED_PASSWORD}`);
        this.load();
      },
      error: (err) => {
        this.generating.set(false);
        this.flash('bad', this.message(err));
        this.load();
      },
    });
  }

  // ------------------------------------------------------------------ catálogo en los chips

  chipClass(list: 'campaigns' | 'products', id: string): string {
    const item = (list === 'campaigns' ? this.campaigns() : this.products()).find((x) => x.id === id);
    return item && !item.active ? 'off' : '';
  }

  /** Lo que se ofrece al asignar: lo activo, y también lo inactivo que el agente ya tenga (para poder quitárselo). */
  optionsFor(list: 'campaigns' | 'products', agent?: Agent | null): CatalogItem[] {
    const all = list === 'campaigns' ? this.campaigns() : this.products();
    const current = agent ? agent[list] : [];
    return all.filter((i) => i.active || current.includes(i.id));
  }

  private noticeTimer?: ReturnType<typeof setTimeout>;

  /** Muestra un aviso y lo oculta solo; un aviso nuevo cancela el temporizador del anterior. */
  private show(n: { kind: 'ok' | 'bad'; text: string; details?: string[] }, hideAfterMs = 6000) {
    clearTimeout(this.noticeTimer);
    this.notice.set(n);
    if (hideAfterMs) this.noticeTimer = setTimeout(() => this.notice.set(null), hideAfterMs);
  }

  private flash(kind: 'ok' | 'bad', text: string) {
    this.show({ kind, text });
  }

  private message(err: { error?: { message?: string | string[] } }): string {
    const m = err.error?.message;
    return Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo completar la acción');
  }
}
