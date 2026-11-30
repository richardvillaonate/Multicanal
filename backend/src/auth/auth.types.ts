export type Role = 'admin' | 'agent' | 'caller';

export interface AuthUser {
  role: Role;
  /** Solo para agentes: el agente al que pertenece la sesión. */
  agentId?: string;
  /** Solo para llamantes: la persona a la que pertenece la sesión. */
  callerId?: string;
  name?: string;
}

export interface LoginResponse {
  token: string;
  role: Role;
  agentId?: string;
  callerId?: string;
  name?: string;
}
