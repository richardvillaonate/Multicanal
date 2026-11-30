import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  Agent,
  AgentStatus,
  Call,
  CallDetail,
  Catalog,
  ActivationResult,
  AiDocument,
  AiPublicStatus,
  AiSayReply,
  AiVoiceReply,
  Caller,
  CallerMe,
  AiFacts,
  AiHealth,
  AiMessage,
  AiOptions,
  AiReply,
  AiSettings,
  AiStatus,
  BulkResult,
  CatalogItem,
  IntegrationStatus,
  Provider,
  ProviderChange,
  ProviderTypeInfo,
  RingingCall,
  Role,
  Session,
  Stats,
  BurstResult,
  Callback,
  CallbackOutcome,
  RaceResult,
} from './models';

const BASE = '/api';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  login(role: Role, username: string, password: string) {
    const path = role === 'admin' ? 'admin' : role === 'agent' ? 'agent' : 'caller';
    return this.http.post<Session>(`${BASE}/auth/${path}/login`, { username, password });
  }

  catalog() {
    return this.http.get<Catalog>(`${BASE}/catalog`);
  }

  integrationStatus() {
    return this.http.get<IntegrationStatus>(`${BASE}/integrations/status`);
  }

  providerTypes() {
    return this.http.get<ProviderTypeInfo[]>(`${BASE}/providers/types`);
  }

  providers() {
    return this.http.get<Provider[]>(`${BASE}/providers`);
  }

  providerChanges() {
    return this.http.get<ProviderChange[]>(`${BASE}/providers/changes?limit=15`);
  }

  createProvider(body: { type: string; name: string; slug?: string; config: Record<string, string> }) {
    return this.http.post<Provider>(`${BASE}/providers`, body);
  }

  updateProvider(id: string, body: { name?: string; config?: Record<string, string> }) {
    return this.http.patch<Provider>(`${BASE}/providers/${id}`, body);
  }

  activateProvider(id: string, force: boolean) {
    return this.http.post<ActivationResult>(`${BASE}/providers/${id}/activate`, { force });
  }

  testProvider(id: string) {
    return this.http.post<{ ok: boolean; message: string }>(`${BASE}/providers/${id}/test`, {});
  }

  deleteProvider(id: string) {
    return this.http.delete<void>(`${BASE}/providers/${id}`);
  }

  // ---- agente IA (Leia)
  aiStatus() {
    return this.http.get<AiStatus>(`${BASE}/ai/status`);
  }
  aiHealth() {
    return this.http.get<AiHealth>(`${BASE}/ai/health`);
  }
  aiOptions() {
    return this.http.get<AiOptions>(`${BASE}/ai/options`);
  }
  aiSettings() {
    return this.http.get<AiSettings>(`${BASE}/ai/settings`);
  }
  updateAiSettings(body: Partial<Omit<AiSettings, 'defaults'>>) {
    return this.http.patch<AiSettings>(`${BASE}/ai/settings`, body);
  }
  aiTestLlm() {
    return this.http.post<{ ok: boolean; message: string; reply?: string; latencyMs: number }>(`${BASE}/ai/test/llm`, {});
  }
  aiTestTts() {
    return this.http.post<{ ok: boolean; message: string; bytes?: number; latencyMs: number }>(`${BASE}/ai/test/tts`, {});
  }
  aiAsk(text: string, campaignId?: string) {
    return this.http.post<{ reply: AiReply; facts: AiFacts }>(`${BASE}/ai/ask`, { text, campaignId });
  }
  /** Audio (mp3) de un texto, con la voz de Leia. */
  aiSpeech(text: string) {
    return this.http.post(`${BASE}/ai/speech`, { text }, { responseType: 'blob' });
  }
  aiDocuments() {
    return this.http.get<AiDocument[]>(`${BASE}/ai/documents`);
  }
  aiDocument(id: string) {
    return this.http.get<AiDocument>(`${BASE}/ai/documents/${id}`);
  }
  createAiDocument(body: { title: string; content: string; campaignId?: string; active?: boolean; sourceName?: string }) {
    return this.http.post<AiDocument>(`${BASE}/ai/documents`, body);
  }
  updateAiDocument(id: string, body: { title?: string; content?: string; campaignId?: string; active?: boolean }) {
    return this.http.patch<AiDocument>(`${BASE}/ai/documents/${id}`, body);
  }
  deleteAiDocument(id: string) {
    return this.http.delete<void>(`${BASE}/ai/documents/${id}`);
  }
  aiStart(callId: string) {
    return this.http.post<{ call: Call; messages: AiMessage[]; facts: AiFacts; settings: { name: string; speak: boolean } }>(
      `${BASE}/ai/calls/${callId}/start`,
      {},
    );
  }
  /** Lo que dice la persona por el micrófono (audio): se transcribe y la agente responde. */
  aiVoice(callId: string, audio: Blob) {
    return this.http.post<AiVoiceReply>(`${BASE}/ai/calls/${callId}/voice`, audio, {
      headers: { 'Content-Type': audio.type || 'audio/webm' },
    });
  }
  aiMessages(callId: string) {
    return this.http.get<{ messages: AiMessage[] }>(`${BASE}/ai/calls/${callId}/messages`);
  }
  aiSay(callId: string, text: string) {
    return this.http.post<AiSayReply>(`${BASE}/ai/calls/${callId}/messages`, { text });
  }
  /** «Quiero hablar con un agente»: la llamada sale de la agente IA y vuelve a sonar a los agentes. */
  aiTransfer(callId: string) {
    return this.http.post<AiSayReply>(`${BASE}/ai/calls/${callId}/transfer`, {});
  }

  // ---- llamantes (administrador)
  callers() {
    return this.http.get<Caller[]>(`${BASE}/callers`);
  }
  createCaller(body: { name: string; username: string; password: string; phone?: string }) {
    return this.http.post<Caller>(`${BASE}/callers`, body);
  }
  updateCaller(id: string, body: Partial<{ name: string; username: string; password: string; phone: string; active: boolean }>) {
    return this.http.patch<Caller>(`${BASE}/callers/${id}`, body);
  }
  deleteCaller(id: string) {
    return this.http.delete<void>(`${BASE}/callers/${id}`);
  }

  // ---- lo que hace el llamante desde su pantalla
  callerMe() {
    return this.http.get<CallerMe>(`${BASE}/caller/me`);
  }
  callerAi() {
    return this.http.get<AiPublicStatus>(`${BASE}/caller/ai`);
  }
  callerPlace(body: { campaignId: string; product: string; withAi?: boolean }) {
    return this.http.post<{ call: Call; messages?: AiMessage[]; settings?: { name: string; speak: boolean } }>(`${BASE}/caller/calls`, body);
  }
  callerHangup(callId: string) {
    return this.http.post<{ call: Call }>(`${BASE}/caller/calls/${callId}/hangup`, {});
  }

  stats() {
    return this.http.get<Stats>(`${BASE}/stats`);
  }

  agents() {
    return this.http.get<Agent[]>(`${BASE}/agents`);
  }

  agent(id: string) {
    return this.http.get<Agent>(`${BASE}/agents/${id}`);
  }

  createAgent(body: {
    name: string;
    username: string;
    password: string;
    phone?: string;
    campaigns: string[];
    products: string[];
    status?: AgentStatus;
  }) {
    return this.http.post<Agent>(`${BASE}/agents`, body);
  }

  updateAgent(
    id: string,
    body: Partial<{
      name: string;
      username: string;
      password: string;
      status: AgentStatus;
      campaigns: string[];
      products: string[];
      phone: string;
      active: boolean;
    }>,
  ) {
    return this.http.patch<Agent>(`${BASE}/agents/${id}`, body);
  }

  deleteAgent(id: string) {
    return this.http.delete<void>(`${BASE}/agents/${id}`);
  }

  bulkAgents(ids: string[], action: 'delete' | 'enable' | 'disable') {
    return this.http.post<BulkResult>(`${BASE}/agents/bulk`, { ids, action });
  }

  // ---- campañas y productos
  catalogItems(kind: 'campaigns' | 'products') {
    return this.http.get<CatalogItem[]>(`${BASE}/${kind}`);
  }

  createCatalogItem(kind: 'campaigns' | 'products', body: { id: string; name: string; active: boolean }) {
    return this.http.post<CatalogItem>(`${BASE}/${kind}`, body);
  }

  updateCatalogItem(kind: 'campaigns' | 'products', id: string, body: { name?: string; active?: boolean }) {
    return this.http.patch<CatalogItem>(`${BASE}/${kind}/${encodeURIComponent(id)}`, body);
  }

  deleteCatalogItem(kind: 'campaigns' | 'products', id: string) {
    return this.http.delete<void>(`${BASE}/${kind}/${encodeURIComponent(id)}`);
  }

  ringing(agentId: string) {
    return this.http.get<RingingCall[]>(`${BASE}/agents/${agentId}/ringing`);
  }

  calls() {
    return this.http.get<Call[]>(`${BASE}/calls?limit=200`);
  }

  callDetail(id: string) {
    return this.http.get<CallDetail>(`${BASE}/calls/${id}`);
  }

  /** Hace las veces del webhook que enviaría el proveedor telefónico. */
  inbound(body: {
    providerCallId: string;
    from: string;
    campaignId: string;
    product: string;
    providerConnectMs: number;
  }) {
    return this.http.post<{ call: Call; duplicate: boolean }>(`${BASE}/calls/inbound`, body);
  }

  hangup(callId: string, by: 'prospect' | 'agent') {
    return this.http.post<{ call: Call }>(`${BASE}/calls/${callId}/hangup`, { by });
  }

  // ---- simulador del panel

  race(body: { campaignId: string; product: string; racers: number }) {
    return this.http.post<RaceResult>(`${BASE}/simulator/race`, body);
  }

  burst(body: { campaignId: string; product: string; count: number }) {
    return this.http.post<BurstResult>(`${BASE}/simulator/burst`, body);
  }

  setLatency(agentId: string, ms: number) {
    return this.http.put<Agent>(`${BASE}/simulator/agents/${agentId}/latency`, { ms });
  }

  // ---- devoluciones de llamada

  callbacks() {
    return this.http.get<Callback[]>(`${BASE}/callbacks`);
  }

  claimCallback(id: string) {
    return this.http.post<Callback>(`${BASE}/callbacks/${id}/claim`, {});
  }

  releaseCallback(id: string) {
    return this.http.post<Callback>(`${BASE}/callbacks/${id}/release`, {});
  }

  completeCallback(id: string, outcome: CallbackOutcome) {
    return this.http.post<Callback>(`${BASE}/callbacks/${id}/complete`, { outcome });
  }
}
