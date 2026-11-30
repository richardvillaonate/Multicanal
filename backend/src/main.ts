import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { config } from './config';
import { assertSafeConfig } from './security';

async function main() {
  assertSafeConfig(); // en producción se niega a arrancar con valores de ejemplo
  const app = await NestFactory.create(AppModule, { logger: ['log', 'warn', 'error'], rawBody: true });
  configureApp(app);
  await app.listen(config.port, '0.0.0.0');
  const log = new Logger('Bootstrap');
  log.log(`API escuchando en el puerto ${config.port}`);
}

void main();
