import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { promisify } from 'util';
import { config } from '../config';
import { Db } from '../db/db.service';
import { AuthUser, LoginResponse } from './auth.types';

const scryptAsync = promisify(scrypt) as (pwd: string, salt: Buffer, len: number) => Promise<Buffer>;
const BAD_CREDENTIALS = 'Usuario o contraseña incorrectos';

const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class AuthService {
  constructor(private readonly db: Db) {}

  async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await scryptAsync(password, salt, 64);
    return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
  }

  private async verifyPassword(password: string, stored: string): Promise<boolean> {
    const [scheme, saltHex, hashHex] = stored.split('$');
    if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return timingSafeEqual(actual, expected);
  }

  sign(user: AuthUser): string {
    return jwt.sign(user, config.jwtSecret, { expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'] });
  }

  verify(token: string): AuthUser | null {
    try {
      const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
      if (payload.role !== 'admin' && payload.role !== 'agent' && payload.role !== 'caller') return null;
      return { role: payload.role, agentId: payload.agentId, callerId: payload.callerId, name: payload.name };
    } catch {
      return null;
    }
  }

  async loginAdmin(username: string, password: string): Promise<LoginResponse> {
    // Se comparan los hashes para que el tiempo de respuesta no revele cuánto coincide.
    const userOk = timingSafeEqual(digest(username), digest(config.adminUser));
    const passOk = timingSafeEqual(digest(password), digest(config.adminPassword));
    if (!userOk || !passOk) throw new UnauthorizedException(BAD_CREDENTIALS);
    const user: AuthUser = { role: 'admin', name: 'Administrador' };
    return { token: this.sign(user), role: 'admin', name: user.name };
  }

  async loginAgent(username: string, password: string): Promise<LoginResponse> {
    const { rows } = await this.db.query(
      'SELECT id, name, password_hash, active FROM agents WHERE username = $1',
      [username.trim().toLowerCase()],
    );
    const agent = rows[0];
    // Aunque el usuario no exista se hace el cálculo, para que no se pueda distinguir por tiempo.
    const stored = agent?.password_hash ?? (await this.hashPassword('sin-usuario'));
    const ok = await this.verifyPassword(password, stored);
    if (!agent || !agent.password_hash || !ok) throw new UnauthorizedException(BAD_CREDENTIALS);
    // solo se revela que está desactivado a quien conoce la contraseña
    if (!agent.active) throw new UnauthorizedException('Tu usuario está desactivado. Contacta al administrador.');
    const user: AuthUser = { role: 'agent', agentId: agent.id, name: agent.name };
    return { token: this.sign(user), role: 'agent', agentId: agent.id, name: agent.name };
  }

  async loginCaller(username: string, password: string): Promise<LoginResponse> {
    const { rows } = await this.db.query('SELECT id, name, password_hash, active FROM callers WHERE username = $1', [
      username.trim().toLowerCase(),
    ]);
    const caller = rows[0];
    const stored = caller?.password_hash ?? (await this.hashPassword('sin-usuario'));
    const ok = await this.verifyPassword(password, stored);
    if (!caller || !ok) throw new UnauthorizedException(BAD_CREDENTIALS);
    if (!caller.active) throw new UnauthorizedException('Tu usuario está desactivado. Contacta al administrador.');
    const user: AuthUser = { role: 'caller', callerId: caller.id, name: caller.name };
    return { token: this.sign(user), role: 'caller', callerId: caller.id, name: caller.name };
  }
}
