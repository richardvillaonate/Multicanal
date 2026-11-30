import {
  BridgeRequest,
  RingRequest,
  TelephonyProvider,
} from '../src/telephony/telephony.port';

/** Proveedor de pruebas: anota todo lo que el motor le pide. Demuestra que el motor solo habla con el puerto. */
export class RecordingTelephony extends TelephonyProvider {
  answers: string[] = [];
  rings: RingRequest[] = [];
  cancels: RingRequest[] = [];
  bridges: BridgeRequest[] = [];
  hangups: string[] = [];

  async answer(providerCallId: string) {
    this.answers.push(providerCallId);
  }
  async ring(req: RingRequest) {
    this.rings.push(req);
  }
  async cancelRing(req: RingRequest) {
    this.cancels.push(req);
  }
  async bridge(req: BridgeRequest) {
    this.bridges.push(req);
  }
  async hangup(providerCallId: string) {
    this.hangups.push(providerCallId);
  }
}
