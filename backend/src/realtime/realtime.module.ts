import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { CallsModule } from '../calls/calls.module';
import { RealtimeGateway } from './realtime.gateway';

@Module({ imports: [AgentsModule, CallsModule], providers: [RealtimeGateway] })
export class RealtimeModule {}
