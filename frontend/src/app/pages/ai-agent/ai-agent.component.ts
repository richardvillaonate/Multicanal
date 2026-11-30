import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ApiService } from '../../core/api.service';
import { IconComponent } from '../../core/icon.component';
import {
  AiDocument,
  AiFacts,
  AiHealth,
  AiOptions,
  AiReply,
  AiSettings,
  AiStatus,
  CatalogItem,
} from '../../core/models';

type Tab = 'config' | 'knowledge' | 'test';
type DocDrawer = { mode: 'create' } | { mode: 'edit'; doc: AiDocument };

interface Probe {
  ok: boolean;
  message: string;
  detail?: string;
}

interface Turn {
  question: string;
  reply?: AiReply;
  facts?: AiFacts;
  error?: string;
  pending: boolean;
}

const MAX_CONTENT = 100_000;

@Component({
  selector: 'app-ai-agent',
  imports: [IconComponent],
  templateUrl: './ai-agent.component.html',
  styleUrl: './ai-agent.component.css',
})
export class AiAgentComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private audio?: HTMLAudioElement;
  private noticeTimer?: ReturnType<typeof setTimeout>;

  readonly tab = signal<Tab>('config');
  readonly status = signal<AiStatus | null>(null);
  readonly notice = signal<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  readonly campaigns = signal<CatalogItem[]>([]);

  // ---------------------------------------------------------------- configuración
  readonly settings = signal<AiSettings | null>(null);
  readonly options = signal<AiOptions>({ models: [], voices: [] });
  readonly form = signal<Record<string, string | boolean | number>>({});
  readonly saving = signal(false);
  readonly health = signal<AiHealth | null>(null);
  readonly checking = signal(false);
  readonly probes = signal<{ llm?: Probe; tts?: Probe }>({});
  readonly probing = signal<'llm' | 'tts' | null>(null);

  readonly dirty = computed(() => {
    const s = this.settings();
    const f = this.form();
    if (!s) return false;
    return (
      f['enabled'] !== s.enabled || f['name'] !== s.name || f['speak'] !== s.speak || f['voice'] !== s.voice ||
      f['model'] !== s.model || Number(f['llmTimeoutS']) !== s.llmTimeoutS || f['greeting'] !== s.greeting ||
      f['instructions'] !== s.instructions || f['fallbackText'] !== s.fallbackText
    );
  });

  // ---------------------------------------------------------------- conocimiento
  readonly docs = signal<AiDocument[]>([]);
  readonly query = signal('');
  readonly visibleDocs = computed(() => {
    const q = this.query().trim().toLowerCase();
    return this.docs().filter((d) => !q || d.title.toLowerCase().includes(q) || (d.campaignName ?? '').toLowerCase().includes(q));
  });
  readonly drawer = signal<DocDrawer | null>(null);
  readonly docTitle = signal('');
  readonly docContent = signal('');
  readonly docCampaign = signal('');
  readonly docActive = signal(true);
  readonly docSource = signal<string | null>(null);
  readonly docSaving = signal(false);
  readonly docError = signal('');
  readonly deleting = signal<AiDocument | null>(null);
  readonly maxContent = MAX_CONTENT;

  // ---------------------------------------------------------------- probar a Leia
  readonly testCampaign = signal('');
  readonly testText = signal('');
  readonly turns = signal<Turn[]>([]);
  readonly asking = signal(false);
  readonly playing = signal<string | null>(null);

  ngOnInit() {
    this.reloadStatus();
    this.api.aiSettings().subscribe((s) => {
      this.settings.set(s);
      this.resetForm(s);
    });
    this.api.aiOptions().subscribe((o) => this.options.set(o));
    this.api.catalogItems('campaigns').subscribe((c) => this.campaigns.set(c));
    this.reloadDocs();
  }

  ngOnDestroy() {
    this.audio?.pause();
  }

  reloadStatus() {
    this.api.aiStatus().subscribe((s) => this.status.set(s));
  }

  // ================================================================== configuración

  private resetForm(s: AiSettings) {
    this.form.set({
      enabled: s.enabled, name: s.name, speak: s.speak, voice: s.voice, model: s.model,
      llmTimeoutS: s.llmTimeoutS, greeting: s.greeting, instructions: s.instructions, fallbackText: s.fallbackText,
    });
  }

  setField(key: string, e: Event) {
    const t = e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const value = t instanceof HTMLInputElement && t.type === 'checkbox' ? t.checked : t.value;
    this.form.update((f) => ({ ...f, [key]: value }));
  }

  text(key: string): string {
    return String(this.form()[key] ?? '');
  }

  flag(key: string): boolean {
    return this.form()[key] === true;
  }

  /** Los modelos y voces del servidor, más el valor actual si no está en la lista (por ejemplo, si el servicio está apagado). */
  choices(kind: 'models' | 'voices', current: string): string[] {
    const list = this.options()[kind];
    return list.includes(current) || !current ? list : [current, ...list];
  }

  save() {
    if (!this.dirty() || this.saving()) return;
    const f = this.form();
    this.saving.set(true);
    this.api
      .updateAiSettings({
        enabled: f['enabled'] as boolean,
        name: String(f['name']).trim(),
        speak: f['speak'] as boolean,
        voice: String(f['voice']).trim(),
        model: String(f['model']).trim(),
        llmTimeoutS: Number(f['llmTimeoutS']),
        greeting: String(f['greeting']),
        instructions: String(f['instructions']),
        fallbackText: String(f['fallbackText']),
      })
      .subscribe({
        next: (s) => {
          this.saving.set(false);
          this.settings.set(s);
          this.resetForm(s);
          this.reloadStatus();
          this.flash('ok', `Ajustes de ${s.name} guardados.`);
        },
        error: (err) => {
          this.saving.set(false);
          this.flash('bad', this.message(err));
        },
      });
  }

  discard() {
    const s = this.settings();
    if (s) this.resetForm(s);
  }

  /** Comprueba de verdad si Ollama y Kokoro responden y tienen el modelo y la voz. */
  checkServices() {
    this.checking.set(true);
    this.api.aiHealth().subscribe({
      next: (h) => {
        this.checking.set(false);
        this.health.set(h);
        this.api.aiOptions().subscribe((o) => this.options.set(o));
      },
      error: (err) => {
        this.checking.set(false);
        this.flash('bad', this.message(err));
      },
    });
  }

  probeLlm() {
    this.probing.set('llm');
    this.api.aiTestLlm().subscribe({
      next: (r) => {
        this.probing.set(null);
        this.probes.update((p) => ({
          ...p,
          llm: { ok: r.ok, message: r.message, detail: r.ok ? `Respondió «${r.reply}» en ${(r.latencyMs / 1000).toFixed(1)} s` : undefined },
        }));
      },
      error: (err) => {
        this.probing.set(null);
        this.probes.update((p) => ({ ...p, llm: { ok: false, message: this.message(err) } }));
      },
    });
  }

  probeTts() {
    this.probing.set('tts');
    this.api.aiTestTts().subscribe({
      next: (r) => {
        this.probing.set(null);
        this.probes.update((p) => ({
          ...p,
          tts: { ok: r.ok, message: r.message, detail: r.ok ? `Generado en ${(r.latencyMs / 1000).toFixed(1)} s` : undefined },
        }));
        if (r.ok) this.play('probe', `Hola, soy ${this.text('name')}. Esta es una prueba de voz.`);
      },
      error: (err) => {
        this.probing.set(null);
        this.probes.update((p) => ({ ...p, tts: { ok: false, message: this.message(err) } }));
      },
    });
  }

  // ================================================================== conocimiento

  reloadDocs() {
    this.api.aiDocuments().subscribe((d) => this.docs.set(d));
    this.reloadStatus();
  }

  onQuery(e: Event) {
    this.query.set((e.target as HTMLInputElement).value);
  }

  openCreate() {
    this.docError.set('');
    this.docTitle.set('');
    this.docContent.set('');
    this.docCampaign.set('');
    this.docActive.set(true);
    this.docSource.set(null);
    this.drawer.set({ mode: 'create' });
  }

  openEdit(d: AiDocument) {
    this.docError.set('');
    this.api.aiDocument(d.id).subscribe({
      next: (full) => {
        this.docTitle.set(full.title);
        this.docContent.set(full.content ?? '');
        this.docCampaign.set(full.campaignId ?? '');
        this.docActive.set(full.active);
        this.docSource.set(full.sourceName);
        this.drawer.set({ mode: 'edit', doc: full });
      },
      error: (err) => this.flash('bad', this.message(err)),
    });
  }

  closeDrawer() {
    this.drawer.set(null);
  }

  onDocTitle(e: Event) {
    this.docTitle.set((e.target as HTMLInputElement).value);
  }
  onDocContent(e: Event) {
    this.docContent.set((e.target as HTMLTextAreaElement).value);
  }
  onDocCampaign(e: Event) {
    this.docCampaign.set((e.target as HTMLSelectElement).value);
  }
  onDocActive(e: Event) {
    this.docActive.set((e.target as HTMLInputElement).checked);
  }

  /** Lee un archivo de texto del equipo del administrador y lo carga en el formulario. */
  async onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2_000_000) {
      this.docError.set('El archivo es demasiado grande (máximo ~2 MB de texto).');
      return;
    }
    const text = await file.text();
    if (text.includes('\u0000')) {
      this.docError.set('Ese archivo no es de texto. Usa .txt, .md o .csv (los PDF y Word todavía no se leen).');
      return;
    }
    this.docError.set(text.length > MAX_CONTENT ? `El archivo tiene ${text.length.toLocaleString('es')} caracteres; el máximo es ${MAX_CONTENT.toLocaleString('es')}. Divídelo en varios documentos.` : '');
    this.docContent.set(text);
    this.docSource.set(file.name);
    if (!this.docTitle().trim()) this.docTitle.set(file.name.replace(/\.[^.]+$/, ''));
  }

  get canSaveDoc(): boolean {
    const c = this.docContent().trim();
    return !this.docSaving() && !!this.docTitle().trim() && !!c && c.length <= MAX_CONTENT;
  }

  saveDoc() {
    const d = this.drawer();
    if (!d) return;
    this.docSaving.set(true);
    this.docError.set('');
    const body = {
      title: this.docTitle().trim(),
      content: this.docContent(),
      campaignId: this.docCampaign(),
      active: this.docActive(),
    };
    const request =
      d.mode === 'create'
        ? this.api.createAiDocument({ ...body, sourceName: this.docSource() ?? undefined })
        : this.api.updateAiDocument(d.doc.id, body);
    request.subscribe({
      next: (doc) => {
        this.docSaving.set(false);
        this.drawer.set(null);
        this.flash('ok', `«${doc.title}» guardado: ${doc.chunks} ${doc.chunks === 1 ? 'fragmento' : 'fragmentos'} para consultar.`);
        this.reloadDocs();
      },
      error: (err) => {
        this.docSaving.set(false);
        this.docError.set(this.message(err));
      },
    });
  }

  setDocActive(d: AiDocument, active: boolean) {
    this.api.updateAiDocument(d.id, { active }).subscribe({
      next: () => {
        this.flash('ok', active ? `«${d.title}» se usará en las respuestas.` : `«${d.title}» ya no se usa en las respuestas.`);
        this.reloadDocs();
      },
      error: (err) => this.flash('bad', this.message(err)),
    });
  }

  confirmDelete() {
    const d = this.deleting();
    if (!d) return;
    this.api.deleteAiDocument(d.id).subscribe({
      next: () => {
        this.deleting.set(null);
        this.flash('ok', `«${d.title}» eliminado.`);
        this.reloadDocs();
      },
      error: (err) => {
        this.deleting.set(null);
        this.flash('bad', this.message(err));
      },
    });
  }

  // ================================================================== probar a Leia

  onTestText(e: Event) {
    this.testText.set((e.target as HTMLInputElement).value);
  }
  onTestCampaign(e: Event) {
    this.testCampaign.set((e.target as HTMLSelectElement).value);
  }

  ask() {
    const text = this.testText().trim();
    if (!text || this.asking()) return;
    this.asking.set(true);
    this.testText.set('');
    const turn: Turn = { question: text, pending: true };
    this.turns.update((t) => [turn, ...t]);
    this.api.aiAsk(text, this.testCampaign() || undefined).subscribe({
      next: (r) => {
        this.asking.set(false);
        this.patchTurn(turn, { reply: r.reply, facts: r.facts, pending: false });
        if (this.settings()?.speak) this.play(`t${this.turns().length}`, r.reply.text);
      },
      error: (err) => {
        this.asking.set(false);
        this.patchTurn(turn, { error: this.message(err), pending: false });
      },
    });
  }

  private patchTurn(turn: Turn, patch: Partial<Turn>) {
    this.turns.update((list) => list.map((t) => (t === turn ? { ...t, ...patch } : t)));
  }

  /** Reproduce un texto con la voz de Leia. */
  play(id: string, text: string) {
    this.audio?.pause();
    this.playing.set(id);
    this.api.aiSpeech(text).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        this.audio = audio;
        const done = () => {
          URL.revokeObjectURL(url);
          if (this.playing() === id) this.playing.set(null);
        };
        audio.onended = done;
        audio.onerror = done;
        audio.play().catch(done);
      },
      error: (err) => {
        this.playing.set(null);
        this.flash('bad', `Sin voz: ${this.message(err)}`);
      },
    });
  }

  // ================================================================== utilidades

  sourceLabel(s: string): string {
    return s === 'llm' ? 'Redactó el modelo' : s === 'fallback' ? 'Texto de respaldo' : 'Saludo';
  }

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
