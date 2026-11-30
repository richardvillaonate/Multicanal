import { AgentStatus, CallStatus, CallbackOutcome, CallbackReason, CallbackStatus } from './models';

export const CALL_STATUS_LABEL: Record<CallStatus, string> = {
  RECEIVED: 'Recibida',
  QUEUED: 'En cola',
  RINGING: 'Timbrando',
  ASSIGNED: 'Asignada',
  WITH_AI: 'Con agente IA',
  COMPLETED: 'Completada',
  NO_ANSWER: 'Sin respuesta',
  NO_AGENTS: 'Sin agentes',
  ABANDONED: 'Colgó el prospecto',
};

export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  AVAILABLE: 'Disponible',
  BUSY: 'Ocupado',
  DISCONNECTED: 'Desconectado',
};

export const AGENT_STATUSES: AgentStatus[] = ['AVAILABLE', 'BUSY', 'DISCONNECTED'];

export const EVENT_LABEL: Record<string, string> = {
  CALL_RECEIVED: 'Llamada recibida',
  DUPLICATE_WEBHOOK: 'Evento duplicado ignorado',
  CALL_QUEUED: 'En cola: no había agentes disponibles',
  DISTRIBUTION_STARTED: 'Distribución iniciada',
  AGENT_NOTIFIED: 'Agente notificado',
  AGENT_ACKED: 'Su navegador confirmó que le llegó',
  AGENT_REJECTED: 'Agente rechazó',
  AGENT_DISCONNECTED: 'Agente se desconectó',
  CLAIM_REJECTED: 'Intento tardío rechazado',
  CALL_ASSIGNED: 'Llamada asignada',
  ATTEMPT_CANCELLED: 'Intento cancelado',
  ATTEMPT_MISSED: 'Intento sin respuesta',
  CALL_NO_AGENTS: 'Sin agentes disponibles',
  CALL_NO_ANSWER: 'Nadie contestó',
  CALL_ABANDONED: 'El prospecto colgó',
  CALL_TO_AI: 'Enviada al agente IA',
  CALL_TRANSFERRED: 'Transferida de la IA a los agentes',
  CALL_COMPLETED: 'Llamada terminada',
  CALLBACK_RETURNED: 'El prospecto volvió a llamar: se cerró su devolución',
  PROVIDER_ERROR: 'Falló el proveedor telefónico',
};

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTime(iso: string | null | undefined, withMs = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const base = d.toLocaleTimeString('es-CO', { hour12: false });
  return withMs ? `${base}.${String(d.getMilliseconds()).padStart(3, '0')}` : base;
}

export const ATTEMPT_LABEL: Record<string, string> = {
  RINGING: 'Sonando',
  ACCEPTED: 'Aceptó',
  REJECTED: 'Rechazó',
  CANCELLED: 'Cancelada',
  MISSED: 'Sin respuesta',
};

export const CALLBACK_STATUS_LABEL: Record<CallbackStatus, string> = {
  PENDING: 'Por devolver',
  CLAIMED: 'Tomada',
  DONE: 'Resuelta',
  RETURNED: 'Volvió a llamar',
  CANCELLED: 'Cancelada',
  EXPIRED: 'Vencida',
};

export const CALLBACK_REASON_LABEL: Record<CallbackReason, string> = {
  NO_AGENTS: 'No había agentes',
  NO_ANSWER: 'Nadie contestó',
  ABANDONED: 'Colgó esperando',
};

export const CALLBACK_OUTCOME_LABEL: Record<CallbackOutcome, string> = {
  CONTACTED_INTERESTED: 'Hablé: interesado',
  CONTACTED_NOT_INTERESTED: 'Hablé: no interesado',
  NO_ANSWER: 'No contestó',
  WRONG_NUMBER: 'Número equivocado',
  DO_NOT_CONTACT: 'Pidió que no lo contacten',
};

export const CALLBACK_OUTCOMES: CallbackOutcome[] = [
  'CONTACTED_INTERESTED',
  'CONTACTED_NOT_INTERESTED',
  'NO_ANSWER',
  'WRONG_NUMBER',
  'DO_NOT_CONTACT',
];
