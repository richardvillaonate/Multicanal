import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Socket } from 'socket.io-client';
import { IconComponent } from '../../core/icon.component';
import { ApiService } from '../../core/api.service';
import {
  AGENT_STATUS_LABEL,
  ATTEMPT_LABEL,
  CALLBACK_OUTCOME_LABEL,
  CALLBACK_REASON_LABEL,
  CALLBACK_STATUS_LABEL,
  CALL_STATUS_LABEL,
  EVENT_LABEL,
  formatMs,
  formatTime,
} from '../../core/labels';
import { Agent, AiStatus, Call, CallDetail, Callback, Catalog, Stats } from '../../core/models';
import { AiCallComponent } from '../ai-call/ai-call.component';
import { SocketService } from '../../core/socket.service';

const MAX_CALLS = 200;

@Component({
  selector: 'app-monitor',
  imports: [IconComponent, AiCallComponent],
  templateUrl: './monitor.component.html',
  styleUrl: './monitor.component.css',
})
export class MonitorComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly sockets = inject(SocketService);
  private socket?: Socket;
  private ticker?: ReturnType<typeof setInterval>;

  readonly callLabel = CALL_STATUS_LABEL;
  readonly agentLabel = AGENT_STATUS_LABEL;
  readonly eventLabel = EVENT_LABEL;
  readonly attemptLabel = ATTEMPT_LABEL;
  readonly cbStatus = CALLBACK_STATUS_LABEL;
  readonly cbReason = CALLBACK_REASON_LABEL;
  readonly cbOutcome = CALLBACK_OUTCOME_LABEL;
  readonly ms = formatMs;
  readonly time = formatTime;

  readonly connected = signal(false);
  readonly now = signal(Date.now());
  readonly stats = signal<Stats | null>(null);
  readonly calls = signal<Call[]>([]);
  readonly agents = signal<Agent[]>([]);
  readonly callbacks = signal<Callback[]>([]);
  readonly catalog = signal<Catalog>({ campaigns: [], products: [] });

  readonly campaign = signal('');
  readonly product = signal('');
  readonly message = signal('');
  // ---- escenarios: carrera y ráfaga
  readonly racers = signal(3);
  readonly running = signal<'race' | 'burst' | null>(null);
  readonly simLines = signal<string[]>([]);
  private lastProviderCallId = '';

  // ---- agente IA (Leia)
  readonly ai = signal<AiStatus | null>(null);
  readonly aiCallId = signal<string | null>(null);
  readonly aiCall = computed(() => this.calls().find((c) => c.id === this.aiCallId()) ?? null);
  readonly aiName = computed(() => this.ai()?.name ?? 'Leia');

  readonly selected = signal<CallDetail | null>(null);
  private selectedId: string | null = null;

  // ---- lista de agentes del costado: búsqueda y conteo por estado
  readonly agentQuery = signal('');
  readonly agentCounts = computed(() => {
    const c = { AVAILABLE: 0, BUSY: 0, DISCONNECTED: 0 };
    for (const a of this.agents()) c[a.status]++;
    return c;
  });
  readonly filteredAgents = computed(() => {
    const q = this.agentQuery().trim().toLowerCase();
    const list = this.agents();
    return q ? list.filter((a) => a.name.toLowerCase().includes(q) || (a.username ?? '').includes(q)) : list;
  });

  onAgentQuery(e: Event) {
    this.agentQuery.set((e.target as HTMLInputElement).value);
  }

  /** Parte de los timbres que el agente terminó aceptando. */
  acceptance(a: Agent): string {
    return a.callsReceived > 0 ? `${Math.round((a.callsAccepted / a.callsReceived) * 100)} %` : '—';
  }

  /** Aceptaciones que llegaron tarde por cada llamada asignada: mide la contención entre agentes. */
  readonly lostPerAssigned = computed(() => {
    const s = this.stats();
    return s && s.assigned > 0 ? (s.claimsLost / s.assigned).toFixed(2) : '—';
  });

  readonly billableRate = computed(() => {
    const r = this.stats()?.billableRate;
    return r === null || r === undefined ? '—' : `${Math.round(r * 100)} %`;
  });

  readonly rate = computed(() => {
    const r = this.stats()?.answerRate;
    return r === null || r === undefined ? '—' : `${Math.round(r * 100)} %`;
  });

  ngOnInit() {
    this.api.catalog().subscribe((c) => {
      this.catalog.set(c);
      this.campaign.set(c.campaigns[0]?.id ?? '');
      this.product.set(c.products[0]?.id ?? '');
    });
    this.refreshAi();
    this.ticker = setInterval(() => this.now.set(Date.now()), 250);

    this.socket = this.sockets.connect('admin');
    this.socket.on('connect', () => {
      this.connected.set(true);
      this.reload();
    });
    this.socket.on('disconnect', () => this.connected.set(false));
    this.socket.on('stats:updated', (s: Stats) => this.stats.set(s));
    this.socket.on('connect', () => this.refreshAi());
    this.socket.on('call:updated', (c: Call) => {
      this.upsertCall(c);
      if (c.id === this.selectedId) this.loadDetail(c.id);
    });
    this.socket.on('agent:updated', (a: Agent) => this.upsertAgent(a));
    this.socket.on('callback:updated', (cb: Callback) => this.upsertCallback(cb));
    this.socket.on('agent:removed', (p: { id: string }) => this.agents.update((list) => list.filter((a) => a.id !== p.id)));
  }

  ngOnDestroy() {
    this.socket?.disconnect();
    if (this.ticker) clearInterval(this.ticker);
  }

  private refreshAi() {
    this.api.aiStatus().subscribe({ next: (s) => this.ai.set(s), error: () => this.ai.set(null) });
  }

  /** Pasa la llamada a la agente IA (o reabre la conversación si ya la tiene). */
  openAi(call: Call, event: Event) {
    event.stopPropagation();
    this.message.set('');
    this.aiCallId.set(call.id);
  }

  closeAi() {
    this.aiCallId.set(null);
  }

  winner(call: Call): string {
    if (call.winnerName) return call.transferredAt ? `${call.winnerName} (desde ${call.aiName ?? this.aiName()})` : call.winnerName;
    return call.handledByAi && (call.status === 'WITH_AI' || call.status === 'COMPLETED') ? `${call.aiName ?? this.aiName()} (IA)` : '—';
  }

  private reload() {
    this.api.stats().subscribe((s) => this.stats.set(s));
    this.api.calls().subscribe((c) => this.calls.set(c));
    this.api.agents().subscribe((a) => this.agents.set(a));
    this.api.callbacks().subscribe((c) => this.callbacks.set(c));
  }

  private upsertCallback(cb: Callback) {
    this.callbacks.update((list) => {
      const i = list.findIndex((c) => c.id === cb.id);
      if (i >= 0) {
        const copy = [...list];
        copy[i] = cb;
        return copy;
      }
      return [cb, ...list].slice(0, 250);
    });
  }

  private upsertCall(call: Call) {
    this.calls.update((list) => {
      const i = list.findIndex((c) => c.id === call.id);
      if (i >= 0) {
        const copy = [...list];
        copy[i] = call;
        return copy;
      }
      return [call, ...list].slice(0, MAX_CALLS);
    });
  }

  private upsertAgent(agent: Agent) {
    this.agents.update((list) => {
      const i = list.findIndex((a) => a.id === agent.id);
      if (i >= 0) {
        const copy = [...list];
        copy[i] = agent;
        return copy;
      }
      return [...list, agent];
    });
  }

  // ---- simulador de llamadas entrantes (hace las veces del webhook del proveedor)

  onCampaign(e: Event) {
    this.campaign.set((e.target as HTMLSelectElement).value);
  }

  onProduct(e: Event) {
    this.product.set((e.target as HTMLSelectElement).value);
  }

  simulate() {
    this.lastProviderCallId = `SIM-${crypto.randomUUID()}`;
    this.send(this.lastProviderCallId);
  }

  resendLast() {
    if (this.lastProviderCallId) this.send(this.lastProviderCallId);
  }

  private send(providerCallId: string) {
    const digits = String(Math.floor(Math.random() * 9_000_000) + 1_000_000);
    this.api
      .inbound({
        providerCallId,
        from: `+1305${digits}`,
        campaignId: this.campaign(),
        product: this.product(),
        providerConnectMs: 80 + Math.floor(Math.random() * 300),
      })
      .subscribe({
        next: (r) =>
          this.message.set(
            r.duplicate
              ? 'Evento duplicado: el sistema lo reconoció y no volvió a procesar la llamada.'
              : `Llamada ${r.call.id.slice(0, 8)} creada · ${r.call.agentsNotified} agentes notificados.`,
          ),
        error: (err) => this.message.set(err.error?.message ?? 'No se pudo simular la llamada'),
      });
  }

  onRacers(e: Event) {
    this.racers.set(Number((e.target as HTMLSelectElement).value));
  }

  /** Entra una llamada y varios agentes la aceptan en el mismo instante: debe ganar uno solo. */
  race() {
    this.running.set('race');
    this.simLines.set([]);
    this.api.race({ campaignId: this.campaign(), product: this.product(), racers: this.racers() }).subscribe({
      next: (r) => {
        this.running.set(null);
        const lost = r.results.filter((x) => x.outcome !== 'ASSIGNED');
        this.simLines.set([
          `${r.racers} agentes aceptaron a la vez (${formatMs(r.durationMs)}): ${r.assigned === 1 ? 'ganó uno solo' : 'ERROR, ganaron ' + r.assigned}.`,
          `Ganó ${r.winner?.agentName ?? '—'} en ${formatMs(r.winner?.ms)}.`,
          ...lost.map((x) => `${x.agentName}: ${x.outcome === 'ALREADY_TAKEN' ? 'ya fue tomada' : x.outcome} (${formatMs(x.ms)})`),
          'La llamada quedó asignada: termínala desde la tabla.',
        ]);
      },
      error: (err) => {
        this.running.set(null);
        this.simLines.set([err.error?.message ?? 'No se pudo ejecutar la carrera']);
      },
    });
  }

  /** Entran `count` llamadas al mismo tiempo, como una ráfaga de webhooks del proveedor. */
  burst(count: number) {
    this.running.set('burst');
    this.simLines.set([]);
    this.api.burst({ campaignId: this.campaign(), product: this.product(), count }).subscribe({
      next: (r) => {
        this.running.set(null);
        const states = Object.entries(r.byStatus).map(([s, n]) => `${n} ${this.callLabel[s as keyof typeof this.callLabel] ?? s}`).join(' · ');
        this.simLines.set([
          `${r.count} llamadas en ${formatMs(r.durationMs)} (${r.callsPerSecond} por segundo), ${r.errors} errores.`,
          `Cada petición tardó: p50 ${formatMs(r.latencyMs.p50)} · p95 ${formatMs(r.latencyMs.p95)} · p99 ${formatMs(r.latencyMs.p99)} · máx ${formatMs(r.latencyMs.max)}.`,
          `Estado ahora: ${states || '—'}.`,
        ]);
      },
      error: (err) => {
        this.running.set(null);
        this.simLines.set([err.error?.message ?? 'No se pudo ejecutar la ráfaga']);
      },
    });
  }

  /** Latencia simulada con la que se le entrega el timbre a un agente. */
  onLatency(agent: Agent, e: Event) {
    const ms = Number((e.target as HTMLSelectElement).value);
    this.api.setLatency(agent.id, ms).subscribe({
      error: (err) => this.message.set(err.error?.message ?? 'No se pudo cambiar la latencia'),
    });
  }

  hangup(call: Call, event: Event) {
    event.stopPropagation();
    const by = call.status === 'RINGING' || call.status === 'QUEUED' ? 'prospect' : 'agent';
    this.api.hangup(call.id, by).subscribe({
      error: (err) => this.message.set(err.error?.message ?? 'No se pudo colgar'),
    });
  }

  // ---- detalle de una llamada

  open(call: Call) {
    this.selectedId = call.id;
    this.loadDetail(call.id);
  }

  close() {
    this.selectedId = null;
    this.selected.set(null);
  }

  private loadDetail(id: string) {
    this.api.callDetail(id).subscribe((d) => {
      if (this.selectedId === id) this.selected.set(d);
    });
  }

  /** Tiempo desde la entrada hasta la asignación; mientras la llamada sigue abierta, corre en vivo. */
  untilAssignment(call: Call): number | null {
    if (call.status === 'QUEUED' || call.status === 'RINGING' || call.status === 'RECEIVED') {
      return this.now() - new Date(call.receivedAt).getTime();
    }
    return call.assignmentMs;
  }

  /** Tiempo que lleva timbrando (en vivo) o el que timbró en total. */
  ring(call: Call): number | null {
    if (call.status === 'RINGING' && call.ringingAt) return this.now() - new Date(call.ringingAt).getTime();
    return call.ringMs;
  }

  /** Milisegundos desde el inicio de la llamada hasta el evento, para leer la línea de tiempo. */
  offset(d: CallDetail, at: string): string {
    const start = new Date(d.call.receivedAt).getTime();
    return `+${Math.max(0, new Date(at).getTime() - start)} ms`;
  }

  detailText(detail: Record<string, unknown>): string {
    const entries = Object.entries(detail);
    return entries.length ? entries.map(([k, v]) => `${k}: ${v}`).join(' · ') : '';
  }
}
