import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { config } from '../config';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });

  /** Conexión nueva para pub/sub (el adaptador de Socket.IO necesita dos). */
  duplicate() {
    return this.client.duplicate();
  }

  async onModuleDestroy() {
    await this.client.quit().catch(() => this.client.disconnect());
  }
}
