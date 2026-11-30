import http from 'http';
import { AddressInfo } from 'net';
import { config } from '../src/config';
import { KokoroSynthesizer } from '../src/ai/kokoro.synthesizer';
import { OllamaProvider } from '../src/ai/ollama.provider';
import { WhisperRecognizer } from '../src/ai/whisper.recognizer';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Servidor falso que responde lo que la prueba le indique y anota lo que recibe. */
async function fakeServer() {
  const seen: Seen[] = [];
  let handler: (req: Seen, res: http.ServerResponse) => unknown = (_r, res) => {
    res.statusCode = 200;
    res.end('{}');
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const entry = { method: req.method!, url: req.url!, headers: req.headers, body };
      seen.push(entry);
      await handler(entry, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    respond: (h: typeof handler) => (handler = h),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('Ollama (texto)', () => {
  let srv: Awaited<ReturnType<typeof fakeServer>>;
  const saved = config.ollamaUrl;
  const ollama = new OllamaProvider();

  beforeAll(async () => {
    srv = await fakeServer();
    config.ollamaUrl = srv.url;
  });
  afterAll(async () => {
    config.ollamaUrl = saved;
    await srv.close();
  });
  beforeEach(() => (srv.seen.length = 0));

  it('llama a POST /api/chat con el formato de Ollama y toma message.content', async () => {
    srv.respond((_r, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ model: 'gemma3:4b', message: { role: 'assistant', content: '  Hola, claro que sí.  ' }, done: true }));
    });

    const text = await ollama.chat([{ role: 'user', content: 'Hola' }], { model: 'gemma3:4b', timeoutMs: 2000 });

    expect(text).toBe('Hola, claro que sí.');
    expect(srv.seen).toHaveLength(1);
    expect(srv.seen[0]).toMatchObject({ method: 'POST', url: '/api/chat' });
    const body = JSON.parse(srv.seen[0].body);
    expect(body).toMatchObject({ model: 'gemma3:4b', stream: false, messages: [{ role: 'user', content: 'Hola' }] });
    expect(body.options).toMatchObject({ num_predict: 160, temperature: 0.3, num_ctx: 2048 });
  });

  it('respeta los límites de respuesta que se le pidan', async () => {
    srv.respond((_r, res) => res.end(JSON.stringify({ message: { content: 'ok' } })));
    await ollama.chat([{ role: 'user', content: 'x' }], { model: 'm', timeoutMs: 1000, maxTokens: 12, temperature: 0 });
    expect(JSON.parse(srv.seen[0].body).options).toMatchObject({ num_predict: 12, temperature: 0 });
  });

  it('explica el error cuando Ollama responde mal o vacío', async () => {
    srv.respond((_r, res) => {
      res.statusCode = 404;
      res.end('{"error":"model \'x\' not found"}');
    });
    await expect(ollama.chat([{ role: 'user', content: 'x' }], { model: 'x', timeoutMs: 1000 })).rejects.toThrow(/Ollama respondió 404.*not found/);

    srv.respond((_r, res) => res.end(JSON.stringify({ message: { content: '   ' } })));
    await expect(ollama.chat([{ role: 'user', content: 'x' }], { model: 'm', timeoutMs: 1000 })).rejects.toThrow(/vacía/);
  });

  it('aborta cuando el modelo tarda más del tiempo permitido', async () => {
    srv.respond(async (_r, res) => {
      await new Promise((r) => setTimeout(r, 600));
      res.end(JSON.stringify({ message: { content: 'tarde' } }));
    });
    const started = Date.now();
    await expect(ollama.chat([{ role: 'user', content: 'x' }], { model: 'm', timeoutMs: 150 })).rejects.toThrow(/tardó más de/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('avisa con claridad si no hay nadie escuchando', async () => {
    config.ollamaUrl = 'http://127.0.0.1:1';
    try {
      await expect(ollama.chat([{ role: 'user', content: 'x' }], { model: 'm', timeoutMs: 1000 })).rejects.toThrow(/No se pudo conectar con Ollama/);
      expect((await ollama.health('m')).ok).toBe(false);
    } finally {
      config.ollamaUrl = srv.url;
    }
  });

  it('health y models consultan /api/tags y reconocen el modelo (con o sin :latest)', async () => {
    srv.respond((_r, res) => res.end(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'llama3:latest' }] })));
    expect(await ollama.models()).toEqual(['gemma3:4b', 'llama3:latest']);
    expect(await ollama.health('gemma3:4b')).toMatchObject({ ok: true });
    expect(await ollama.health('llama3')).toMatchObject({ ok: true });
    const missing = await ollama.health('otro:7b');
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('ollama pull otro:7b');
    expect(srv.seen.every((s) => s.url === '/api/tags')).toBe(true);
  });
});

describe('Kokoro (voz)', () => {
  let srv: Awaited<ReturnType<typeof fakeServer>>;
  const saved = config.kokoroUrl;
  const kokoro = new KokoroSynthesizer();

  beforeAll(async () => {
    srv = await fakeServer();
    config.kokoroUrl = srv.url;
  });
  afterAll(async () => {
    config.kokoroUrl = saved;
    await srv.close();
  });
  beforeEach(() => (srv.seen.length = 0));

  it('llama a POST /v1/audio/speech con el formato compatible con OpenAI y devuelve los bytes', async () => {
    const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x01, 0x02]);
    srv.respond((_r, res) => {
      res.setHeader('content-type', 'audio/mpeg');
      res.end(mp3);
    });

    const result = await kokoro.synthesize('Hola, soy Leia', { voice: 'ef_dora', timeoutMs: 2000 });

    expect(result.audio.equals(mp3)).toBe(true);
    expect(result.contentType).toBe('audio/mpeg');
    expect(srv.seen[0]).toMatchObject({ method: 'POST', url: '/v1/audio/speech' });
    expect(JSON.parse(srv.seen[0].body)).toEqual({ model: 'kokoro', input: 'Hola, soy Leia', voice: 'ef_dora', response_format: 'mp3' });
  });

  it('explica los errores: respuesta mala, audio vacío, tiempo agotado y servicio caído', async () => {
    srv.respond((_r, res) => {
      res.statusCode = 500;
      res.end('boom');
    });
    await expect(kokoro.synthesize('x', { voice: 'ef_dora', timeoutMs: 1000 })).rejects.toThrow(/Kokoro respondió 500/);

    srv.respond((_r, res) => res.end(''));
    await expect(kokoro.synthesize('x', { voice: 'ef_dora', timeoutMs: 1000 })).rejects.toThrow(/vacío/);

    srv.respond(async (_r, res) => {
      await new Promise((r) => setTimeout(r, 600));
      res.end('tarde');
    });
    await expect(kokoro.synthesize('x', { voice: 'ef_dora', timeoutMs: 150 })).rejects.toThrow(/tardó más de/);

    config.kokoroUrl = 'http://127.0.0.1:1';
    try {
      await expect(kokoro.synthesize('x', { voice: 'ef_dora', timeoutMs: 1000 })).rejects.toThrow(/No se pudo conectar con Kokoro/);
    } finally {
      config.kokoroUrl = srv.url;
    }
  });

  it('voices entiende el formato de objetos de kokoro-fastapi v0.10.0', async () => {
    srv.respond((_r, res) =>
      res.end(JSON.stringify({ voices: [{ id: 'ef_dora', name: 'ef_dora', target_quality: null }, { id: 'em_alex', name: 'em_alex' }] })),
    );
    expect(await kokoro.voices()).toEqual(['ef_dora', 'em_alex']);
    expect((await kokoro.health('ef_dora')).ok).toBe(true);
  });

  it('voices y health consultan /v1/audio/voices y reconocen la voz', async () => {
    srv.respond((_r, res) => res.end(JSON.stringify({ voices: ['ef_dora', 'em_alex'] })));
    expect(await kokoro.voices()).toEqual(['ef_dora', 'em_alex']);
    expect(await kokoro.health('ef_dora')).toMatchObject({ ok: true });
    const missing = await kokoro.health('xx_nadie');
    expect(missing.ok).toBe(false);
    expect(srv.seen.every((s) => s.url === '/v1/audio/voices')).toBe(true);
  });
});

describe('Whisper (voz a texto)', () => {
  let srv: Awaited<ReturnType<typeof fakeServer>>;
  const saved = config.whisperUrl;
  const whisper = new WhisperRecognizer();

  beforeAll(async () => {
    srv = await fakeServer();
    config.whisperUrl = srv.url;
  });
  afterAll(async () => {
    config.whisperUrl = saved;
    await srv.close();
  });
  beforeEach(() => (srv.seen.length = 0));

  it('llama a POST /v1/audio/transcriptions con multipart (file, model, language) y toma text', async () => {
    srv.respond((_r, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ text: '  Hola, ¿cuánto cuesta?  ' }));
    });
    const text = await whisper.transcribe(Buffer.from('AUDIO-FALSO'), 'audio/webm;codecs=opus', { language: 'es', timeoutMs: 2000 });
    expect(text).toBe('Hola, ¿cuánto cuesta?');

    expect(srv.seen).toHaveLength(1);
    const req = srv.seen[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/v1/audio/transcriptions');
    expect(req.headers['content-type']).toContain('multipart/form-data');
    expect(req.body).toContain('name="model"');
    expect(req.body).toContain(config.whisperModel);
    expect(req.body).toContain('name="language"');
    expect(req.body).toMatch(/name="file"; filename="voz\.webm"/);
    expect(req.body).toContain('AUDIO-FALSO');
  });

  it('elige la extensión según el tipo de audio', async () => {
    srv.respond((_r, res) => res.end('{"text":"ok"}'));
    await whisper.transcribe(Buffer.from('x'), 'audio/wav', { language: 'es', timeoutMs: 2000 });
    await whisper.transcribe(Buffer.from('x'), 'audio/mp4', { language: 'es', timeoutMs: 2000 });
    expect(srv.seen[0].body).toContain('filename="voz.wav"');
    expect(srv.seen[1].body).toContain('filename="voz.m4a"');
  });

  it('un audio sin voz devuelve texto vacío (no es un error)', async () => {
    srv.respond((_r, res) => res.end('{"text":""}'));
    expect(await whisper.transcribe(Buffer.from('x'), 'audio/webm', { language: 'es', timeoutMs: 2000 })).toBe('');
  });

  it('errores del servidor, tiempo agotado y servidor caído dan mensajes claros', async () => {
    srv.respond((_r, res) => {
      res.statusCode = 404;
      res.end('Model not found');
    });
    await expect(whisper.transcribe(Buffer.from('x'), 'audio/webm', { language: 'es', timeoutMs: 1000 })).rejects.toThrow(/respondió 404/);

    srv.respond(async (_r, res) => {
      await new Promise((r) => setTimeout(r, 600));
      res.end('{"text":"tarde"}');
    });
    await expect(whisper.transcribe(Buffer.from('x'), 'audio/webm', { language: 'es', timeoutMs: 150 })).rejects.toThrow(/tardó más de/);

    config.whisperUrl = 'http://127.0.0.1:1';
    try {
      await expect(whisper.transcribe(Buffer.from('x'), 'audio/webm', { language: 'es', timeoutMs: 1000 })).rejects.toThrow(/No se pudo conectar/);
      expect((await whisper.health()).ok).toBe(false);
    } finally {
      config.whisperUrl = srv.url;
    }
  });

  it('health consulta /health y comprueba que el modelo de voz esté descargado', async () => {
    srv.respond((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/health' ? 'OK' : JSON.stringify({ data: [{ id: config.whisperModel }] }));
    });
    expect((await whisper.health()).ok).toBe(true);
    expect(srv.seen.map((s) => s.url)).toEqual(['/health', '/v1/models']);

    srv.respond((req, res) => res.end(req.url === '/health' ? 'OK' : JSON.stringify({ data: [{ id: 'otro/modelo' }] })));
    const missing = await whisper.health();
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('falta descargar el modelo');
  });
});
