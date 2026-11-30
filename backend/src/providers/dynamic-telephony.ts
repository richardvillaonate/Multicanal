import { Injectable } from '@nestjs/common';
import { BridgeRequest, RingRequest, TelephonyProvider } from '../telephony/telephony.port';
import { ProvidersService } from './providers.service';

/**
 * El `TelephonyProvider` que ve el motor: cada orden se delega al proveedor que esté ACTIVO en ese momento.
 * Por eso cambiar de proveedor desde el administrador surte efecto sin reiniciar nada.
 */
@Injectable()
export class DynamicTelephony extends TelephonyProvider {
  constructor(private readonly providers: ProvidersService) {
    super();
  }

  private async active() {
    return (await this.providers.runtimeActive()).telephony;
  }

  async answer(providerCallId: string) {
    return (await this.active()).answer(providerCallId);
  }
  async ring(req: RingRequest) {
    return (await this.active()).ring(req);
  }
  async cancelRing(req: RingRequest) {
    return (await this.active()).cancelRing(req);
  }
  async bridge(req: BridgeRequest) {
    return (await this.active()).bridge(req);
  }
  async hangup(providerCallId: string) {
    return (await this.active()).hangup(providerCallId);
  }
}
