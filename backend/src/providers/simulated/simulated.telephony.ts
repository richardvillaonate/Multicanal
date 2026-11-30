import { Injectable, Logger } from '@nestjs/common';
import { BridgeRequest, RingRequest, TelephonyProvider } from '../../telephony/telephony.port';

/** Proveedor simulado: no llama a nadie, solo deja registro. */
@Injectable()
export class SimulatedTelephony extends TelephonyProvider {
  private readonly logger = new Logger('Telephony');

  async answer(providerCallId: string) {
    this.logger.debug(`answer call=${providerCallId}`);
  }
  async ring(req: RingRequest) {
    this.logger.debug(`ring call=${req.providerCallId} agent=${req.agentId}`);
  }
  async cancelRing(req: RingRequest) {
    this.logger.debug(`cancel call=${req.providerCallId} agent=${req.agentId}`);
  }
  async bridge(req: BridgeRequest) {
    this.logger.debug(`bridge call=${req.providerCallId} agent=${req.agentId}`);
  }
  async hangup(providerCallId: string) {
    this.logger.debug(`hangup call=${providerCallId}`);
  }
}
