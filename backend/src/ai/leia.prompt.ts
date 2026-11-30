/**
 * Piezas puras (sin red ni base de datos) con las que se arma lo que Leia le pide al modelo y se valida lo que responde.
 * Regla de oro: el modelo REDACTA, pero las cifras las calcula el código y se las entrega como datos; luego se comprueba
 * que en la respuesta no aparezca ningún número que el modelo se haya inventado.
 */

export interface Facts {
  campaign: string;
  product: string;
  time: string;
  agentsAvailable: number;
  agentsBusy: number;
  callsWaiting: number;
  elapsedSeconds: number;
}

export interface KnowledgeChunk {
  documentId: string;
  title: string;
  content: string;
}

export const DEFAULTS = {
  greeting: 'Hola, soy {name}, asistente virtual de {campaign}. ¿En qué puedo ayudarte?',
  instructions:
    'Sé amable y profesional.',
  fallbackText:
    'Lo siento, en este momento no tengo esa información. Si quieres, te comunico con uno de nuestros agentes.',
};

/** Datos calculados por el sistema, listos para ponerlos en el prompt. */
export function factLines(f: Facts): string[] {
  return [
    `Campaña: ${f.campaign}`,
    `Producto: ${f.product}`,
    `Hora local: ${f.time}`,
    `Agentes humanos disponibles ahora para esta llamada: ${f.agentsAvailable}`,
    `Agentes humanos ocupados en una llamada: ${f.agentsBusy}`,
    `Llamadas esperando en la cola de esta campaña: ${f.callsWaiting}`,
    `Segundos transcurridos desde que entró esta llamada: ${f.elapsedSeconds}`,
  ];
}

export function buildSystemPrompt(opts: {
  name: string;
  instructions: string;
  facts: Facts;
  chunks: KnowledgeChunk[];
}): string {
  const knowledge = opts.chunks.length
    ? opts.chunks.map((c, i) => `[${i + 1}] ${c.title}: ${c.content}`).join('\n')
    : '(no hay información sobre lo que se preguntó)';
  return [
    `Eres ${opts.name}, una asistente virtual que atiende por teléfono una llamada entrante. Hablas en español.`,
    'Tu respuesta se leerá en voz alta: usa frases cortas y naturales, máximo tres oraciones, sin listas, sin formato y sin emojis.',
    'Responde SOLO con la información de CONOCIMIENTO y de DATOS. Si lo que preguntan no está ahí, dilo con honestidad y pregunta si quiere que lo comuniquen con un agente humano (como pregunta: «¿Quieres que te comunique con un agente?»; no lo des por hecho). No inventes precios, coberturas, plazos ni ninguna cifra.',
    'Tú no puedes transferir la llamada ni comunicar a la persona con nadie: eso lo hace el sistema cuando ella lo pide. No digas que lo estás haciendo; si te lo piden, di solo «Claro, te comunico con un agente».',
    'Las cifras de DATOS las calculó el sistema: úsalas tal cual si hacen falta; no las cambies ni calcules otras.',
    opts.instructions,
    '',
    'DATOS (calculados por el sistema):',
    ...factLines(opts.facts).map((l) => `- ${l}`),
    '',
    'CONOCIMIENTO:',
    knowledge,
  ].join('\n');
}

/** Números que aparecen en un texto, sin separadores de miles ni de decimales (1.200 → 1200, 3,5 → 35). */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]/g, ''));
}

/** Números de la respuesta que no están en ninguna de las fuentes permitidas (datos, conocimiento, lo que dijo la persona). */
export function ungroundedNumbers(reply: string, allowedText: string): string[] {
  const allowed = new Set(numbersIn(allowedText));
  return [...new Set(numbersIn(reply).filter((n) => !allowed.has(n)))];
}

/** Deja la respuesta lista para leerse en voz alta: sin formato de Markdown y en un solo párrafo. */
export function tidy(raw: string, max = 600): string {
  let text = raw
    .replace(/[*_#`>~]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > max) {
    const cut = text.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    text = end > max * 0.4 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
  }
  return text;
}

export function applyTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, key) => vars[key] ?? m);
}

/** Primeras frases de un fragmento, hasta ~max caracteres. */
export function snippet(content: string, max = 260): string {
  const text = content.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return end > max * 0.4 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/** Texto de respaldo, armado solo con código: lo que se dice cuando el modelo falla, tarda o se inventa una cifra. */
export function fallbackReply(opts: { chunks: KnowledgeChunk[]; fallbackText: string }): string {
  if (opts.chunks.length) return `Con gusto. ${snippet(opts.chunks[0].content)} ¿Te ayudo con algo más?`;
  return opts.fallbackText;
}

/** Parte un texto largo en fragmentos de hasta `max` caracteres, respetando párrafos y frases. */
export function chunkText(text: string, max = 700): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const p of paragraphs) {
    if (p.length <= max) {
      pieces.push(p);
      continue;
    }
    // un párrafo largo se divide por frases; si una frase sola es muy larga, por tamaño
    let current = '';
    for (const sentence of p.split(/(?<=[.!?])\s+/)) {
      for (let s = sentence; s.length > 0; ) {
        const part = s.length > max ? s.slice(0, max) : s;
        s = s.slice(part.length);
        if ((current + ' ' + part).trim().length > max) {
          if (current) pieces.push(current);
          current = part;
        } else {
          current = (current + ' ' + part).trim();
        }
      }
    }
    if (current) pieces.push(current);
  }

  // se juntan fragmentos pequeños contiguos para no tener cientos de migajas
  const chunks: string[] = [];
  for (const piece of pieces) {
    const last = chunks[chunks.length - 1];
    if (last && last.length + piece.length + 1 <= max) chunks[chunks.length - 1] = `${last} ${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

/** Palabras con las que buscar en la base de conocimiento (sin acentos, sin símbolos, sin repetidas). */
export function searchTerms(text: string, limit = 12): string[] {
  const words = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .match(/[a-z0-9ñ]{3,}/g);
  return [...new Set(words ?? [])].slice(0, limit);
}

/**
 * La búsqueda es por palabras, no por significado: «¿cuánto cuesta?» no encuentra un texto que dice «precio» o «prima».
 * Para cubrir las formas más comunes de preguntar, se añaden palabras equivalentes a las de la pregunta.
 */
const SYNONYM_GROUPS: string[][] = [
  ['cuesta', 'cuestan', 'costo', 'costos', 'cobran', 'cobra', 'pago', 'pagar', 'pagas', 'paga', 'precio', 'precios', 'valor', 'vale', 'tarifa', 'prima', 'mensual', 'mensualidad', 'cuota', 'dolares', 'barato', 'caro'],
  ['cubre', 'cubren', 'cubierto', 'cobertura', 'coberturas', 'incluye', 'incluyen', 'ampara', 'protege', 'proteccion'],
  ['cancelar', 'cancelo', 'cancelacion', 'anular', 'baja', 'devolucion', 'reembolso'],
  ['contratar', 'contrato', 'comprar', 'adquirir', 'tramite', 'solicitar', 'requisitos', 'necesito', 'documentos', 'licencia'],
  ['choque', 'choco', 'chocar', 'accidente', 'siniestro', 'siniestros', 'danos', 'robo', 'grua', 'taller'],
  ['deducible', 'franquicia', 'descuento'],
  ['excluye', 'exclusiones', 'exclusion', 'limitaciones', 'restricciones', 'no cubre'],
  ['horario', 'horarios', 'hora', 'atencion', 'disponible', 'dias'],
];

export function expandTerms(terms: string[], limit = 24): string[] {
  const out = new Set(terms);
  for (const group of SYNONYM_GROUPS) {
    if (terms.some((t) => group.includes(t))) for (const g of group) if (/^[a-z0-9ñ]+$/.test(g)) out.add(g);
  }
  return [...out].slice(0, limit);
}

// ---------------------------------------------------------------- pasar con una persona

const strip = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

const HUMAN = '(agente|asesor\\w*|humano|humana|persona|alguien|representante|ejecutiv\\w*|operador\\w*|supervisor\\w*)';
const HUMAN_STRICT = '(agente|asesor\\w*|humano|humana|representante|ejecutiv\\w*|operador\\w*)';

const TRANSFER_PATTERNS: RegExp[] = [
  // «transfiéreme con un agente», «pásame con una persona», «quiero hablar con alguien», «comunícame con un asesor»
  new RegExp(`\\b(transfi\\w*|transfer\\w*|pas(a|ame|arme|arlo|ar|en)|comunic\\w*|conect\\w*|pon(me|ga|gan|er)|habl(ar|a|e)|atienda|atender)\\b[^.?!]{0,40}\\b(con|a|por)\\b[^.?!]{0,20}\\b${HUMAN}\\b`),
  // «quiero un agente», «necesito una asesora», «dame un humano»
  new RegExp(`\\b(quiero|necesito|prefiero|deseo|requiero|dame|me das|pasame|ponme)\\s+(un|una|algun|alguna|el|la)\\s+${HUMAN_STRICT}\\b`),
  // «un agente humano», «persona real»
  /\b(agente|asesor\w*|representante|ejecutiv\w*|operador\w*)\s+(humano|humana|real)\b/,
  /\bpersona\s+(real|de verdad)\b/,
  // «no quiero hablar con un robot»
  /\b(no quiero|prefiero no|basta de)\b[^.?!]{0,25}\b(robot|maquina|bot|ia|inteligencia artificial|grabacion)\b/,
];

/** Distancia de edición entre dos palabras (para aguantar errores de dedo y de transcripción: «trasciere», «traferme»). */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

const TRANSFER_WORDS = ['transfiere', 'transfiereme', 'transferir', 'transferirme', 'transferime', 'transferme', 'transfiera', 'transfieras', 'transferencia'];
const HUMAN_WORD = new RegExp(`\\b${HUMAN}\\b`);

/** ¿Alguna palabra se parece a «transferir» aunque esté mal escrita o mal transcrita? */
function saysTransfer(t: string): boolean {
  return (t.match(/[a-zñ]{7,}/g) ?? []).some((w) => TRANSFER_WORDS.some((k) => distance(w, k) <= 2));
}

/** ¿La persona está pidiendo que la pasen con un agente humano? Lo decide el código, no el modelo. */
export function wantsHuman(text: string): boolean {
  const t = strip(text);
  if (TRANSFER_PATTERNS.some((re) => re.test(t))) return true;
  // «me trasciere con un agente»: la palabra está mal escrita, pero se pide una transferencia a una persona
  return saysTransfer(t) && HUMAN_WORD.test(t);
}

/** ¿Lo que dijo la agente ofrece pasar con una persona? (para entender un «sí» posterior) */
export function offersHandover(text: string): boolean {
  const t = strip(text);
  return /\b(comunic|comuniqu|transfer|transfi|pasar|pasarte|conect)\w*/.test(t) && /\b(agentes?|asesor\w*|personas?|humano|representante)\b/.test(t);
}

/** Un «sí» corto: acepta lo que se acaba de ofrecer. */
export function isYes(text: string): boolean {
  const t = strip(text).replace(/[^a-zñ ]/g, ' ').trim();
  const words = t.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 5 && /\b(si|claro|ok|okay|dale|bueno|vale|perfecto|adelante|por favor|de acuerdo|correcto|quiero|acepto|gracias si)\b/.test(t) && !/\bno\b/.test(t);
}

/**
 * El modelo a veces dice que va a pasar la llamada («te estoy comunicando con un agente») sin que nadie lo haga.
 * Si lo promete (no si lo ofrece), el sistema cumple: hace la transferencia.
 */
export function promisesHandover(text: string): boolean {
  const t = strip(text);
  if (/\b(puedo|podria|podemos|si quieres|si deseas|si prefieres|quieres que|deseas que|te gustaria|quisieras)\b/.test(t)) return false;
  return (
    /\b(te estoy (comunicando|transfiriendo|pasando|conectando)|te (comunico|transfiero|paso|conecto)|voy a (comunicar|transferir|pasar|conectar)\w*|(comunicare|transferire|pasare|conectare))\b/.test(t) &&
    /\b(agentes?|asesor\w*|personas?|humano|representante|ejecutiv\w*)\b/.test(t)
  );
}

export const TRANSFER_TEXT = 'Claro, te comunico con un agente. Un momento por favor.';
export const OFFER_HUMAN_TEXT = 'Para eso necesito que te ayude una persona. ¿Quieres que te comunique con un agente?';
export const NO_HUMANS_TEXT =
  'En este momento no hay agentes conectados para tu consulta. Puedo seguir ayudándote yo, o puedes intentarlo de nuevo más tarde.';
