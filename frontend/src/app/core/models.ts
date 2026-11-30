export type AgentStatus = 'AVAILABLE' | 'BUSY' | 'DISCONNECTED';

export type CallStatus =
  | 'RECEIVED'
  | 'QUEUED'
  | 'RINGING'
  | 'ASSIGNED'
  | 'WITH_AI'
  | 'COMPLETED'
  | 'NO_ANSWER'
  | 'NO_AGENTS'
  | 'ABANDONED';

export type Role = 'admin' | 'agent' | 'caller';

export interface Session {
  token: string;
  role: Role;
  agentId?: string;
  callerId?: string;
  name?: string;
}

export interface Agent {
  id: string;
  name: string;
  username: string | null;
  phone: string | null;
  active: boolean;
  status: AgentStatus;
  campaigns: string[];
  products: string[];
  createdAt: string;
  callsReceived: number;
  callsAccepted: number;
  currentCallId: string | null;
  /** Latencia simulada con la que se le entrega el timbre (0 = ninguna). */
  simLatencyMs: number;
  /** Promedio de lo que tarda su consola en confirmar que le llegó el timbre. */
  avgAckMs: number | null;
}

/** Resultado de «Carrera»: varios agentes aceptan la misma llamada a la vez. */
export interface RaceResult {
  callId: string;
  racers: number;
  durationMs: number;
  assigned: number;
  winner: { agentId: string; agentName: string; ms: number } | null;
  results: { agentId: string; agentName: string; outcome: string; ms: number }[];
}

/** Resultado de «Ráfaga»: entran muchas llamadas al mismo tiempo. */
export interface BurstResult {
  count: number;
  errors: number;
  durationMs: number;
  callsPerSecond: number;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
  byStatus: Record<string, number>;
}

export interface Call {
  id: string;
  providerCallId: string;
  from: string;
  campaignId: string;
  campaignName: string;
  product: string;
  status: CallStatus;
  receivedAt: string;
  queueDeadline: string | null;
  ringingAt: string | null;
  ringDeadline: string | null;
  assignedAt: string | null;
  endedAt: string | null;
  winnerAgentId: string | null;
  winnerName: string | null;
  handledByAi: boolean;
  aiName: string | null;
  transferredAt: string | null;
  callerId: string | null;
  callerName: string | null;
  assignmentMs: number | null;
  ringMs: number | null;
  providerConnectMs: number | null;
  agentsNotified: number;
}

export interface Stats {
  incoming: number;
  distributing: number;
  queued: number;
  assigned: number;
  unanswered: number;
  agentsAvailable: number;
  agentsBusy: number;
  agentsDisconnected: number;
  avgAssignmentMs: number | null;
  p95AssignmentMs: number | null;
  p99AssignmentMs: number | null;
  avgNotifyMs: number | null;
  avgAckMs: number | null;
  p95AckMs: number | null;
  ackRate: number | null;
  avgQueueMs: number | null;
  aiHandled: number;
  noAgents: number;
  abandoned: number;
  claimsLost: number;
  answerRate: number | null;
  duplicateWebhooks: number;
  completedWithAgent: number;
  avgDurationMs: number | null;
  billable: number;
  billableRate: number | null;
  callbacksPending: number;
  callbacksClaimed: number;
  callbacksDone: number;
  callbacksReturned: number;
  callbacksContacted: number;
}

export type CallbackStatus = 'PENDING' | 'CLAIMED' | 'DONE' | 'RETURNED' | 'CANCELLED' | 'EXPIRED';
export type CallbackReason = 'NO_AGENTS' | 'NO_ANSWER' | 'ABANDONED';
export type CallbackOutcome = 'CONTACTED_INTERESTED' | 'CONTACTED_NOT_INTERESTED' | 'NO_ANSWER' | 'WRONG_NUMBER' | 'DO_NOT_CONTACT';

/** Un prospecto que llamó y no se pudo atender: alguien debe devolverle la llamada. */
export interface Callback {
  id: string;
  callId: string;
  from: string;
  campaignId: string;
  campaignName: string;
  product: string;
  reason: CallbackReason;
  status: CallbackStatus;
  outcome: CallbackOutcome | null;
  agentId: string | null;
  agentName: string | null;
  returnedCallId: string | null;
  createdAt: string;
  claimedAt: string | null;
  doneAt: string | null;
}

/** Lo activo: se ofrece en los selectores (por ejemplo, el simulador de llamadas). */
export interface Catalog {
  campaigns: { id: string; name: string }[];
  products: { id: string; name: string }[];
}

/** Una campaña o un producto tal como se gestiona en el administrador. */
export interface CatalogItem {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  usage: { agents: number; calls: number; numbers: number };
}

export interface BulkResult {
  done: number;
  skipped: { id: string; name: string; reason: string }[];
}

export interface Attempt {
  agentId: string;
  agentName: string;
  status: string;
  notifiedAt: string | null;
  respondedAt: string | null;
}

export interface CallEvent {
  type: string;
  agentId: string | null;
  agentName: string | null;
  detail: Record<string, unknown>;
  at: string;
}

export interface CallDetail {
  call: Call;
  aiMessages?: AiMessage[];
  attempts: Attempt[];
  events: CallEvent[];
}

export interface RingingCall {
  callId: string;
  from: string;
  campaignId: string;
  product: string;
  ringingAt: string;
  ringDeadline: string;
  /** Cuánto esperó la llamada (en cola) antes de empezar a sonar. */
  waitedMs?: number;
  /** La llamada viene de la agente IA: la persona pidió hablar con un agente. */
  fromAi?: boolean;
}

export interface AckResponse {
  ok: boolean;
  code?: string;
  call?: Call;
}

export interface IntegrationStatus {
  active: string | null;
  activeName: string | null;
  activeType: string | null;
  ready: boolean;
  requiresAgentPhone: boolean;
  agentsWithoutPhone: number;
  callsInProgress: number;
  providers: { name: string; label: string; type: string; active: boolean; ready: boolean; missing: string[]; webhooks: string[] }[];
}

export interface ProviderField {
  key: string;
  label: string;
  secret?: boolean;
  required?: boolean;
  advanced?: boolean;
  kind?: 'text' | 'url' | 'number';
  placeholder?: string;
  help?: string;
  default?: string;
}

export interface ProviderTypeInfo {
  type: string;
  label: string;
  description: string;
  requiresAgentPhone: boolean;
  hasWebhooks: boolean;
  fields: ProviderField[];
}

export interface Provider {
  id: string;
  slug: string;
  type: string;
  typeLabel: string;
  name: string;
  active: boolean;
  system: boolean;
  ready: boolean;
  missing: string[];
  problems: string[];
  config: Record<string, string>;
  secrets: Record<string, { set: boolean; hint: string | null }>;
  webhooks: string[];
  requiresAgentPhone: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderChange {
  id: number;
  at: string;
  action: string;
  providerSlug: string | null;
  detail: Record<string, unknown>;
}

export interface ActivationResult {
  provider: Provider;
  warnings: { callsInProgress: number; agentsWithoutPhone: number };
}

// ---------------------------------------------------------------- agente IA (Leia)

export interface AiStatus {
  serverEnabled: boolean;
  enabled: boolean;
  ready: boolean;
  name: string;
  model: string;
  voice: string;
  speak: boolean;
  urls: { ollama: string; kokoro: string; whisper: string };
  sttModel: string;
  documents: { total: number; active: number; chunks: number };
  load: { llm: { running: number; waiting: number }; tts: { running: number; waiting: number } };
}

export interface AiSettings {
  enabled: boolean;
  name: string;
  speak: boolean;
  voice: string;
  model: string;
  llmTimeoutS: number;
  greeting: string;
  instructions: string;
  fallbackText: string;
  defaults: { voice: string; model: string; llmTimeoutS: number; greeting: string; instructions: string; fallbackText: string };
}

export interface AiHealth {
  serverEnabled: boolean;
  llm?: { ok: boolean; message: string };
  tts?: { ok: boolean; message: string };
  stt?: { ok: boolean; message: string };
}

export interface AiOptions {
  models: string[];
  voices: string[];
}

export interface AiDocument {
  id: string;
  title: string;
  campaignId: string | null;
  campaignName: string | null;
  active: boolean;
  sourceName: string | null;
  chars: number;
  chunks: number;
  createdAt: string;
  updatedAt: string;
  content?: string;
}

export interface AiMessage {
  id: number;
  role: 'caller' | 'agent';
  text: string;
  source: 'greeting' | 'llm' | 'fallback' | 'transfer' | null;
  detail: { reason?: string; sources?: string[]; latencyMs?: number };
  at: string;
}

export interface AiFacts {
  campaign: string;
  product: string;
  time: string;
  agentsAvailable: number;
  agentsBusy: number;
  callsWaiting: number;
  elapsedSeconds: number;
}

export interface AiReply {
  text: string;
  source: 'greeting' | 'llm' | 'fallback';
  reason?: string;
  sources: string[];
  latencyMs: number;
}

/** Persona que llama desde el navegador (rol «llamante»). */
export interface Caller {
  id: string;
  name: string;
  username: string;
  phone: string | null;
  active: boolean;
  createdAt: string;
  calls: number;
  currentCallId: string | null;
}

export interface CallerMe {
  caller: { id: string; name: string; phone: string };
  call: Call | null;
}

export interface AiPublicStatus {
  ready: boolean;
  name: string;
  speak: boolean;
}

/** Respuesta a lo que dijo la persona por el micrófono: lo que se entendió y lo que contestó la agente. */
export interface AiVoiceReply {
  transcript: string;
  caller: AiMessage;
  reply: AiMessage;
  facts: AiFacts;
  /** La persona pidió un agente y la llamada volvió a sonar a los agentes. */
  transferred: boolean;
  call: Call | null;
}

/** Respuesta de la agente IA a lo que dijo la persona (por texto). */
export interface AiSayReply {
  caller?: AiMessage;
  reply: AiMessage;
  facts: AiFacts;
  transferred: boolean;
  call: Call | null;
}
