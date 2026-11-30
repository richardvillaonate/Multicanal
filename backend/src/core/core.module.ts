import { Global, Module } from '@nestjs/common';
import { RealtimeService } from '../realtime/realtime.service';
import { MetricsController } from '../stats/metrics.controller';
import { StatsController } from '../stats/stats.controller';
import { StatsService } from '../stats/stats.service';
import { EventsService } from './events.service';
import { Notifier } from './notifier.service';

@Global()
@Module({
  controllers: [StatsController, MetricsController],
  providers: [RealtimeService, StatsService, EventsService, Notifier],
  exports: [RealtimeService, StatsService, EventsService, Notifier],
})
export class CoreModule {}
