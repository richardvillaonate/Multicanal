import { Module } from '@nestjs/common';
import { CallbacksController } from './callbacks.controller';
import { CallbacksService } from './callbacks.service';
import { CallsController } from './calls.controller';
import { CallsService } from './calls.service';
import { DistributionService } from './distribution.service';

@Module({
  controllers: [CallsController, CallbacksController],
  providers: [CallsService, DistributionService, CallbacksService],
  exports: [CallsService, DistributionService, CallbacksService],
})
export class CallsModule {}
