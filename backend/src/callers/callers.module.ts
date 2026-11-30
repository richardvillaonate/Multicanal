import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CallsModule } from '../calls/calls.module';
import { CallerCallsController } from './caller-calls.controller';
import { CallersController } from './callers.controller';
import { CallersService } from './callers.service';

@Module({
  imports: [CallsModule, AiModule],
  controllers: [CallersController, CallerCallsController],
  providers: [CallersService],
})
export class CallersModule {}
