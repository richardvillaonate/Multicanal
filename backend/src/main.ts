import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { config } from './config';

async function main() {
  const app = await NestFactory.create(AppModule, { logger: ['log', 'warn', 'error'], rawBody: true });
  configureApp(app);
  await app.listen(config.port, '0.0.0.0');
  const log = new Logger('Bootstrap');
  log.log(`API escuchando en el puerto ${config.port}`);
  // Valores de ejemplo: sirven para probar, no para un entorno real
  if (config.jwtSecret === 'cambia-este-secreto-en-produccion') {
    log.warn('JWT_SECRET tiene el valor de ejemplo: cualquiera podría fabricar sesiones. Cámbialo en .env fuera de una prueba local.');
  }
  if (config.adminPassword === 'admin123') {
    log.warn('ADMIN_PASSWORD tiene el valor de ejemplo (admin123). Cámbiala en .env fuera de una prueba local.');
  }
}

void main();
