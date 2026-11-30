import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { config } from '../config';
import { RedisService } from '../redis/redis.service';

/**
 * Freno a las contraseñas probadas una tras otra: después de unos cuantos errores seguidos para el mismo usuario desde
 * la misma dirección, se bloquean los intentos un rato. El contador vive en Redis, así que vale aunque haya varias
 * instancias del servidor. Un ingreso correcto lo reinicia. Se cuenta por usuario + dirección (no solo por usuario)
 * para que alguien de afuera no pueda dejar sin acceso a una persona real.
 */
@Injectable()
export class LoginThrottle {
  constructor(private readonly redis: RedisService) {}

  private key(role: string, username: string, ip: string) {
    return `login:fail:${role}:${ip}:${username.trim().toLowerCase()}`;
  }

  /** Falla con 429 si ese usuario ya agotó sus intentos. */
  async assertAllowed(role: string, username: string, ip: string) {
    if (config.loginMaxFailures <= 0) return;
    const key = this.key(role, username, ip);
    const failures = Number(await this.redis.client.get(key)) || 0;
    if (failures >= config.loginMaxFailures) {
      const seconds = Math.max(await this.redis.client.ttl(key), 1);
      throw new HttpException(
        {
          outcome: 'TOO_MANY_ATTEMPTS',
          message: `Demasiados intentos fallidos. Vuelve a intentarlo en ${Math.ceil(seconds / 60)} min.`,
          retryAfterSeconds: seconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async recordFailure(role: string, username: string, ip: string) {
    if (config.loginMaxFailures <= 0) return;
    const key = this.key(role, username, ip);
    const count = await this.redis.client.incr(key);
    if (count === 1) await this.redis.client.expire(key, config.loginLockSeconds);
  }

  async reset(role: string, username: string, ip: string) {
    if (config.loginMaxFailures <= 0) return;
    await this.redis.client.del(this.key(role, username, ip));
  }
}
