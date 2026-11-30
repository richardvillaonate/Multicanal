import { Global, Module } from '@nestjs/common';
import { TelephonyProvider } from '../telephony/telephony.port';
import { DynamicTelephony } from './dynamic-telephony';
import { ProviderTypeRegistry } from './provider-type.registry';
import { ProvidersController } from './providers.controller';
import { ProvidersService } from './providers.service';

@Global()
@Module({
  controllers: [ProvidersController],
  providers: [
    ProviderTypeRegistry,
    ProvidersService,
    DynamicTelephony,
    // lo que el motor pide como «TelephonyProvider» es el proveedor activo en cada momento
    { provide: TelephonyProvider, useExisting: DynamicTelephony },
  ],
  exports: [ProvidersService, ProviderTypeRegistry, TelephonyProvider],
})
export class ProvidersModule {}
