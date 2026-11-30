import { BusyError } from '../src/ai/ai.ports';
import { Limiter } from '../src/ai/limiter';
import {
  DEFAULTS,
  applyTemplate,
  buildSystemPrompt,
  chunkText,
  factLines,
  fallbackReply,
  numbersIn,
  searchTerms,
  isYes,
  offersHandover,
  promisesHandover,
  wantsHuman,
  snippet,
  tidy,
  ungroundedNumbers,
} from '../src/ai/leia.prompt';

const facts = {
  campaign: 'Auto Florida',
  product: 'Auto',
  time: '14:30',
  agentsAvailable: 3,
  agentsBusy: 2,
  callsWaiting: 1,
  elapsedSeconds: 42,
};

describe('Leia: piezas puras', () => {
  describe('cifras', () => {
    it('extrae los números ignorando separadores de miles y decimales', () => {
      expect(numbersIn('Son 1.200 dólares, 3,5 meses y 20 días')).toEqual(['1200', '35', '20']);
      expect(numbersIn('sin números')).toEqual([]);
    });

    it('detecta solo los números que no vienen de las fuentes permitidas', () => {
      const allowed = 'Agentes disponibles: 3\nLa cobertura es de 100.000 dólares';
      expect(ungroundedNumbers('Hay 3 agentes y la cobertura es de 100.000', allowed)).toEqual([]);
      expect(ungroundedNumbers('Cuesta 45 dólares al mes', allowed)).toEqual(['45']);
      expect(ungroundedNumbers('Hay 3 agentes, 7 en total y 7 de nuevo', allowed)).toEqual(['7']); // sin repetir
      expect(ungroundedNumbers('1.000 es lo mismo que 1000', 'el monto es 1000')).toEqual([]);
    });
  });

  describe('prompt', () => {
    it('lleva las cifras calculadas por el código, el conocimiento y las reglas', () => {
      const prompt = buildSystemPrompt({
        name: 'Leia',
        instructions: DEFAULTS.instructions,
        facts,
        chunks: [{ documentId: 'd1', title: 'Cobertura', content: 'Cubre daños a terceros hasta 50.000 dólares.' }],
      });
      expect(prompt).toContain('Eres Leia');
      expect(prompt).toContain('Agentes humanos disponibles ahora para esta llamada: 3');
      expect(prompt).toContain('Segundos transcurridos desde que entró esta llamada: 42');
      expect(prompt).toContain('[1] Cobertura: Cubre daños a terceros hasta 50.000 dólares.');
      expect(prompt).toContain('No inventes precios');
      expect(prompt).toContain('las calculó el sistema');
    });

    it('si no hay conocimiento relevante lo dice, para que no invente', () => {
      const prompt = buildSystemPrompt({ name: 'Leia', instructions: '', facts, chunks: [] });
      expect(prompt).toContain('no hay información sobre lo que se preguntó');
    });

    it('factLines expone exactamente los datos', () => {
      expect(factLines(facts)).toHaveLength(7);
    });
  });

  describe('texto', () => {
    it('tidy deja el texto listo para leerse en voz alta', () => {
      expect(tidy('**Hola**, claro.\n\n- Primero\n- Segundo   fin')).toBe('Hola, claro. Primero Segundo fin');
      const largo = 'Frase uno. '.repeat(100);
      const corto = tidy(largo, 100);
      expect(corto.length).toBeLessThanOrEqual(100);
      expect(corto.endsWith('.')).toBe(true);
    });

    it('applyTemplate reemplaza los marcadores conocidos y deja los demás', () => {
      expect(applyTemplate('Hola, soy {name} de {campaign} {otro}', { name: 'Leia', campaign: 'Auto' })).toBe('Hola, soy Leia de Auto {otro}');
    });

    it('snippet corta en una frase', () => {
      const first = 'Primera frase de una longitud razonable para el ejemplo.';
      expect(snippet(`${first} ${'x'.repeat(300)}`, 100)).toBe(first);
      expect(snippet('Texto corto.', 100)).toBe('Texto corto.');
    });

    it('fallbackReply usa el mejor fragmento o, si no hay, el texto de respaldo', () => {
      const fb = 'No tengo esa información.';
      expect(fallbackReply({ chunks: [], fallbackText: fb })).toBe(fb);
      const withChunk = fallbackReply({ chunks: [{ documentId: 'd', title: 'T', content: 'El deducible es bajo.' }], fallbackText: fb });
      expect(withChunk).toContain('El deducible es bajo.');
      expect(withChunk).toContain('¿Te ayudo con algo más?');
    });
  });

  describe('fragmentos y búsqueda', () => {
    it('chunkText respeta el tamaño máximo y no pierde texto', () => {
      const parrafo = 'Esta es una frase de ejemplo para el documento. ';
      const texto = Array.from({ length: 6 }, (_, i) => parrafo.repeat(20) + `Fin ${i}.`).join('\n\n');
      const chunks = chunkText(texto, 700);
      expect(chunks.length).toBeGreaterThan(5);
      expect(chunks.every((c) => c.length <= 700)).toBe(true);
      for (let i = 0; i < 6; i++) expect(chunks.join(' ')).toContain(`Fin ${i}.`);
    });

    it('junta párrafos cortos en un solo fragmento y descarta vacíos', () => {
      expect(chunkText('Uno.\n\nDos.\n\n\n\nTres.')).toEqual(['Uno. Dos. Tres.']);
      expect(chunkText('   \n\n  ')).toEqual([]);
    });

    it('divide una frase enorme sin cortes de puntuación', () => {
      const chunks = chunkText('a'.repeat(2000), 700);
      expect(chunks.length).toBe(3);
      expect(chunks.every((c) => c.length <= 700)).toBe(true);
    });

    it('wantsHuman reconoce que la persona pide hablar con un agente (y no se confunde con preguntas del seguro)', () => {
      const yes = [
        'Quiero hablar con un agente',
        'Pásame con una persona, por favor',
        'transfiéreme con un asesor',
        'Comunícame con alguien',
        'necesito un agente humano',
        'quiero un agente',
        '¿Me puede atender una persona real?',
        'no quiero hablar con un robot',
        'prefiero no hablar con una máquina',
        'PÁSAME CON UN HUMANO',
        'ponme con un representante',
        // errores de dedo y de transcripción reales
        'Me trasciere con un agente, por favor.',
        'Puedes traferme con un agente, por favor.',
        'transferirme con alguien',
        'tranfiéreme con una persona',
      ];
      const no = [
        '¿Cuánto cuesta el seguro al mes?',
        '¿Qué cubre la póliza?',
        'el agente de mi seguro anterior me cobró mucho',
        'Hola, buenas tardes',
        '¿Puedo cancelar cuando quiera?',
        'quiero saber si cubre a mi esposa',
        'gracias, eso es todo',
        '',
      ];
      for (const t of yes) expect([t, wantsHuman(t)]).toEqual([t, true]);
      for (const t of no) expect([t, wantsHuman(t)]).toEqual([t, false]);
    });

    it('promisesHandover distingue prometer pasar la llamada de ofrecerlo', () => {
      for (const t of ['Entendido. Te estoy comunicando con un agente ahora mismo.', 'Comunicaré tu solicitud a un agente. Por favor, espera un momento.', 'Te transfiero con un asesor.', 'Voy a pasarte con un agente.']) {
        expect([t, promisesHandover(t)]).toEqual([t, true]);
      }
      for (const t of ['Te puedo comunicar con un agente para que te dé esos detalles.', 'Si quieres, te comunico con uno de nuestros agentes.', 'La prima es accesible.', '¿Quieres que te comunique con un agente?']) {
        expect([t, promisesHandover(t)]).toEqual([t, false]);
      }
    });

    it('offersHandover e isYes entienden «sí» a una oferta de pasar con una persona', () => {
      expect(offersHandover('Si quieres, te comunico con uno de nuestros agentes.')).toBe(true);
      expect(offersHandover('Lo siento, no tengo esa información. ¿Quieres que te comunique con un agente?')).toBe(true);
      expect(offersHandover('La prima mensual es accesible.')).toBe(false);
      for (const t of ['Sí', 'sí, por favor', 'Claro', 'ok dale', 'Sí quiero']) expect([t, isYes(t)]).toEqual([t, true]);
      for (const t of ['No', 'no gracias', '¿Cuánto cuesta el seguro al mes?', 'sí pero antes dime el precio de la grúa y el deducible', '']) expect([t, isYes(t)]).toEqual([t, false]);
    });

    it('searchTerms quita acentos, símbolos, palabras cortas y repetidas', () => {
      expect(searchTerms('¿Cuánto cuesta la cobertura? ¡La cobertura!')).toEqual(['cuanto', 'cuesta', 'cobertura']);
      expect(searchTerms('a de el')).toEqual([]);
      expect(searchTerms('x'.repeat(5) + ' ' + Array.from({ length: 30 }, (_, i) => `palabra${i}`).join(' '), 5)).toHaveLength(5);
    });
  });
});

describe('Limiter', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('deja pasar de a una tarea, en orden, y rechaza cuando la cola está llena', async () => {
    const limiter = new Limiter(1, 2, 'El modelo');
    const order: string[] = [];
    const task = (name: string) => () =>
      (async () => {
        order.push(`+${name}`);
        await sleep(40);
        order.push(`-${name}`);
        return name;
      })();

    const running = [limiter.run(task('a')), limiter.run(task('b')), limiter.run(task('c'))];
    await expect(limiter.run(task('d'))).rejects.toBeInstanceOf(BusyError); // 1 corriendo + 2 esperando: no cabe otra
    expect(await Promise.all(running)).toEqual(['a', 'b', 'c']);
    expect(order).toEqual(['+a', '-a', '+b', '-b', '+c', '-c']); // nunca dos a la vez
    expect(limiter.load).toEqual({ running: 0, waiting: 0 });
  });

  it('un error en una tarea no bloquea a las siguientes', async () => {
    const limiter = new Limiter(1, 2, 'x');
    await expect(limiter.run(async () => { throw new Error('falló'); })).rejects.toThrow('falló');
    expect(await limiter.run(async () => 'sigue')).toBe('sigue');
  });

  it('con más cupo corre varias a la vez', async () => {
    const limiter = new Limiter(2, 0, 'voz');
    let simultaneous = 0;
    let max = 0;
    const t = async () => {
      max = Math.max(max, ++simultaneous);
      await sleep(30);
      simultaneous--;
    };
    await Promise.all([limiter.run(t), limiter.run(t)]);
    expect(max).toBe(2);
    await expect(Promise.all([limiter.run(t), limiter.run(t), limiter.run(t)])).rejects.toBeInstanceOf(BusyError);
  });
});
