import { ProviderConfig } from '../provider-type';
import { BridgeRequest, RingRequest, TelephonyProvider } from '../../telephony/telephony.port';

/**
 * Salida hacia Telnyx (Call Control API v2: https://developers.telnyx.com/api/call-control).
 *
 * Igual que con Twilio, el prospecto espera en línea y solo se marca al agente que gana, así que
 * `ring` y `cancelRing` no hacen nada. A diferencia de Twilio, aquí la llamada entrante hay que contestarla
 * con una orden (`answer`): el webhook no puede llevar instrucciones en la respuesta.
 */
export class TelnyxTelephony extends TelephonyProvider {
  constructor(private readonly cfg: ProviderConfig) {
    super();
  }

  async answer(providerCallId: string): Promise<void> {
    await this.action(providerCallId, 'answer', {});
  }

  async ring(_req: RingRequest): Promise<void> {}
  async cancelRing(_req: RingRequest): Promise<void> {}

  /** Transfiere la llamada del prospecto al teléfono del agente que ganó. */
  async bridge(req: BridgeRequest): Promise<void> {
    if (!req.agentPhone) throw new Error('El agente no tiene teléfono configurado: no se puede conectar la llamada');
    await this.action(req.providerCallId, 'transfer', { to: req.agentPhone });
  }

  async hangup(providerCallId: string): Promise<void> {
    await this.action(providerCallId, 'hangup', {});
  }

  /** POST /v2/calls/{call_control_id}/actions/{acción} */
  private async action(callControlId: string, action: string, body: Record<string, unknown>) {
    const { apiKey: key, apiBase: base } = this.cfg;
    if (!key) throw new Error('Falta la API key de Telnyx');
    const res = await fetch(`${base}/v2/calls/${encodeURIComponent(callControlId)}/actions/${action}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Telnyx respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
