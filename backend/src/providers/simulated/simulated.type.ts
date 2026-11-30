import { ProviderType } from '../provider-type';
import { SimulatedTelephony } from './simulated.telephony';

export const simulatedType: ProviderType = {
  type: 'simulated',
  label: 'Simulado',
  description: 'Sin telefonía real: las llamadas entran por el panel. Sirve para desarrollar, probar y hacer demos.',
  fields: [],
  requiresAgentPhone: false,
  createTelephony: () => new SimulatedTelephony(),
  test: async () => ({ ok: true, message: 'No requiere credenciales' }),
};
