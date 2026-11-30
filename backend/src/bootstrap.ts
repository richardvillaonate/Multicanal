import { INestApplication, ValidationPipe } from '@nestjs/common';
import { raw } from 'express';
import { RedisIoAdapter } from './redis/redis-io.adapter';
import { RedisService } from './redis/redis.service';
import { applySecurity } from './security';

/** Configuración común a la app real y a las pruebas. */
export function configureApp(app: INestApplication) {
  app.setGlobalPrefix('api');
  applySecurity(app);
  // audio del micrófono: el cuerpo llega como bytes (no como JSON)
  app.use('/api/ai/calls', raw({ type: ['audio/*', 'video/webm', 'application/octet-stream'], limit: '10mb' }));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useWebSocketAdapter(new RedisIoAdapter(app, app.get(RedisService)));
  app.enableShutdownHooks();
  return app;
}
