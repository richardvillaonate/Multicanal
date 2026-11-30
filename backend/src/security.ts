import { INestApplication, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config';
import { RedisService } from './redis/redis.service';

export const EXAMPLE_JWT_SECRET = 'cambia-este-secreto-en-produccion';
export const EXAMPLE_ADMIN_PASSWORD = 'admin123';

type Settings = Pick<typeof config, 'appEnv' | 'jwtSecret' | 'secretsKey' | 'adminPassword'>;

/** Lo que está mal en la configuración para un entorno real (lista vacía = todo bien). */
export function unsafeSettings(c: Settings = config): string[] {
  const problems: string[] = [];
  if (c.jwtSecret === EXAMPLE_JWT_SECRET || c.jwtSecret.length < 32) {
    problems.push('JWT_SECRET tiene el valor de ejemplo o mide menos de 32 caracteres: cualquiera podría fabricar sesiones');
  }
  if (c.secretsKey === EXAMPLE_JWT_SECRET || c.secretsKey.length < 32) {
    problems.push('SECRETS_KEY (o JWT_SECRET si no se define) mide menos de 32 caracteres: las credenciales de los proveedores quedarían mal protegidas');
  }
  if (c.adminPassword === EXAMPLE_ADMIN_PASSWORD || c.adminPassword.length < 12) {
    problems.push('ADMIN_PASSWORD tiene el valor de ejemplo o mide menos de 12 caracteres');
  }
  return problems;
}

/** Con APP_ENV=production el sistema se niega a arrancar con valores de ejemplo; en local solo avisa. */
export function assertSafeConfig(c: Settings = config, log = new Logger('Seguridad')) {
  const problems = unsafeSettings(c);
  if (!problems.length) return;
  if (c.appEnv === 'production') {
    throw new Error(`Configuración insegura para producción:\n - ${problems.join('\n - ')}\nCámbialo en .env (o usa APP_ENV=local para una prueba local).`);
  }
  for (const p of problems) log.warn(`${p}. Cámbialo en .env fuera de una prueba local.`);
}

/**
 * ¿Puede este origen del navegador llamar a la API? En local, cualquiera (el panel se sirve desde otro puerto).
 * En producción solo los de CORS_ORIGINS; las peticiones sin cabecera Origin (mismo dominio, scripts, proveedores) pasan.
 */
export function originAllowed(origin: string | undefined, c: Pick<typeof config, 'appEnv' | 'corsOrigins'> = config): boolean {
  if (c.appEnv !== 'production') return true;
  if (!origin) return true;
  return c.corsOrigins.includes(origin);
}

export const corsOrigin = (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) =>
  cb(null, originAllowed(origin));

const EXEMPT = [/^\/api\/health(\/|$)/, /^\/api\/webhooks\//];

/**
 * Límite general de peticiones por dirección y por minuto, con el contador en Redis (vale con varias instancias).
 * Los webhooks de los proveedores y la salud quedan fuera: no se les puede pedir que esperen. Si Redis falla, deja pasar.
 */
export function rateLimit(redis: RedisService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const limit = config.rateLimitPerMinute;
    if (limit <= 0 || EXEMPT.some((r) => r.test(req.path))) return next();
    try {
      const window = Math.floor(Date.now() / 60_000);
      const key = `rl:${req.ip}:${window}`;
      const count = await redis.client.incr(key);
      if (count === 1) await redis.client.expire(key, 70);
      if (count > limit) {
        const retry = 60 - Math.floor((Date.now() % 60_000) / 1000);
        res.setHeader('Retry-After', String(retry));
        res.status(429).json({ outcome: 'RATE_LIMITED', message: 'Demasiadas peticiones. Espera un momento.', retryAfterSeconds: retry });
        return;
      }
    } catch {
      // sin Redis no se frena: es una protección, no una regla de negocio
    }
    next();
  };
}

export function applySecurity(app: INestApplication) {
  if (config.trustProxy) {
    const n = Number(config.trustProxy);
    (app as any).set('trust proxy', Number.isFinite(n) ? n : config.trustProxy);
  }
  app.enableCors({ origin: corsOrigin });
  app.use(rateLimit(app.get(RedisService)));
}
