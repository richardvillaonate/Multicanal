import request from 'supertest';
import { config } from '../src/config';
import { EXAMPLE_ADMIN_PASSWORD, EXAMPLE_JWT_SECRET, assertSafeConfig, originAllowed, unsafeSettings } from '../src/security';
import { TestApp, createTestApp, resetData } from './helpers';

const strong = {
  appEnv: 'production',
  jwtSecret: 'a'.repeat(40),
  secretsKey: 'b'.repeat(40),
  adminPassword: 'una-clave-larga-y-unica',
};
const quiet = { warn: jest.fn() } as any;

describe('Seguridad de la configuración', () => {
  it('una configuración fuerte no tiene problemas', () => {
    expect(unsafeSettings(strong)).toEqual([]);
  });

  it('detecta los valores de ejemplo y las claves cortas', () => {
    const problems = unsafeSettings({ ...strong, jwtSecret: EXAMPLE_JWT_SECRET, secretsKey: 'corta', adminPassword: EXAMPLE_ADMIN_PASSWORD });
    expect(problems).toHaveLength(3);
    expect(problems.join(' ')).toContain('JWT_SECRET');
    expect(problems.join(' ')).toContain('SECRETS_KEY');
    expect(problems.join(' ')).toContain('ADMIN_PASSWORD');
  });

  it('en producción se niega a arrancar con valores de ejemplo', () => {
    expect(() => assertSafeConfig({ ...strong, adminPassword: EXAMPLE_ADMIN_PASSWORD }, quiet)).toThrow(/Configuración insegura/);
  });

  it('en local solo avisa y deja arrancar', () => {
    const warn = jest.fn();
    expect(() => assertSafeConfig({ ...strong, appEnv: 'local', adminPassword: EXAMPLE_ADMIN_PASSWORD }, { warn } as any)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('en producción solo pasan los orígenes de CORS_ORIGINS (y las peticiones sin Origin)', () => {
    const prod = { appEnv: 'production', corsOrigins: ['https://panel.ecomfy.test'] };
    expect(originAllowed('https://panel.ecomfy.test', prod)).toBe(true);
    expect(originAllowed('https://malo.test', prod)).toBe(false);
    expect(originAllowed(undefined, prod)).toBe(true);
    expect(originAllowed('https://malo.test', { appEnv: 'local', corsOrigins: [] })).toBe(true);
  });
});

describe('CORS y límite de peticiones en la aplicación', () => {
  let t: TestApp;
  const saved = { appEnv: config.appEnv, corsOrigins: config.corsOrigins, rate: config.rateLimitPerMinute };
  const clearWindows = async () => {
    const keys = await t.redis.client.keys('rl:*');
    if (keys.length) await t.redis.client.del(...keys);
  };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));
  afterEach(async () => {
    config.appEnv = saved.appEnv;
    config.corsOrigins = saved.corsOrigins;
    config.rateLimitPerMinute = saved.rate;
    await clearWindows();
  });

  it('en producción responde al origen autorizado y no al ajeno', async () => {
    config.appEnv = 'production';
    config.corsOrigins = ['https://panel.ecomfy.test'];
    const ok = await request(t.app.getHttpServer()).get('/api/health').set('Origin', 'https://panel.ecomfy.test');
    expect(ok.headers['access-control-allow-origin']).toBe('https://panel.ecomfy.test');
    const bad = await request(t.app.getHttpServer()).get('/api/health').set('Origin', 'https://malo.test');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('pasado el límite por minuto responde 429 con Retry-After', async () => {
    config.rateLimitPerMinute = 3;
    await clearWindows();
    const hit = () => request(t.app.getHttpServer()).get('/api/catalog'); // sin sesión: 401, pero cuenta como petición
    for (let i = 0; i < 3; i++) await hit().expect(401);
    const limited = await hit();
    expect(limited.status).toBe(429);
    expect(limited.body.outcome).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('la salud y los webhooks de los proveedores no se limitan', async () => {
    config.rateLimitPerMinute = 1;
    await clearWindows();
    for (let i = 0; i < 4; i++) {
      await request(t.app.getHttpServer()).get('/api/health').expect(200);
      const hook = await request(t.app.getHttpServer()).post('/api/webhooks/no-existe/voice').send({});
      expect(hook.status).not.toBe(429);
    }
  });

  it('con el límite en 0 no se frena nada', async () => {
    config.rateLimitPerMinute = 0;
    for (let i = 0; i < 10; i++) await request(t.app.getHttpServer()).get('/api/catalog').expect(401);
  });
});
