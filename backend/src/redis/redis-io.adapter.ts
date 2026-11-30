import { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { ServerOptions } from 'socket.io';
import { config } from '../config';
import { corsOrigin } from '../security';
import { RedisService } from './redis.service';

/** Socket.IO sobre Redis: varias instancias del backend comparten rooms y emisiones. */
export class RedisIoAdapter extends IoAdapter {
  private readonly pub;
  private readonly sub;

  constructor(app: INestApplication, redis: RedisService) {
    super(app);
    this.pub = redis.duplicate();
    this.sub = redis.duplicate();
  }

  createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, {
      ...options,
      cors: { origin: corsOrigin },
      // ping frecuente: una consola cuya red murió sin cerrar el socket se detecta en segundos, no en 45 s
      pingInterval: config.socketPingIntervalMs,
      pingTimeout: config.socketPingTimeoutMs,
    } as ServerOptions);
    server.adapter(createAdapter(this.pub, this.sub));
    return server;
  }

  async close(server: any) {
    // primero se cierra Socket.IO (que se desuscribe) y después las conexiones
    await super.close(server);
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
