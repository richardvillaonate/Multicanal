export const AGENT_STATUSES = ['AVAILABLE', 'BUSY', 'DISCONNECTED'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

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

export type AttemptStatus = 'RINGING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED' | 'MISSED';

/** Catálogo inicial: se crea una sola vez; después se gestiona desde el administrador. */
export const SEED_PRODUCTS = [
  { id: 'AUTO', name: 'Auto' },
  { id: 'SALUD', name: 'Salud' },
  { id: 'VIDA', name: 'Vida' },
  { id: 'MEDICARE', name: 'Medicare' },
];

export const SEED_CAMPAIGNS = [
  { id: 'AUTO-FL', name: 'Auto Florida' },
  { id: 'SALUD-TX', name: 'Salud Texas' },
  { id: 'MEDICARE-NAT', name: 'Medicare Nacional' },
];

/** Números publicados en los funnels: a qué campaña y producto corresponde cada uno. */
export const SEED_NUMBERS = [
  { number: '+13055550001', campaignId: 'AUTO-FL', product: 'AUTO' },
  { number: '+17135550002', campaignId: 'SALUD-TX', product: 'SALUD' },
  { number: '+18005550003', campaignId: 'MEDICARE-NAT', product: 'MEDICARE' },
];
