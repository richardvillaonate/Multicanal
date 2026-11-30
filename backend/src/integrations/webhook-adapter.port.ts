/**
 * Contrato de ENTRADA con un proveedor telefónico.
 *
 * Cada proveedor manda sus webhooks con su propio formato, su propia firma y espera su propia
 * respuesta (Twilio, TwiML en XML; otros, JSON). Un adaptador traduce todo eso a los eventos de
 * Ecomfy y de vuelta. El motor de distribución solo conoce estos eventos, nunca el formato del proveedor.
 *
 * (El contrato de SALIDA —sonar, cancelar, conectar, colgar— es `TelephonyProvider`.)
 */

export interface WebhookRequest {
  /** URL completa con la que el proveedor llamó (entra en el cálculo de la firma de algunos). */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  /** Cuerpo tal como llegó, byte a byte (algunos proveedores firman el texto exacto). */
  rawBody?: Buffer;
}

/** Llamada entrante, ya en el formato de Ecomfy. */
export interface InboundEvent {
  providerCallId: string;
  from: string;
  /** Número marcado por el prospecto: de él sale la campaña y el producto. */
  to: string;
  providerConnectMs?: number;
}

/** El proveedor avisa que la llamada terminó (colgó, no contestó, falló…). */
export interface EndedEvent {
  providerCallId: string;
}

export interface ProviderReply {
  contentType: string;
  body: string;
}

export type VoiceOutcome = 'accepted' | 'duplicate' | 'rejected';

export interface ProviderWebhookAdapter {
  /** Nombre en la URL: /api/webhooks/<name>/voice */
  readonly name: string;
  /** ¿El webhook realmente viene del proveedor? Si no, se responde 403 y no se procesa nada. */
  verify(req: WebhookRequest): boolean;
  /** Llamada nueva, o null si el evento no es una llamada entrante. */
  parseVoice(body: any): InboundEvent | null;
  /** Fin de llamada, o null si el estado no significa que terminó. */
  parseStatus(body: any): EndedEvent | null;
  /** Qué se le responde al proveedor tras un webhook de llamada entrante. */
  replyVoice(outcome: VoiceOutcome): ProviderReply;
  /** Qué se le responde tras un webhook de estado. */
  replyStatus(): ProviderReply;
}
