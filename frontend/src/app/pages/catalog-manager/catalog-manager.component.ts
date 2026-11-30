import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import { CatalogItem } from '../../core/models';

type Kind = 'campaigns' | 'products';
type Drawer = { mode: 'create' } | { mode: 'edit'; item: CatalogItem };

const TEXT = {
  campaigns: {
    title: 'Campañas',
    one: 'campaña',
    article: 'la',
    newLabel: 'Nueva campaña',
    intro: 'Una campaña agrupa las llamadas de un funnel o un número (por ejemplo, «Auto Florida»). Los agentes se asignan a campañas.',
    codeHint: 'Código estable, en MAYÚSCULAS. Lo usan los agentes, las llamadas y los números publicados; no se puede cambiar.',
    namePlaceholder: 'Ej. Auto Florida',
    codePlaceholder: 'AUTO-FL',
    offEffect: 'Una campaña desactivada deja de aceptar llamadas nuevas (el simulador y los números que apuntan a ella dejan de entrar). Las llamadas en curso y el historial no se tocan.',
    deleteEffect: 'Se quita de los agentes que la tenían y se borran los números publicados que apuntaban a ella.',
    deactivate: 'Desactivar',
  },
  products: {
    title: 'Productos',
    one: 'producto',
    article: 'el',
    newLabel: 'Nuevo producto',
    intro: 'Un producto es el tipo de seguro de la llamada (Auto, Salud, Vida…). Los agentes se asignan a los productos que pueden atender.',
    codeHint: 'Código estable, en MAYÚSCULAS. Lo usan los agentes, las llamadas y los números publicados; no se puede cambiar.',
    namePlaceholder: 'Ej. Seguro dental',
    codePlaceholder: 'DENTAL',
    offEffect: 'Un producto desactivado deja de aceptar llamadas nuevas. Las llamadas en curso y el historial no se tocan.',
    deleteEffect: 'Se quita de los agentes que lo tenían y se borran los números publicados que apuntaban a él.',
    deactivate: 'Desactivar',
  },
} as const;

const slugCode = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 39);

@Component({
  selector: 'app-catalog-manager',
  imports: [IconComponent],
  templateUrl: './catalog-manager.component.html',
  styleUrl: './catalog-manager.component.css',
})
export class CatalogManagerComponent implements OnInit {
  private readonly api = inject(ApiService);

  readonly kind: Kind = inject(ActivatedRoute).snapshot.data['kind'];
  readonly t = TEXT[this.kind];

  readonly items = signal<CatalogItem[]>([]);
  readonly loading = signal(true);
  readonly notice = signal<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  readonly query = signal('');
  readonly filter = signal<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  readonly visible = computed(() => {
    const q = this.query().trim().toLowerCase();
    const f = this.filter();
    return this.items().filter(
      (i) =>
        (f === 'ALL' || (f === 'ACTIVE' ? i.active : !i.active)) &&
        (!q || i.id.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)),
    );
  });
  readonly counts = computed(() => ({
    active: this.items().filter((i) => i.active).length,
    inactive: this.items().filter((i) => !i.active).length,
  }));

  // crear / editar
  readonly drawer = signal<Drawer | null>(null);
  readonly code = signal('');
  readonly name = signal('');
  readonly active = signal(true);
  private codeTouched = false;
  readonly saving = signal(false);
  readonly formError = signal('');
  readonly editing = computed(() => {
    const d = this.drawer();
    return d?.mode === 'edit' ? d.item : null;
  });

  // eliminar
  readonly deleting = signal<CatalogItem | null>(null);
  readonly deleteError = signal('');
  readonly busy = signal(false);

  ngOnInit() {
    this.reload();
  }

  reload() {
    this.api.catalogItems(this.kind).subscribe({
      next: (items) => {
        this.items.set(items);
        this.loading.set(false);
      },
      error: (err) => {
        this.loading.set(false);
        this.flash('bad', this.message(err));
      },
    });
  }

  onQuery(e: Event) {
    this.query.set((e.target as HTMLInputElement).value);
  }

  // ------------------------------------------------------------------ crear y editar

  openCreate() {
    this.formError.set('');
    this.code.set('');
    this.name.set('');
    this.active.set(true);
    this.codeTouched = false;
    this.drawer.set({ mode: 'create' });
  }

  openEdit(item: CatalogItem) {
    this.formError.set('');
    this.code.set(item.id);
    this.name.set(item.name);
    this.active.set(item.active);
    this.drawer.set({ mode: 'edit', item });
  }

  closeDrawer() {
    this.drawer.set(null);
  }

  onName(e: Event) {
    const value = (e.target as HTMLInputElement).value;
    this.name.set(value);
    if (this.drawer()?.mode === 'create' && !this.codeTouched) this.code.set(slugCode(value));
  }

  onCode(e: Event) {
    this.codeTouched = true;
    this.code.set((e.target as HTMLInputElement).value.toUpperCase());
  }

  onActive(e: Event) {
    this.active.set((e.target as HTMLInputElement).checked);
  }

  get canSave(): boolean {
    return !this.saving() && !!this.name().trim() && (this.drawer()?.mode === 'edit' || !!this.code().trim());
  }

  save() {
    const d = this.drawer();
    if (!d) return;
    this.formError.set('');
    this.saving.set(true);
    const request =
      d.mode === 'create'
        ? this.api.createCatalogItem(this.kind, { id: this.code().trim(), name: this.name().trim(), active: this.active() })
        : this.api.updateCatalogItem(this.kind, d.item.id, { name: this.name().trim(), active: this.active() });
    request.subscribe({
      next: (item) => {
        this.saving.set(false);
        this.drawer.set(null);
        this.flash('ok', d.mode === 'create' ? `${this.cap(this.t.one)} «${item.name}» creada.`.replace('creada', this.kind === 'products' ? 'creado' : 'creada') : `Cambios guardados en «${item.name}».`);
        this.reload();
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(this.message(err));
      },
    });
  }

  // ------------------------------------------------------------------ activar / desactivar

  setActive(item: CatalogItem, active: boolean) {
    this.api.updateCatalogItem(this.kind, item.id, { active }).subscribe({
      next: () => {
        this.flash('ok', `«${item.name}» ${active ? 'activad' : 'desactivad'}${this.kind === 'products' ? 'o' : 'a'}.`);
        this.reload();
      },
      error: (err) => this.flash('bad', this.message(err)),
    });
  }

  // ------------------------------------------------------------------ eliminar

  askDelete(item: CatalogItem) {
    this.deleteError.set('');
    this.deleting.set(item);
  }

  confirmDelete() {
    const item = this.deleting();
    if (!item) return;
    this.busy.set(true);
    this.api.deleteCatalogItem(this.kind, item.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.deleting.set(null);
        this.flash('ok', `«${item.name}» eliminad${this.kind === 'products' ? 'o' : 'a'}.`);
        this.reload();
      },
      error: (err) => {
        this.busy.set(false);
        this.deleteError.set(this.message(err));
      },
    });
  }

  deactivateInstead() {
    const item = this.deleting();
    if (!item) return;
    this.deleting.set(null);
    this.setActive(item, false);
  }

  // ------------------------------------------------------------------ utilidades

  private cap(text: string) {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  private noticeTimer?: ReturnType<typeof setTimeout>;

  /** Un aviso nuevo cancela el temporizador del anterior, para que no lo borre antes de tiempo. */
  private flash(kind: 'ok' | 'bad', text: string) {
    clearTimeout(this.noticeTimer);
    this.notice.set({ kind, text });
    this.noticeTimer = setTimeout(() => this.notice.set(null), 6000);
  }

  private message(err: { error?: { message?: string | string[] } }): string {
    const m = err.error?.message;
    return Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo completar la acción');
  }
}
