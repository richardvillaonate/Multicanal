export interface RingRequest {
  callId: string;
  providerCallId: string;
  agentId: string;
  /** Teléfono del agente en formato E.164, si lo tiene. */
  agentPhone?: string | null;
}

export interface BridgeRequest {
  callId: string;
  providerCallId: string;
  agentId: string;
  /** Teléfono del agente en formato E.164, si lo tiene. */
  agentPhone?: string | null;
}

/**
 * Lo único que el negocio le pide a un proveedor de telefonía.
 * Twilio, Telnyx u otro se enchufan implementando esta clase; el motor de
 * distribución no conoce ningún SDK.
 *
 * Los métodos pueden lanzar error (el proveedor cayó, credenciales malas, el agente no tiene
 * teléfono…). El motor lo registra como evento PROVIDER_ERROR en la llamada y sigue: una falla del
 * proveedor no puede dejar la asignación a medias.
 */
export abstract class TelephonyProvider {
  /** Contesta la llamada entrante y mantiene al prospecto en línea mientras suena en los agentes. */
  abstract answer(providerCallId: string): Promise<void>;
  /** Hace sonar la llamada entrante en el agente. */
  abstract ring(req: RingRequest): Promise<void>;
  /** Deja de sonar en el agente (otro ganó, venció el tiempo o el prospecto colgó). */
  abstract cancelRing(req: RingRequest): Promise<void>;
  /** Conecta al prospecto con el agente que ganó. */
  abstract bridge(req: BridgeRequest): Promise<void>;
  /** Corta la llamada del lado del proveedor. */
  abstract hangup(providerCallId: string): Promise<void>;
}
