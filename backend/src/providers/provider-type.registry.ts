import { Injectable } from '@nestjs/common';
import { simulatedType } from './simulated/simulated.type';
import { telnyxType } from './telnyx/telnyx.type';
import { twilioType } from './twilio/twilio.type';
import { ProviderType } from './provider-type';

/** Tipos de proveedor disponibles. Para sumar uno: escribir su `ProviderType` y registrarlo aquí. */
@Injectable()
export class ProviderTypeRegistry {
  private readonly types = new Map<string, ProviderType>();

  constructor() {
    [simulatedType, twilioType, telnyxType].forEach((t) => this.register(t));
  }

  register(type: ProviderType) {
    this.types.set(type.type, type);
  }

  get(type: string): ProviderType | undefined {
    return this.types.get(type);
  }

  all(): ProviderType[] {
    return [...this.types.values()];
  }
}
