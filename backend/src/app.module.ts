import { Module } from '@nestjs/common';
import { AgentsModule } from './agents/agents.module';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { CallersModule } from './callers/callers.module';
import { CallsModule } from './calls/calls.module';
import { CatalogModule } from './catalog/catalog.module';
import { CoreModule } from './core/core.module';
import { DbModule } from './db/db.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { HealthController } from './health.controller';
import { RealtimeModule } from './realtime/realtime.module';
import { RedisModule } from './redis/redis.module';
import { SimulatorModule } from './simulator/simulator.module';
import { ProvidersModule } from './providers/providers.module';

@Module({
  imports: [
    DbModule,
    AuthModule,
    RedisModule,
    ProvidersModule,
    CoreModule,
    CatalogModule,
    AgentsModule,
    CallsModule,
    RealtimeModule,
    IntegrationsModule,
    AiModule,
    CallersModule,
    SimulatorModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
