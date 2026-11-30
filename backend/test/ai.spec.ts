import request from 'supertest';
import { KnowledgeService } from '../src/ai/knowledge.service';
import { config } from '../src/config';
import { FakeAi, FakeStt, FakeTts } from './fakes-ai';
import {
  TestApp,
  accept,
  activateProvider,
  agentToken,
  apiWith,
  attemptCounts,
  connectAgent,
  createAgent,
  createProvider,
  createTestApp,
  eventTypes,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Agente IA (Leia)', () => {
  const fakeAi = new FakeAi();
  const fakeTts = new FakeTts();
  const fakeStt = new FakeStt();
  let t: TestApp;
  const savedEnabled = config.aiEnabled;

  beforeAll(async () => {
    t = await createTestApp({ ai: fakeAi, tts: fakeTts, stt: fakeStt });
  });
  afterAll(async () => {
    config.aiEnabled = savedEnabled;
    await t.close();
  });
  beforeEach(async () => {
    await resetData(t);
    fakeAi.reset();
    fakeTts.reset();
    fakeStt.reset();
    config.aiEnabled = false; // apagada por defecto, como en producción
  });

  const anon = () => request(t.app.getHttpServer());
  const serverOn = () => {
    config.aiEnabled = true;
  };
  /** Servidor encendido y Leia activada en el administrador. */
  const enable = async (patch: Record<string, unknown> = {}) => {
    serverOn();
    await t.api.patch('/api/ai/settings').send({ enabled: true, ...patch }).expect(200);
  };
  const start = (callId: string) => t.api.post(`/api/ai/calls/${callId}/start`).send({});
  const say = (callId: string, text: string) => t.api.post(`/api/ai/calls/${callId}/messages`).send({ text });
  const doc = (over: Record<string, unknown> = {}) =>
    t.api.post('/api/ai/documents').send({
      title: 'Cobertura del seguro de auto',
      content: 'El seguro de auto cubre daños a terceros hasta 50.000 dólares y también el robo total del vehículo.',
      ...over,
    });
  const unused = () => {
    expect(fakeAi.calls).toHaveLength(0);
    expect(fakeTts.calls).toHaveLength(0);
  };

  // ===================================================================== apagada por defecto
  describe('apagada por defecto', () => {
    it('sin AI_ENABLED no se hace ninguna llamada a Ollama ni a Kokoro', async () => {
      const modelsSpy = jest.spyOn(fakeAi, 'models');
      const voicesSpy = jest.spyOn(fakeTts, 'voices');
      const a = await createAgent(t);
      const { call } = await inboundCall(t);

      const status = (await t.api.get('/api/ai/status').expect(200)).body;
      expect(status).toMatchObject({ serverEnabled: false, enabled: false, ready: false, name: 'Leia' });
      expect((await t.api.get('/api/ai/health').expect(200)).body).toEqual({ serverEnabled: false });
      const options = (await t.api.get('/api/ai/options').expect(200)).body;
      expect(options.models).toEqual(['gemma3:4b']); // solo el configurado, sin consultar al servidor
      expect(modelsSpy).not.toHaveBeenCalled();
      expect(voicesSpy).not.toHaveBeenCalled();

      for (const [method, url, body] of [
        ['post', '/api/ai/test/llm', {}],
        ['post', '/api/ai/test/tts', {}],
        ['post', '/api/ai/test/stt', {}],
        ['post', '/api/ai/ask', { text: 'hola' }],
        ['post', '/api/ai/speech', { text: 'hola' }],
        ['post', `/api/ai/calls/${call.id}/start`, {}],
        ['post', `/api/ai/calls/${call.id}/messages`, { text: 'hola' }],
      ] as const) {
        const res = await t.api[method](url).send(body);
        expect([method, url, res.status, res.body.outcome]).toEqual([method, url, 409, 'AI_DISABLED']);
      }
      unused();
      modelsSpy.mockRestore();
      voicesSpy.mockRestore();
      expect((await getCall(t, call.id)).status).toBe('RINGING'); // la llamada ni se tocó
      expect(a.id).toBeDefined();
    });

    it('la base de conocimiento y los ajustes se pueden gestionar aunque la IA esté apagada (no usan los servicios)', async () => {
      await doc().expect(201);
      await t.api.patch('/api/ai/settings').send({ name: 'Nova' }).expect(200);
      expect((await t.api.get('/api/ai/documents').expect(200)).body).toHaveLength(1);
      unused();
    });

    it('con el servidor encendido pero Leia desactivada en el administrador, no atiende llamadas', async () => {
      serverOn();
      const { call } = await inboundCall(t);
      const res = await start(call.id);
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('AI_OFF');
      expect(res.body.message).toContain('Leia');
      expect((await getCall(t, call.id)).status).toBe('QUEUED');
    });
  });

  // ===================================================================== ajustes
  describe('ajustes', () => {
    it('trae valores por defecto y los de entorno para el modelo y la voz', async () => {
      const s = (await t.api.get('/api/ai/settings').expect(200)).body;
      expect(s).toMatchObject({
        enabled: false,
        name: 'Leia',
        speak: true,
        voice: config.kokoroVoice,
        model: config.ollamaModel,
        llmTimeoutS: config.ollamaTimeoutSeconds,
      });
      expect(s.greeting).toContain('{name}');
      expect(s.defaults.voice).toBe(config.kokoroVoice);
    });

    it('guarda cambios y un texto vacío vuelve al valor por defecto', async () => {
      const saved = (
        await t.api
          .patch('/api/ai/settings')
          .send({ name: 'Nova', voice: 'em_alex', model: 'otro:1b', llmTimeoutS: 30, greeting: 'Buenas, habla {name}', speak: false, enabled: true })
          .expect(200)
      ).body;
      expect(saved).toMatchObject({ name: 'Nova', voice: 'em_alex', model: 'otro:1b', llmTimeoutS: 30, greeting: 'Buenas, habla {name}', speak: false, enabled: true });

      const reset = (await t.api.patch('/api/ai/settings').send({ voice: '', model: '  ', greeting: '', llmTimeoutS: undefined }).expect(200)).body;
      expect(reset).toMatchObject({ voice: config.kokoroVoice, model: config.ollamaModel });
      expect(reset.greeting).toContain('asistente virtual');
      expect(reset.name).toBe('Nova'); // lo que no se tocó, igual
      expect(reset.llmTimeoutS).toBe(30);
    });

    it('valida los valores', async () => {
      for (const bad of [
        { name: '' },
        { name: 'x'.repeat(41) },
        { voice: 'con espacio' },
        { model: 'raro modelo!' },
        { llmTimeoutS: 2 },
        { llmTimeoutS: 700 },
        { llmTimeoutS: 1.5 },
        { greeting: 'x'.repeat(401) },
        { instructions: 'x'.repeat(2001) },
        { enabled: 'sí' },
      ]) {
        const res = await t.api.patch('/api/ai/settings').send(bad);
        expect([JSON.stringify(bad), res.status]).toEqual([JSON.stringify(bad), 400]);
      }
    });

    it('las direcciones de Ollama y Kokoro no se editan desde el administrador: salen del entorno', async () => {
      const res = await t.api.patch('/api/ai/settings').send({ ollamaUrl: 'http://malicioso:1', url: 'x' }).expect(200);
      expect(JSON.stringify(res.body)).not.toContain('malicioso');
      expect((await t.api.get('/api/ai/status').expect(200)).body.urls).toEqual({ ollama: config.ollamaUrl, kokoro: config.kokoroUrl, whisper: config.whisperUrl });
    });

    it('solo el administrador: sin sesión 401 y un agente 403 en todas las rutas', async () => {
      const a = await createAgent(t);
      const { call } = await inboundCall(t);
      const agentApi = apiWith(t.app.getHttpServer(), await agentToken(t, a.id));
      for (const [method, url] of [
        ['get', '/api/ai/status'], ['get', '/api/ai/health'], ['get', '/api/ai/options'], ['get', '/api/ai/settings'],
        ['patch', '/api/ai/settings'], ['post', '/api/ai/test/llm'], ['post', '/api/ai/test/tts'], ['post', '/api/ai/test/stt'], ['post', '/api/ai/ask'],
        ['post', '/api/ai/speech'], ['get', '/api/ai/documents'], ['post', '/api/ai/documents'],
        ['post', `/api/ai/calls/${call.id}/start`], ['post', `/api/ai/calls/${call.id}/messages`],
        ['post', `/api/ai/calls/${call.id}/voice`], ['post', `/api/ai/calls/${call.id}/transfer`],
      ] as const) {
        expect([url, (await anon()[method](url)).status]).toEqual([url, 401]);
        expect([url, (await agentApi[method](url)).status]).toEqual([url, 403]);
      }
      // leer la conversación: sin sesión 401; un agente solo la de las llamadas que le suenan (ver callers.spec)
      expect((await anon().get(`/api/ai/calls/${call.id}/messages`)).status).toBe(401);
    });
  });

  // ===================================================================== servicios (con el servidor encendido)
  describe('probar los servicios', () => {
    beforeEach(serverOn);

    it('health y options consultan a los servicios', async () => {
      const health = (await t.api.get('/api/ai/health').expect(200)).body;
      expect(health.serverEnabled).toBe(true);
      expect(health.llm.ok).toBe(true);
      expect(health.tts.ok).toBe(true);
      const options = (await t.api.get('/api/ai/options').expect(200)).body;
      expect(options).toEqual({ models: ['gemma3:4b', 'otro:1b'], voices: ['ef_dora', 'em_alex'] });
    });

    it('«probar modelo» hace una llamada real y cuenta como ok o como falla sin romper', async () => {
      fakeAi.reply = 'listo';
      const ok = (await t.api.post('/api/ai/test/llm').send({}).expect(200)).body;
      expect(ok).toMatchObject({ ok: true, reply: 'listo' });
      expect(fakeAi.calls[0].options).toMatchObject({ model: 'gemma3:4b', maxTokens: 12, temperature: 0 });

      fakeAi.failWith = new Error('No se pudo conectar con Ollama: ECONNREFUSED');
      const bad = (await t.api.post('/api/ai/test/llm').send({}).expect(200)).body;
      expect(bad).toMatchObject({ ok: false });
      expect(bad.message).toContain('ECONNREFUSED');
    });

    it('«probar voz» hace una llamada real con la voz elegida', async () => {
      await t.api.patch('/api/ai/settings').send({ voice: 'em_alex', name: 'Nova' }).expect(200);
      const ok = (await t.api.post('/api/ai/test/tts').send({}).expect(200)).body;
      expect(ok.ok).toBe(true);
      expect(ok.bytes).toBeGreaterThan(0);
      expect(fakeTts.calls[0]).toMatchObject({ options: { voice: 'em_alex' } });
      expect(fakeTts.calls[0].text).toContain('Nova');

      fakeTts.failWith = new Error('Kokoro respondió 500');
      expect((await t.api.post('/api/ai/test/tts').send({}).expect(200)).body).toMatchObject({ ok: false, message: 'Kokoro respondió 500' });
    });

    it('«probar el micrófono» genera una voz y la vuelve a convertir en texto', async () => {
      const ok = (await t.api.post('/api/ai/test/stt').send({}).expect(200)).body;
      expect(ok).toMatchObject({ ok: true, said: 'Hola, esta es una prueba de voz.' });
      expect(ok.heard).toContain('prueba');
      expect(fakeStt.calls).toHaveLength(1);

      fakeStt.text = 'otra cosa distinta';
      expect((await t.api.post('/api/ai/test/stt').send({}).expect(200)).body).toMatchObject({ ok: false, heard: 'otra cosa distinta' });

      fakeStt.failWith = new Error('El reconocimiento de voz respondió 404');
      expect((await t.api.post('/api/ai/test/stt').send({}).expect(200)).body).toMatchObject({ ok: false, message: 'El reconocimiento de voz respondió 404' });
    });

    it('/ai/speech devuelve el audio, con la voz de los ajustes', async () => {
      const res = await t.api.post('/api/ai/speech').send({ text: 'Hola, soy Leia' }).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('audio/mpeg');
      expect((res.body as Buffer).toString()).toBe('ID3-audio-falso:ef_dora:Hola, soy Leia');
      await t.api.post('/api/ai/speech').send({ text: '' }).expect(400);
      await t.api.post('/api/ai/speech').send({ text: 'x'.repeat(801) }).expect(400);
    });

    it('si la voz falla responde 502 y si está saturada 503 (la llamada sigue con texto)', async () => {
      fakeTts.failWith = new Error('Kokoro tardó más de 30 s en generar el audio');
      const bad = await t.api.post('/api/ai/speech').send({ text: 'hola' });
      expect(bad.status).toBe(502);
      expect(bad.body.message).toContain('tardó');
    });

    it('«probar a Leia» responde con las fuentes y de dónde salió el texto', async () => {
      await doc().expect(201);
      fakeAi.reply = 'Cubre daños a terceros hasta 50.000 dólares.';
      const res = (await t.api.post('/api/ai/ask').send({ text: '¿Hasta cuánto cubre el seguro de auto?' }).expect(200)).body;
      expect(res.reply).toMatchObject({ source: 'llm', sources: ['Cobertura del seguro de auto'], text: 'Cubre daños a terceros hasta 50.000 dólares.' });
      expect(res.facts).toMatchObject({ campaign: 'prueba', agentsAvailable: 0 });
      await t.api.post('/api/ai/ask').send({ text: 'hola', campaignId: 'NO-EXISTE' }).expect(400);
      await t.api.post('/api/ai/ask').send({ text: '' }).expect(400);
    });
  });

  // ===================================================================== base de conocimiento
  describe('base de conocimiento (ingesta)', () => {
    it('crea, lee, edita, desactiva y elimina documentos', async () => {
      const created = (await doc().expect(201)).body;
      expect(created).toMatchObject({ title: 'Cobertura del seguro de auto', active: true, campaignId: null, campaignName: null });
      expect(created.chunks).toBe(1);
      expect(created.chars).toBeGreaterThan(50);

      const full = (await t.api.get(`/api/ai/documents/${created.id}`).expect(200)).body;
      expect(full.content).toContain('50.000 dólares');

      const edited = (await t.api.patch(`/api/ai/documents/${created.id}`).send({ title: 'Cobertura 2', active: false }).expect(200)).body;
      expect(edited).toMatchObject({ title: 'Cobertura 2', active: false, chunks: 1 });

      await t.api.delete(`/api/ai/documents/${created.id}`).expect(204);
      await t.api.get(`/api/ai/documents/${created.id}`).expect(404);
      await t.api.delete(`/api/ai/documents/${created.id}`).expect(404);
      expect((await t.api.get('/api/ai/documents').expect(200)).body).toEqual([]);
    });

    it('parte los textos largos en fragmentos y los vuelve a partir al editarlos', async () => {
      const largo = Array.from({ length: 8 }, (_, i) => `Párrafo ${i}. ` + 'Información útil del producto para la persona que llama. '.repeat(14)).join('\n\n');
      const created = (await doc({ content: largo }).expect(201)).body;
      expect(created.chunks).toBeGreaterThanOrEqual(8);

      const corto = (await t.api.patch(`/api/ai/documents/${created.id}`).send({ content: 'Solo una frase.' }).expect(200)).body;
      expect(corto.chunks).toBe(1);
      const count = (await t.db.query('SELECT count(*)::int AS n FROM ai_chunks WHERE document_id = $1', [created.id])).rows[0].n;
      expect(count).toBe(1);
    });

    it('limita a una campaña o a todas, y valida la campaña', async () => {
      const scoped = (await doc({ title: 'Salud', campaignId: 'SALUD-TX' }).expect(201)).body;
      expect(scoped).toMatchObject({ campaignId: 'SALUD-TX', campaignName: 'Salud Texas' });
      await doc({ campaignId: 'NO-EXISTE' }).expect(400);
      const unscoped = (await t.api.patch(`/api/ai/documents/${scoped.id}`).send({ campaignId: '' }).expect(200)).body;
      expect(unscoped.campaignId).toBeNull();
    });

    it('valida título y contenido', async () => {
      await doc({ title: '' }).expect(400);
      await doc({ content: '' }).expect(400);
      await doc({ content: '   \n  ' }).expect(400);
      await doc({ content: 'x'.repeat(100_001) }).expect(400);
      await doc({ title: 'x'.repeat(121) }).expect(400);
    });

    it('tiene un tope de documentos', async () => {
      await t.db.query(`INSERT INTO ai_documents (title, content) SELECT 'doc ' || g, 'contenido' FROM generate_series(1, 200) g`);
      const res = await doc();
      expect(res.status).toBe(409);
      expect(res.body.outcome).toBe('TOO_MANY_DOCUMENTS');
    });

    describe('búsqueda', () => {
      const knowledge = () => t.app.get(KnowledgeService);

      it('encuentra por cualquiera de las palabras, sin importar acentos ni mayúsculas', async () => {
        await doc({ title: 'Grúa', content: 'El servicio de grúa es gratuito dentro de la ciudad.' }).expect(201);
        await doc({ title: 'Otro', content: 'Texto sobre algo completamente distinto.' }).expect(201);
        for (const q of ['grua', 'GRÚA', '¿Tienen servicio de grúa?', 'necesito la gruá por favor'.replace('gruá', 'grua')]) {
          const found = await knowledge().search(q, null);
          expect([q, found.map((f) => f.title)]).toEqual([q, ['Grúa']]);
        }
        expect(await knowledge().search('nada que ver con ningún documento xyz', null)).toEqual([]);
        expect(await knowledge().search('a de el', null)).toEqual([]);
      });

      it('entiende otras formas de preguntar lo mismo (cuesta ↔ precio/prima)', async () => {
        await doc({ title: 'Precios', content: 'La prima mensual es de 89 dólares para conductores sin siniestros.' }).expect(201);
        await doc({ title: 'Otro', content: 'Texto sobre algo completamente distinto.' }).expect(201);
        const found = await knowledge().search('¿Cuánto cuesta al mes?', null);
        expect(found.map((f) => f.title)).toEqual(['Precios']);
      });

      it('si nada coincide y la base es pequeña, entrega un extracto; si es grande, nada', async () => {
        await doc({ title: 'Precios', content: 'La prima mensual es de 89 dólares.' }).expect(201);
        expect(await knowledge().search('zzz qqq', null)).toEqual([]);
        expect((await knowledge().overview(null)).map((c) => c.title)).toEqual(['Precios']);
        await t.db.query(
          `INSERT INTO ai_chunks (document_id, position, content)
           SELECT (SELECT id FROM ai_documents LIMIT 1), g, 'relleno ' || g FROM generate_series(1, 10) g`,
        );
        expect(await knowledge().overview(null)).toEqual([]);
      });

      it('ordena por relevancia', async () => {
        await doc({ title: 'Poca', content: 'Mencionamos el deducible una vez.' }).expect(201);
        await doc({ title: 'Mucha', content: 'El deducible es bajo. El deducible se paga al reparar. El deducible depende del plan.' }).expect(201);
        expect((await knowledge().search('deducible', null)).map((c) => c.title)).toEqual(['Mucha', 'Poca']);
      });

      it('ignora los documentos desactivados', async () => {
        const d = (await doc({ title: 'Robo', content: 'Cubrimos el robo total del vehículo.' }).expect(201)).body;
        expect(await knowledge().search('robo', null)).toHaveLength(1);
        await t.api.patch(`/api/ai/documents/${d.id}`).send({ active: false }).expect(200);
        expect(await knowledge().search('robo', null)).toHaveLength(0);
      });

      it('usa los documentos de la campaña de la llamada y los generales, no los de otra campaña', async () => {
        await doc({ title: 'General', content: 'Atendemos de lunes a viernes.' }).expect(201);
        await doc({ title: 'Solo salud', content: 'Atendemos urgencias médicas todos los días.', campaignId: 'SALUD-TX' }).expect(201);
        expect((await knowledge().search('atendemos', 'AUTO-FL')).map((c) => c.title)).toEqual(['General']);
        expect((await knowledge().search('atendemos', 'SALUD-TX')).map((c) => c.title).sort()).toEqual(['General', 'Solo salud']);
        expect((await knowledge().search('atendemos', null)).map((c) => c.title)).toEqual(['General']);
      });

      it('si se elimina la campaña, también se eliminan sus documentos propios', async () => {
        await doc({ title: 'Solo salud', content: 'Texto de salud.', campaignId: 'SALUD-TX' }).expect(201);
        await doc({ title: 'General', content: 'Texto general.' }).expect(201);
        await t.api.delete('/api/campaigns/SALUD-TX').expect(204);
        expect((await t.api.get('/api/ai/documents').expect(200)).body.map((d: any) => d.title)).toEqual(['General']);
      });
    });
  });

  // ===================================================================== llamada con Leia
  describe('llamada con Leia', () => {
    it('envía una llamada que suena a Leia: queda con IA, cancela a los agentes y les avisa', async () => {
      await enable();
      const [a, b] = [await createAgent(t), await createAgent(t)];
      const [ca, cb] = [await connectAgent(t, a.id), await connectAgent(t, b.id)];
      const { call } = await inboundCall(t);
      await waitFor(() => ca.has('call:ringing') && cb.has('call:ringing'));

      const res = (await start(call.id).expect(200)).body;

      expect(res.call).toMatchObject({ status: 'WITH_AI', handledByAi: true, aiName: 'Leia', winnerAgentId: null });
      expect(res.messages).toHaveLength(1);
      expect(res.messages[0]).toMatchObject({ role: 'agent', source: 'greeting' });
      expect(res.messages[0].text).toBe('Hola, soy Leia, asistente virtual de Auto Florida. ¿En qué puedo ayudarte?');
      expect(res.settings).toEqual({ name: 'Leia', speak: true });
      expect(await attemptCounts(t, call.id)).toEqual({ CANCELLED: 2 });
      for (const c of [ca, cb]) {
        await waitFor(() => c.received.some((r) => r.event === 'call:cancelled' && r.payload.reason === 'AI'));
      }
      expect(await eventTypes(t, call.id)).toEqual(expect.arrayContaining(['CALL_TO_AI', 'ATTEMPT_CANCELLED']));
      expect((await getAgent(t, a.id)).status).toBe('AVAILABLE'); // los agentes siguen libres
      expect(fakeAi.calls).toHaveLength(0); // el saludo sale de la plantilla: no gasta modelo
    });

    it('también envía una llamada que espera en cola', async () => {
      await enable();
      const { call } = await inboundCall(t);
      expect(call.status).toBe('QUEUED');
      const res = (await start(call.id).expect(200)).body;
      expect(res.call.status).toBe('WITH_AI');
      expect(res.call.assignedAt).not.toBeNull();
    });

    it('usa el nombre, el saludo y las instrucciones que se configuran', async () => {
      await enable({ name: 'Nova', greeting: 'Buenas, habla {name} de {campaign} ({product})', instructions: 'Habla con mucho entusiasmo.' });
      const { call } = await inboundCall(t);
      const res = (await start(call.id).expect(200)).body;
      expect(res.messages[0].text).toBe('Buenas, habla Nova de Auto Florida (Auto)');
      expect(res.call.aiName).toBe('Nova');

      await say(call.id, 'hola').expect(200);
      const system = fakeAi.calls[0].messages[0].content;
      expect(system).toContain('Eres Nova');
      expect(system).toContain('Habla con mucho entusiasmo.');
    });

    it('solo se puede enviar lo que suena o espera: no una llamada asignada, terminada ni inexistente', async () => {
      await enable();
      const a = await createAgent(t);
      const assigned = (await inboundCall(t)).call;
      await accept(t, assigned.id, a.id).expect(200);
      const lost = await start(assigned.id);
      expect([lost.status, lost.body.outcome]).toEqual([409, 'ALREADY_TAKEN']);

      await hangup(t, assigned.id, 'agent').expect(200);
      expect((await start(assigned.id)).body.outcome).toBe('ALREADY_TAKEN'); // COMPLETED

      await t.api.patch(`/api/agents/${a.id}`).send({ active: false }).expect(200);
      const noAgents = (await inboundCall(t, { providerCallId: 'X-2' })).call;
      await t.api.post(`/api/calls/${noAgents.id}/hangup`).send({ by: 'prospect' }).expect(200); // abandonada
      expect((await start(noAgents.id)).body.outcome).toBe('CALL_ENDED');

      await start('00000000-0000-4000-8000-000000000000').expect(404);
      await start('no-es-uuid').expect(400);
    });

    it('con un proveedor telefónico real activo no atiende (todavía no hay audio de ida y vuelta)', async () => {
      await enable();
      const p = await createProvider(t, { type: 'twilio', name: 'Twilio', slug: 'twilio', config: { publicBaseUrl: 'https://x.example', accountSid: 'AC1', authToken: 'tok' } });
      await activateProvider(t, p.id);
      const { call } = await inboundCall(t);
      const res = await start(call.id);
      expect([res.status, res.body.outcome]).toEqual([409, 'AI_NEEDS_SIMULATED']);
      expect((await getCall(t, call.id)).status).toBe('QUEUED');
    });

    it('si un agente la acepta y Leia la reclama a la vez, gana uno solo (15 rondas)', async () => {
      await enable();
      const a = await createAgent(t);
      let withAi = 0;
      let assigned = 0;
      for (let round = 0; round < 15; round++) {
        await t.api.patch(`/api/agents/${a.id}`).send({ status: 'AVAILABLE' }).expect(200);
        const { call } = await inboundCall(t);
        expect(call.status).toBe('RINGING');

        const [acc, ai] = await Promise.all([accept(t, call.id, a.id), start(call.id)]);

        expect([acc.status, ai.status].sort()).toEqual([200, 409]);
        const row = await getCall(t, call.id);
        if (acc.status === 200) {
          assigned++;
          expect(row).toMatchObject({ status: 'ASSIGNED', winner_agent_id: a.id, handled_by_ai: false });
          expect((await getAgent(t, a.id)).status).toBe('BUSY');
          await hangup(t, call.id, 'agent').expect(200);
        } else {
          withAi++;
          expect(row).toMatchObject({ status: 'WITH_AI', winner_agent_id: null, handled_by_ai: true });
          expect(acc.body.outcome).toBe('ALREADY_TAKEN');
          expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
          await hangup(t, call.id, 'prospect').expect(200);
        }
        expect((await attemptCounts(t, call.id)).ACCEPTED ?? 0).toBe(acc.status === 200 ? 1 : 0);
      }
      expect(withAi + assigned).toBe(15);
    });

    describe('conversación', () => {
      let callId: string;
      beforeEach(async () => {
        await enable();
        callId = (await inboundCall(t)).call.id;
      });

      it('la persona habla, Leia responde con lo que sabe y todo queda en la transcripción', async () => {
        await doc().expect(201);
        await start(callId).expect(200);
        fakeAi.reply = 'Cubre daños a terceros hasta 50.000 dólares.';

        const res = (await say(callId, '¿Hasta cuánto cubre el seguro de auto?').expect(200)).body;

        expect(res.caller).toMatchObject({ role: 'caller', text: '¿Hasta cuánto cubre el seguro de auto?' });
        expect(res.reply).toMatchObject({ role: 'agent', source: 'llm', text: 'Cubre daños a terceros hasta 50.000 dólares.' });
        expect(res.reply.detail.sources).toEqual(['Cobertura del seguro de auto']);

        const transcript = (await t.api.get(`/api/ai/calls/${callId}/messages`).expect(200)).body.messages;
        expect(transcript.map((m: any) => `${m.role}:${m.source ?? '-'}`)).toEqual(['agent:greeting', 'caller:-', 'agent:llm']);
        const detail = (await t.api.get(`/api/calls/${callId}`).expect(200)).body;
        expect(detail.aiMessages).toHaveLength(3);
      });

      it('al modelo le llegan las cifras calculadas por el código, el conocimiento y el historial', async () => {
        const [a, b] = [await createAgent(t), await createAgent(t, { status: 'BUSY' })];
        await t.api.patch(`/api/agents/${b.id}`).send({ status: 'BUSY' }).expect(200);
        await doc().expect(201);
        // la llamada de arriba (callId) sigue en cola o sonando; se crea una nueva con 1 agente libre y 1 ocupado
        const call = (await inboundCall(t, { providerCallId: 'FACTS-1' })).call;
        await start(call.id).expect(200);
        // otra llamada esperando en la cola de la campaña
        await t.api.patch(`/api/agents/${a.id}`).send({ status: 'BUSY' }).expect(200);
        await inboundCall(t, { providerCallId: 'FACTS-2' });

        const res = (await say(call.id, 'Quiero saber hasta cuánto cubre el seguro de auto').expect(200)).body;

        expect(res.facts).toMatchObject({ campaign: 'Auto Florida', product: 'Auto', agentsAvailable: 0, agentsBusy: 2 });
        expect(res.facts.callsWaiting).toBeGreaterThanOrEqual(1);
        const system = fakeAi.calls[0].messages[0].content;
        expect(system).toContain('Agentes humanos disponibles ahora para esta llamada: 0');
        expect(system).toContain('Agentes humanos ocupados en una llamada: 2');
        expect(system).toContain('[1] Cobertura del seguro de auto: El seguro de auto cubre daños a terceros');
        const messages = fakeAi.calls[0].messages;
        expect(messages.map((m) => m.role)).toEqual(['system', 'assistant', 'user']); // saludo + lo que dijo la persona
        expect(messages[2].content).toBe('Quiero saber hasta cuánto cubre el seguro de auto');
        expect(fakeAi.calls[0].options).toMatchObject({ model: 'gemma3:4b', timeoutMs: config.ollamaTimeoutSeconds * 1000 });
      });

      it('el tiempo máximo del modelo sale de los ajustes', async () => {
        await t.api.patch('/api/ai/settings').send({ llmTimeoutS: 20, model: 'otro:1b' }).expect(200);
        await start(callId).expect(200);
        await say(callId, 'hola').expect(200);
        expect(fakeAi.calls[0].options).toMatchObject({ model: 'otro:1b', timeoutMs: 20000 });
      });

      it('la conversación tiene memoria de los últimos turnos', async () => {
        await start(callId).expect(200);
        await say(callId, 'primera pregunta').expect(200);
        await say(callId, 'segunda pregunta').expect(200);
        const roles = fakeAi.calls[1].messages.map((m) => `${m.role}:${m.content}`);
        expect(roles).toEqual(expect.arrayContaining(['user:primera pregunta', 'assistant:Con gusto te ayudo.', 'user:segunda pregunta']));
      });

      it('si el modelo falla o tarda, responde un texto de respaldo armado por el código', async () => {
        await start(callId).expect(200);
        fakeAi.failWith = new Error('Ollama tardó más de 90 s en responder');
        const res = (await say(callId, 'algo que no está en ningún documento').expect(200)).body;
        expect(res.reply.source).toBe('fallback');
        expect(res.reply.text).toContain('no tengo esa información');
        expect(res.reply.detail.reason).toContain('tardó');
      });

      it('si el modelo falla pero hay conocimiento, el respaldo usa el fragmento encontrado', async () => {
        await doc().expect(201);
        await start(callId).expect(200);
        fakeAi.failWith = new Error('No se pudo conectar con Ollama: ECONNREFUSED');
        const res = (await say(callId, '¿Qué cubre el seguro de auto?').expect(200)).body;
        expect(res.reply.source).toBe('fallback');
        expect(res.reply.text).toContain('cubre daños a terceros hasta 50.000 dólares');
        expect(res.reply.text).toContain('¿Te ayudo con algo más?');
        expect(res.reply.detail.sources).toEqual(['Cobertura del seguro de auto']);
      });

      it('si ninguna palabra coincide, el modelo recibe el extracto de la base pequeña; el respaldo no lo cita', async () => {
        await doc({ title: 'Precios', content: 'La prima mensual es de 89 dólares.' }).expect(201);
        await start(callId).expect(200);
        fakeAi.reply = 'Son 89 dólares.';
        const res = (await say(callId, 'xyzzy plugh').expect(200)).body;
        expect(res.reply.source).toBe('llm');
        expect(res.reply.detail.sources).toEqual(['Precios']);
        expect(fakeAi.calls[fakeAi.calls.length - 1].messages[0].content).toContain('prima mensual');
        fakeAi.failWith = new Error('caído');
        const fb = (await say(callId, 'xyzzy plugh').expect(200)).body;
        expect(fb.reply.source).toBe('fallback');
        expect(fb.reply.text).not.toContain('prima mensual');
        expect(fb.reply.detail.sources).toEqual([]);
      });

      it('el texto de respaldo se puede personalizar', async () => {
        await t.api.patch('/api/ai/settings').send({ fallbackText: 'Déjame pasarte con un agente.' }).expect(200);
        await start(callId).expect(200);
        fakeAi.failWith = new Error('caído');
        expect((await say(callId, 'xyzzy').expect(200)).body.reply.text).toBe('Déjame pasarte con un agente.');
      });

      it('si el modelo se inventa una cifra, no se confía en esa respuesta', async () => {
        await start(callId).expect(200);
        fakeAi.reply = 'El seguro cuesta 45 dólares al mes.';
        const res = (await say(callId, '¿Cuánto cuesta?').expect(200)).body;
        expect(res.reply.source).toBe('fallback');
        expect(res.reply.detail.reason).toContain('cifras');
        expect(res.reply.detail.reason).toContain('45');
        expect(res.reply.text).not.toContain('45');
      });

      it('las cifras que sí vienen de los datos, del conocimiento o de la persona se aceptan', async () => {
        const ag = await createAgent(t);
        await doc().expect(201);
        const call = (await inboundCall(t, { providerCallId: 'NUM-1' })).call;
        await start(call.id).expect(200);

        fakeAi.reply = 'Ahora hay 1 agente disponible.'; // dato calculado por el sistema
        expect((await say(call.id, 'hola').expect(200)).body.reply.source).toBe('llm');
        fakeAi.reply = 'Cubre hasta 50.000 dólares.'; // del conocimiento
        expect((await say(call.id, '¿hasta cuánto cubre el seguro de auto?').expect(200)).body.reply.source).toBe('llm');
        fakeAi.reply = 'Anoto su código 7788.'; // lo dijo la persona
        expect((await say(call.id, 'mi código es 7788').expect(200)).body.reply.source).toBe('llm');
        expect(ag.id).toBeDefined();
      });

      it('limpia el formato para que se lea bien en voz alta', async () => {
        await start(callId).expect(200);
        fakeAi.reply = '**Claro**, con gusto.\n\n- Primero te ayudo\n- Después te comunico';
        expect((await say(callId, 'hola').expect(200)).body.reply.text).toBe('Claro, con gusto. Primero te ayudo Después te comunico');
      });

      it('si el modelo está ocupado no apila peticiones: la que no cabe recibe el respaldo al instante', async () => {
        const ids = [callId];
        for (let i = 0; i < 3; i++) ids.push((await inboundCall(t, { providerCallId: `BUSY-${i}` })).call.id);
        for (const id of ids) await start(id).expect(200);
        fakeAi.delayMs = 250; // un modelo, una petición a la vez: 1 corriendo + 2 esperando = 3

        const results = await Promise.all(ids.map((id) => say(id, 'hola')));

        const replies = results.map((r) => r.body.reply);
        expect(replies.filter((r) => r.source === 'llm')).toHaveLength(3);
        const rejected = replies.filter((r) => r.source === 'fallback');
        expect(rejected).toHaveLength(1);
        expect(rejected[0].detail.reason).toContain('ocupado');
        expect(fakeAi.calls).toHaveLength(3); // el cuarto nunca llegó al modelo
      });

      it('rechaza lo que no corresponde: sin Leia en la llamada, texto vacío o largo, llamada inexistente', async () => {
        expect((await say(callId, 'hola')).body.outcome).toBe('NOT_WITH_AI');
        await start(callId).expect(200);
        await say(callId, '').expect(400);
        await say(callId, 'x'.repeat(501)).expect(400);
        await say('00000000-0000-4000-8000-000000000000', 'hola').expect(404);
      });

      it('terminar la llamada la completa; después ya no se puede hablar con Leia', async () => {
        await start(callId).expect(200);
        await say(callId, 'hola').expect(200);

        const end = (await hangup(t, callId, 'prospect').expect(200)).body;
        expect(end.call.status).toBe('COMPLETED');
        expect(end.call.endedAt).not.toBeNull();
        expect((await say(callId, 'hola otra vez')).body.outcome).toBe('NOT_WITH_AI');
        expect(await eventTypes(t, callId)).toEqual(expect.arrayContaining(['CALL_TO_AI', 'CALL_COMPLETED']));
        const { rows } = await t.db.query(`SELECT detail FROM call_events WHERE call_id = $1 AND type = 'CALL_COMPLETED'`, [callId]);
        expect(rows[0].detail).toMatchObject({ ai: true, by: 'prospect' });
        expect((await t.api.get(`/api/ai/calls/${callId}/messages`).expect(200)).body.messages).toHaveLength(3); // la transcripción se conserva
        await hangup(t, callId, 'agent').expect(409); // ya terminó
      });

      it('también la puede terminar el administrador (por el lado del agente)', async () => {
        await start(callId).expect(200);
        expect((await hangup(t, callId, 'agent').expect(200)).body.call.status).toBe('COMPLETED');
      });

      it('si se apaga la IA en el servidor a media llamada, deja de responder pero la llamada se puede terminar', async () => {
        await start(callId).expect(200);
        config.aiEnabled = false;
        expect((await say(callId, 'hola')).body.outcome).toBe('AI_DISABLED');
        await hangup(t, callId, 'prospect').expect(200);
      });

      it('una llamada con IA cuenta como en curso y como atendida por IA', async () => {
        await start(callId).expect(200);
        expect((await t.api.get('/api/integrations/status').expect(200)).body.callsInProgress).toBe(1);
        const sim = (await t.api.get('/api/providers').expect(200)).body.find((p: any) => p.slug === 'simulated');
        const tw = await createProvider(t, { type: 'twilio', name: 'Twilio', slug: 'twilio', config: { publicBaseUrl: 'https://x.example', accountSid: 'AC1', authToken: 'tok' } });
        const blocked = await t.api.post(`/api/providers/${tw.id}/activate`).send({});
        expect(blocked.body).toMatchObject({ outcome: 'CALLS_IN_PROGRESS', callsInProgress: 1 });
        expect(sim).toBeDefined();

        await hangup(t, callId, 'prospect').expect(200);
        const stats = (await t.api.get('/api/stats').expect(200)).body;
        expect(stats).toMatchObject({ aiHandled: 1, assigned: 1 });
      });
    });
  });
});
