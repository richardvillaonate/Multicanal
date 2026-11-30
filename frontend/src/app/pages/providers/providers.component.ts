import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import { IntegrationService } from '../../core/integration.service';
import { formatTime } from '../../core/labels';
import { IntegrationStatus, Provider, ProviderChange, ProviderField, ProviderTypeInfo } from '../../core/models';

const slugify = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

type Drawer = { mode: 'create' } | { mode: 'edit'; provider: Provider };

@Component({
  selector: 'app-providers',
  imports: [IconComponent],
  templateUrl: './providers.component.html',
  styleUrl: './providers.component.css',
})
export class ProvidersComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly integration = inject(IntegrationService);

  readonly time = formatTime;

  readonly types = signal<ProviderTypeInfo[]>([]);
  readonly providers = signal<Provider[]>([]);
  readonly changes = signal<ProviderChange[]>([]);
  readonly status = signal<IntegrationStatus | null>(null);
  readonly loading = signal(true);
  readonly notice = signal<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  readonly active = computed(() => this.providers().find((p) => p.active) ?? null);

  // ---- crear / editar
  readonly drawer = signal<Drawer | null>(null);
  readonly typeKey = signal('');
  readonly name = signal('');
  readonly slug = signal('');
  private slugTouched = false;
  readonly values = signal<Record<string, string>>({});
  readonly saving = signal(false);
  readonly formError = signal('');
  readonly showAdvanced = signal(false);

  readonly currentType = computed(() => this.types().find((t) => t.type === this.typeKey()) ?? null);
  readonly basicFields = computed(() => (this.currentType()?.fields ?? []).filter((f) => !f.advanced));
  readonly advancedFields = computed(() => (this.currentType()?.fields ?? []).filter((f) => f.advanced));
  readonly editing = computed(() => {
    const d = this.drawer();
    return d?.mode === 'edit' ? d.provider : null;
  });

  // ---- activar
  readonly activating = signal<Provider | null>(null);
  readonly confirmForce = signal(false);
  readonly busy = signal(false);
  readonly activateError = signal('');

  // ---- eliminar
  readonly deleting = signal<Provider | null>(null);

  // ---- probar conexión
  readonly testing = signal<string | null>(null);
  readonly testResults = signal<Record<string, { ok: boolean; message: string }>>({});

  ngOnInit() {
    this.api.providerTypes().subscribe((t) => this.types.set(t));
    this.reload();
  }

  reload() {
    this.api.providers().subscribe({
      next: (p) => {
        this.providers.set(p);
        this.loading.set(false);
      },
      error: (err) => this.fail(err),
    });
    this.api.providerChanges().subscribe((c) => this.changes.set(c));
    this.api.integrationStatus().subscribe((s) => this.status.set(s));
    this.integration.refresh(); // el distintivo del menú lateral
  }

  /** Campos a mostrar en la tarjeta (los avanzados quedan para el formulario). */
  fieldsFor(p: Provider): ProviderField[] {
    return (this.types().find((t) => t.type === p.type)?.fields ?? []).filter((f) => !f.advanced);
  }

  valueText(p: Provider, f: ProviderField): string {
    if (f.secret) {
      const s = p.secrets[f.key];
      return s?.set ? (s.hint ?? '••••') : '— sin definir';
    }
    return p.config[f.key] || '— sin definir';
  }

  // ------------------------------------------------------------------ crear y editar

  openCreate() {
    this.formError.set('');
    this.name.set('');
    this.slug.set('');
    this.slugTouched = false;
    this.values.set({});
    this.showAdvanced.set(false);
    this.typeKey.set('');
    this.drawer.set({ mode: 'create' });
  }

  openEdit(p: Provider) {
    this.formError.set('');
    this.typeKey.set(p.type);
    this.name.set(p.name);
    this.slug.set(p.slug);
    this.values.set({ ...p.config });
    this.showAdvanced.set(false);
    this.drawer.set({ mode: 'edit', provider: p });
  }

  closeDrawer() {
    this.drawer.set(null);
  }

  pickType(t: ProviderTypeInfo) {
    this.typeKey.set(t.type);
    // los valores por defecto se muestran como sugerencia, no como valor guardado
    this.values.set({});
  }

  onName(e: Event) {
    this.setName((e.target as HTMLInputElement).value);
  }

  private setName(value: string) {
    this.name.set(value);
    if (this.drawer()?.mode === 'create' && !this.slugTouched) this.slug.set(slugify(value));
  }

  onSlug(e: Event) {
    this.slugTouched = true;
    this.slug.set((e.target as HTMLInputElement).value.toLowerCase());
  }

  onField(f: ProviderField, e: Event) {
    const value = (e.target as HTMLInputElement).value;
    this.values.update((v) => ({ ...v, [f.key]: value }));
  }

  fieldValue(f: ProviderField): string {
    return this.values()[f.key] ?? '';
  }

  /** En edición, un secreto ya puesto se deja vacío para conservarlo. */
  secretPlaceholder(f: ProviderField): string {
    const p = this.editing();
    const info = p?.secrets[f.key];
    return info?.set ? `${info.hint} · déjalo vacío para conservarlo` : (f.placeholder ?? '');
  }

  save() {
    const d = this.drawer();
    if (!d) return;
    this.formError.set('');
    this.saving.set(true);

    // solo se envían los campos con valor: un campo vacío no borra nada
    const config: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.values())) if (v.trim()) config[k] = v.trim();

    const request =
      d.mode === 'create'
        ? this.api.createProvider({ type: this.typeKey(), name: this.name().trim(), slug: this.slug().trim() || undefined, config })
        : this.api.updateProvider(d.provider.id, { name: this.name().trim(), config });

    request.subscribe({
      next: (p) => {
        this.saving.set(false);
        this.drawer.set(null);
        this.flash('ok', d.mode === 'create' ? `Proveedor «${p.name}» creado. Falta activarlo cuando quieras usarlo.` : `Cambios guardados en «${p.name}».`);
        this.reload();
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(this.message(err));
      },
    });
  }

  get canSave(): boolean {
    return !!this.name().trim() && !!this.typeKey() && !this.saving();
  }

  // ------------------------------------------------------------------ activar

  askActivate(p: Provider) {
    this.activateError.set('');
    this.confirmForce.set(false);
    this.activating.set(p);
    this.api.integrationStatus().subscribe((s) => this.status.set(s)); // cifras al día para la confirmación
  }

  get callsInProgress(): number {
    return this.status()?.callsInProgress ?? 0;
  }

  get agentsWithoutPhone(): number {
    return this.activating()?.requiresAgentPhone ? (this.status()?.agentsWithoutPhone ?? 0) : 0;
  }

  get canConfirmActivation(): boolean {
    return !this.busy() && (this.callsInProgress === 0 || this.confirmForce());
  }

  toggleForce(e: Event) {
    this.confirmForce.set((e.target as HTMLInputElement).checked);
  }

  confirmActivate() {
    const p = this.activating();
    if (!p) return;
    this.busy.set(true);
    this.activateError.set('');
    this.api.activateProvider(p.id, this.callsInProgress > 0 && this.confirmForce()).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.activating.set(null);
        this.flash('ok', `Ahora el proveedor activo es «${res.provider.name}». El cambio ya está en vigor, sin reiniciar.`);
        this.reload();
      },
      error: (err) => {
        this.busy.set(false);
        this.activateError.set(this.message(err));
        this.api.integrationStatus().subscribe((s) => this.status.set(s));
      },
    });
  }

  // ------------------------------------------------------------------ eliminar

  askDelete(p: Provider) {
    this.deleting.set(p);
  }

  confirmDelete() {
    const p = this.deleting();
    if (!p) return;
    this.busy.set(true);
    this.api.deleteProvider(p.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.deleting.set(null);
        this.flash('ok', `Proveedor «${p.name}» eliminado.`);
        this.reload();
      },
      error: (err) => {
        this.busy.set(false);
        this.deleting.set(null);
        this.flash('bad', this.message(err));
      },
    });
  }

  // ------------------------------------------------------------------ probar y copiar

  test(p: Provider) {
    this.testing.set(p.id);
    this.api.testProvider(p.id).subscribe({
      next: (r) => {
        this.testing.set(null);
        this.testResults.update((m) => ({ ...m, [p.id]: r }));
        this.api.providerChanges().subscribe((c) => this.changes.set(c));
      },
      error: (err) => {
        this.testing.set(null);
        this.testResults.update((m) => ({ ...m, [p.id]: { ok: false, message: this.message(err) } }));
      },
    });
  }

  copy(url: string) {
    void navigator.clipboard?.writeText(url).then(() => this.flash('ok', 'URL copiada al portapapeles.'));
  }

  // ------------------------------------------------------------------ textos

  /** Resumen legible de una fila de la bitácora. */
  describe(c: ProviderChange): string {
    const d = c.detail as Record<string, any>;
    const who = c.providerSlug ?? '';
    switch (c.action) {
      case 'seeded':
        return `Proveedor inicial «${who}»${d['source'] === 'env' ? ' (tomado del entorno)' : ''}`;
      case 'created':
        return `Creó «${who}»`;
      case 'updated':
        return `Editó «${who}»${Array.isArray(d['fields']) && d['fields'].length ? ` (${d['fields'].join(', ')})` : ''}`;
      case 'activated':
        return `Activó «${who}»${d['from'] ? ` (antes: ${d['from']})` : ''}${d['forced'] ? ' · con llamadas en curso' : ''}`;
      case 'tested':
        return `Probó la conexión de «${who}»: ${d['ok'] ? 'correcta' : 'falló'}`;
      case 'deleted':
        return `Eliminó «${who}»`;
      default:
        return `${c.action} «${who}»`;
    }
  }

  private noticeTimer?: ReturnType<typeof setTimeout>;

  /** Un aviso nuevo cancela el temporizador del anterior, para que no lo borre antes de tiempo. */
  private flash(kind: 'ok' | 'bad', text: string) {
    clearTimeout(this.noticeTimer);
    this.notice.set({ kind, text });
    this.noticeTimer = setTimeout(() => this.notice.set(null), 6000);
  }

  private fail(err: { error?: { message?: string | string[] } }) {
    this.loading.set(false);
    this.flash('bad', this.message(err));
  }

  private message(err: { error?: { message?: string | string[] } }): string {
    const m = err.error?.message;
    return Array.isArray(m) ? m.join(', ') : (m ?? 'No se pudo completar la acción');
  }
}
