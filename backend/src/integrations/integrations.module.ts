import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module';
import { IntegrationsController } from './integrations.controller';
import { NumberRoutingService } from './number-routing.service';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [CallsModule],
  controllers: [WebhooksController, IntegrationsController],
  providers: [NumberRoutingService],
})
export class IntegrationsModule {}
