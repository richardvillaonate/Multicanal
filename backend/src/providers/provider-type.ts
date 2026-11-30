import { ProviderWebhookAdapter } from '../integrations/webhook-adapter.port';
import { TelephonyProvider } from '../telephony/telephony.port';

/** Valores de configuración de un proveedor ya resueltos (con sus valores por defecto y secretos descifrados). */
export type ProviderConfig = Record<string, string>;

export interface FieldDef {
  key: string;
  label: string;
  /** Se guarda cifrado y la API nunca lo devuelve. */
  secret?: boolean;
  required?: boolean;
  /** Se muestra en «opciones avanzadas». */
  advanced?: boolean;
  kind?: 'text' | 'url' | 'number';
  placeholder?: string;
  help?: string;
  default?: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

/**
 * Un TIPO de proveedor (Twilio, Telnyx…): sus campos de configuración y cómo crear sus adaptadores.
 * En el administrador se crean INSTANCIAS de un tipo (por ejemplo, dos cuentas de Twilio), cada una con
 * sus credenciales. Sumar un tipo nuevo es escribir esto y registrarlo; el motor no cambia.
 */
export interface ProviderType {
  type: string;
  label: string;
  description: string;
  fields: FieldDef[];
  /** Con este proveedor hace falta el teléfono de cada agente para poder conectarle la llamada. */
  requiresAgentPhone: boolean;
  /** Salida: contestar, sonar, conectar y colgar. */
  createTelephony(cfg: ProviderConfig): TelephonyProvider;
  /** Entrada: webhooks del proveedor. Los tipos sin webhooks (el simulador) no lo definen. */
  createWebhook?(cfg: ProviderConfig): ProviderWebhookAdapter;
  /** Comprueba que las credenciales sirven, sin afectar a ninguna llamada. */
  test(cfg: ProviderConfig): Promise<TestResult>;
}

/** Campo común a los proveedores con webhooks: la URL pública con la que llaman a Ecomfy. */
export const PUBLIC_BASE_URL_FIELD: FieldDef = {
  key: 'publicBaseUrl',
  label: 'URL pública del backend',
  kind: 'url',
  required: true,
  placeholder: 'https://ecomfy.ejemplo.com',
  help: 'La que usa el proveedor para llamar a los webhooks. Debe ser la URL externa exacta (entra en la firma de Twilio).',
};
