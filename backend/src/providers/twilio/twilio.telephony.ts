import { ProviderConfig } from '../provider-type';
import { BridgeRequest, RingRequest, TelephonyProvider } from '../../telephony/telephony.port';

const xmlEscape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Salida hacia Twilio (REST API de llamadas).
 *
 * Diseño: el prospecto queda en línea (TwiML del webhook) mientras suena en las consolas de los agentes.
 * Solo cuando un agente gana se le marca a su teléfono, modificando la llamada viva del prospecto.
 * Por eso `ring` y `cancelRing` no hacen nada aquí: «sonar» es la notificación de la consola, y no se
 * marca a ningún teléfono hasta que haya ganador.
 */
export class TwilioTelephony extends TelephonyProvider {
  constructor(private readonly cfg: ProviderConfig) {
    super();
  }

  /** Contestar ya lo hizo el TwiML con el que respondimos al webhook. */
  async answer(): Promise<void> {}
  async ring(_req: RingRequest): Promise<void> {}
  async cancelRing(_req: RingRequest): Promise<void> {}

  /** Redirige la llamada del prospecto para que marque al teléfono del agente que ganó. */
  async bridge(req: BridgeRequest): Promise<void> {
    if (!req.agentPhone) throw new Error('El agente no tiene teléfono configurado: no se puede conectar la llamada');
    const twiml =
      '<Response><Say language="es-MX">Conectando con su agente.</Say>' +
      `<Dial>${xmlEscape(req.agentPhone)}</Dial></Response>`;
    await this.updateCall(req.providerCallId, { Twiml: twiml });
  }

  async hangup(providerCallId: string): Promise<void> {
    await this.updateCall(providerCallId, { Status: 'completed' });
  }

  /** POST /Accounts/{sid}/Calls/{CallSid}.json: modifica una llamada en curso. */
  private async updateCall(callSid: string, form: Record<string, string>) {
    const { accountSid: sid, authToken: token, apiBase: base } = this.cfg;
    if (!sid || !token) throw new Error('Faltan el Account SID y el Auth Token de Twilio');
    const res = await fetch(
      `${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls/${encodeURIComponent(callSid)}.json`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) throw new Error(`Twilio respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
