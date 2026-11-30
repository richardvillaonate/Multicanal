import request from 'supertest';
import { io } from 'socket.io-client';
import { config } from '../src/config';
import {
  AGENT_PASSWORD,
  TestApp,
  agentToken,
  apiWith,
  createAgent,
  createTestApp,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Inicio de sesión y permisos', () => {
  let t: TestApp;
  const anon = () => request(t.app.getHttpServer());

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  describe('freno a contraseñas probadas una tras otra', () => {
    const admin = (password: string) => anon().post('/api/auth/admin/login').send({ username: config.adminUser, password });

    it('tras 5 errores seguidos bloquea los intentos, aun con la contraseña correcta', async () => {
      for (let i = 0; i < config.loginMaxFailures; i++) await admin('mala').expect(401);
      const blocked = await admin(config.adminPassword);
      expect(blocked.status).toBe(429);
      expect(blocked.body.outcome).toBe('TOO_MANY_ATTEMPTS');
      expect(blocked.body.retryAfterSeconds).toBeGreaterThan(0);
      expect(blocked.body.message).toContain('Demasiados intentos');
    });

    it('un ingreso correcto reinicia la cuenta de errores', async () => {
      for (let i = 0; i < config.loginMaxFailures - 1; i++) await admin('mala').expect(401);
      await admin(config.adminPassword).expect(200);
      for (let i = 0; i < config.loginMaxFailures - 1; i++) await admin('mala').expect(401); // vuelve a tener todos sus intentos
      await admin(config.adminPassword).expect(200);
    });

    it('el bloqueo es por usuario: otro usuario (y otro rol) sigue entrando normal', async () => {
      const a = await createAgent(t);
      for (let i = 0; i < config.loginMaxFailures; i++) await admin('mala').expect(401);
      await admin(config.adminPassword).expect(429);
      await anon().post('/api/auth/agent/login').send({ username: a.username, password: AGENT_PASSWORD }).expect(200);
    });

    it('también frena los intentos de agentes y llamantes', async () => {
      const a = await createAgent(t);
      for (let i = 0; i < config.loginMaxFailures; i++) {
        await anon().post('/api/auth/agent/login').send({ username: a.username, password: 'mala' }).expect(401);
      }
      await anon().post('/api/auth/agent/login').send({ username: a.username, password: AGENT_PASSWORD }).expect(429);
      for (let i = 0; i < config.loginMaxFailures; i++) {
        await anon().post('/api/auth/caller/login').send({ username: 'nadie', password: 'mala' }).expect(401);
      }
      await anon().post('/api/auth/caller/login').send({ username: 'nadie', password: 'mala' }).expect(429);
    });

    it('se puede desactivar (LOGIN_MAX_FAILURES=0)', async () => {
      const saved = config.loginMaxFailures;
      config.loginMaxFailures = 0;
      try {
        for (let i = 0; i < 8; i++) await admin('mala').expect(401);
        await admin(config.adminPassword).expect(200);
      } finally {
        config.loginMaxFailures = saved;
      }
    });
  });

  describe('login del administrador', () => {
    it('entra con las credenciales correctas', async () => {
      const res = await anon()
        .post('/api/auth/admin/login')
        .send({ username: config.adminUser, password: config.adminPassword });
      expect(res.status).toBe(200);
      expect(res.body.role).toBe('admin');
      expect(res.body.token).toEqual(expect.any(String));
    });

    it('rechaza una contraseña incorrecta y un usuario incorrecto', async () => {
      await anon().post('/api/auth/admin/login').send({ username: config.adminUser, password: 'x' }).expect(401);
      await anon().post('/api/auth/admin/login').send({ username: 'otro', password: config.adminPassword }).expect(401);
    });

    it('un agente no puede entrar por el login del administrador', async () => {
      const a = await createAgent(t);
      await anon().post('/api/auth/admin/login').send({ username: a.username, password: AGENT_PASSWORD }).expect(401);
    });
  });

  describe('login del agente', () => {
    it('entra con su usuario y contraseña', async () => {
      const a = await createAgent(t);
      const res = await anon().post('/api/auth/agent/login').send({ username: a.username, password: AGENT_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ role: 'agent', agentId: a.id, name: a.name });
    });

    it('rechaza contraseña incorrecta y usuario inexistente con el mismo mensaje', async () => {
      const a = await createAgent(t);
      const bad = await anon().post('/api/auth/agent/login').send({ username: a.username, password: 'mala' });
      const none = await anon().post('/api/auth/agent/login').send({ username: 'no.existe', password: AGENT_PASSWORD });
      expect(bad.status).toBe(401);
      expect(none.status).toBe(401);
      expect(none.body.message).toBe(bad.body.message);
    });

    it('el administrador no puede entrar por el login de agentes', async () => {
      await anon()
        .post('/api/auth/agent/login')
        .send({ username: config.adminUser, password: config.adminPassword })
        .expect(401);
    });

    it('la contraseña no se guarda ni se devuelve en claro', async () => {
      const a = await createAgent(t);
      const { rows } = await t.db.query('SELECT password_hash FROM agents WHERE id = $1', [a.id]);
      expect(rows[0].password_hash).not.toContain(AGENT_PASSWORD);
      expect(rows[0].password_hash.startsWith('scrypt$')).toBe(true);
      const list = await t.api.get('/api/agents').expect(200);
      expect(JSON.stringify(list.body)).not.toContain('password');
    });
  });

  describe('crear agentes', () => {
    const body = (extra: object = {}) => ({
      name: 'Nuevo', username: 'nuevo.agente', password: '123456', ...extra,
    });

    it('exige usuario y contraseña válidos', async () => {
      await t.api.post('/api/agents').send(body({ username: 'AB' })).expect(400);
      await t.api.post('/api/agents').send(body({ password: '123' })).expect(400);
      await t.api.post('/api/agents').send({ name: 'Sin credenciales' }).expect(400);
    });

    it('no permite repetir el usuario', async () => {
      await t.api.post('/api/agents').send(body()).expect(201);
      const dup = await t.api.post('/api/agents').send(body({ name: 'Otro' }));
      expect(dup.status).toBe(409);
      expect(dup.body.outcome).toBe('USERNAME_TAKEN');
    });

    it('el agente creado puede iniciar sesión con la contraseña que se le dio', async () => {
      await t.api.post('/api/agents').send(body({ password: 'secreto1' })).expect(201);
      await anon().post('/api/auth/agent/login').send({ username: 'nuevo.agente', password: 'secreto1' }).expect(200);
      await anon().post('/api/auth/agent/login').send({ username: 'nuevo.agente', password: '123456' }).expect(401);
    });
  });

  describe('permisos de la API', () => {
    it('sin token todo responde 401, menos la salud', async () => {
      await anon().get('/api/health').expect(200);
      for (const url of ['/api/agents', '/api/calls', '/api/stats', '/api/catalog']) {
        await anon().get(url).expect(401);
      }
      await anon().post('/api/calls/inbound').send({}).expect(401);
      await anon().get('/api/agents').set('Authorization', 'Bearer inventado').expect(401);
    });

    it('un agente no puede usar las rutas del administrador', async () => {
      const a = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      for (const url of ['/api/agents', '/api/calls', '/api/stats', '/api/catalog']) {
        await agentApi.get(url).expect(403);
      }
      await agentApi.post('/api/agents').send({ name: 'x', username: 'xxx', password: '123456' }).expect(403);
      await agentApi
        .post('/api/calls/inbound')
        .send({ providerCallId: 'p', from: '+13055550100', campaignId: 'AUTO-FL', product: 'AUTO' })
        .expect(403);
    });

    it('un agente solo ve y modifica lo suyo, y solo su estado', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));

      await agentApi.get(`/api/agents/${a.id}`).expect(200);
      await agentApi.get(`/api/agents/${b.id}`).expect(403);
      await agentApi.get(`/api/agents/${b.id}/ringing`).expect(403);
      await agentApi.patch(`/api/agents/${b.id}`).send({ status: 'BUSY' }).expect(403);

      const res = await agentApi.patch(`/api/agents/${a.id}`).send({ status: 'BUSY', name: 'Cambiado', campaigns: [] }).expect(200);
      expect(res.body.status).toBe('BUSY');
      expect(res.body.name).toBe(a.name); // el nombre y las campañas no los cambia el agente
      expect(res.body.campaigns).toEqual(['AUTO-FL']);
    });

    it('un agente no puede aceptar ni rechazar en nombre de otro', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t);
      const { call } = await inboundCall(t);
      const apiA = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));

      await apiA.post(`/api/calls/${call.id}/accept`).send({ agentId: b.id }).expect(403);
      await apiA.post(`/api/calls/${call.id}/reject`).send({ agentId: b.id }).expect(403);
      // sin agentId actúa como él mismo
      const res = await apiA.post(`/api/calls/${call.id}/accept`).send({}).expect(200);
      expect(res.body.call.winnerAgentId).toBe(a.id);
    });

    it('un agente solo ve las llamadas en las que participó y solo cuelga las suyas', async () => {
      const a = await createAgent(t);
      const b = await createAgent(t, { campaigns: ['SALUD-TX'] });
      const { call } = await inboundCall(t);
      const apiA = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      const apiB = apiWith(t.app.getHttpServer(), await agentToken(t, b.id));

      const detail = await apiA.get(`/api/calls/${call.id}`).expect(200);
      expect(detail.body.events).toEqual([]);
      await apiB.get(`/api/calls/${call.id}`).expect(403);

      await apiA.post(`/api/calls/${call.id}/accept`).send({}).expect(200);
      await apiB.post(`/api/calls/${call.id}/hangup`).send({}).expect(403);
      await apiA.post(`/api/calls/${call.id}/hangup`).send({}).expect(200);
    });
  });

  describe('WebSocket', () => {
    const connectWith = (auth: object) =>
      new Promise<{ connected: boolean; error: boolean }>((resolve) => {
        const socket = io(t.url, { auth, transports: ['websocket'], forceNew: true, reconnection: false });
        t.sockets.push(socket);
        const result = { connected: false, error: false };
        const timer = setTimeout(() => resolve(result), 1500);
        socket.on('connect', () => (result.connected = true));
        socket.on('error:auth', () => (result.error = true));
        socket.on('disconnect', () => {
          clearTimeout(timer);
          resolve(result);
        });
      });

    it('sin token o con token falso, el servidor corta la conexión', async () => {
      expect((await connectWith({})).error).toBe(true);
      expect((await connectWith({ token: 'falso' })).error).toBe(true);
      // la identidad ya no se acepta desde el cliente
      const a = await createAgent(t, { status: 'DISCONNECTED' });
      expect((await connectWith({ agentId: a.id })).error).toBe(true);
    });

    it('con token de agente queda conectado como ese agente', async () => {
      const a = await createAgent(t, { status: 'DISCONNECTED' });
      const socket = io(t.url, { auth: { token: await agentToken(t, a.id) }, transports: ['websocket'], forceNew: true, reconnection: false });
      t.sockets.push(socket);
      await waitFor(async () => {
        const { rows } = await t.db.query('SELECT status FROM agents WHERE id = $1', [a.id]);
        return rows[0].status === 'AVAILABLE';
      });
    });
  });
});
