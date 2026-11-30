import { Module } from '@nestjs/common';
import { CallsController } from './calls.controller';
import { CallsService } from './calls.service';
import { DistributionService } from './distribution.service';

@Module({
  controllers: [CallsController],
  providers: [CallsService, DistributionService],
  exports: [CallsService, DistributionService],
})
export class CallsModule {}
