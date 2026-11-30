import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/auth.decorators';
import { Db } from './db/db.service';
import { RedisService } from './redis/redis.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: Db,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  async check() {
    await this.db.query('SELECT 1');
    await this.redis.client.ping();
    return { status: 'ok' };
  }
}
