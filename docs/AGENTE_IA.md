# Leia, la asistente con IA

Leia es una asistente virtual que **contesta llamadas con voz**. Corre en tu propio equipo, sin tarjeta gráfica y sin enviar nada a internet.

- **Piensa y escribe** con un modelo de texto (gemma3:4b, servido por Ollama).
- **Habla** con una voz en español (Kokoro).
- **Te escucha** por el micrófono (Whisper).

> Cómo instalarla paso a paso está en el [README](../README.md#encender-a-leia-la-ia). Para comprobar que todo funciona: `bash scripts/verificar.sh --profundo` (atajo: `make verificar-profundo`).

## Contenido

1. [Qué hace y qué no](#qué-hace-y-qué-no)
2. [Cómo se usa](#cómo-se-usa)
3. [Llamantes y micrófono](#llamantes-y-micrófono)
4. [Pasar con un agente](#pasar-con-un-agente)
5. [Reglas que el sistema cumple siempre](#reglas-que-el-sistema-cumple-siempre)
6. [Qué se probó de verdad](#qué-se-probó-de-verdad)
7. [Límites](#límites)
8. [Datos técnicos](#datos-técnicos)

---

## Qué hace y qué no

**Hace**
- Contesta una llamada con voz, usando **solo la información que tú le cargas**.
- Entiende lo que la persona dice (por micrófono o escrito).
- Si no sabe algo, lo dice y ofrece pasar con un agente.
- Si la persona pide hablar con alguien, **la llamada vuelve a sonar a los agentes**.

**No hace**
- No inventa precios ni datos: si no están en lo que cargaste, no los da.
- No atiende llamadas telefónicas reales todavía: funciona con llamadas simuladas y con llamadas hechas desde el navegador.

Está **apagada por defecto**. Mientras no la enciendas, el sistema no usa nada de IA.

## Cómo se usa

Todo se maneja desde el menú **Agente IA** del panel de administrador.

### Configuración
- Verás si cada pieza (texto, voz y micrófono) está funcionando, y puedes **probarlas de verdad** con un botón.
- Puedes cambiar su **nombre**, la **voz**, el **saludo**, el **tono** (por ejemplo «sé amable y breve») y el mensaje que dice cuando no sabe algo.
- El interruptor **«Activada»** decide si Leia atiende llamadas.

### Conocimiento
Aquí le enseñas lo que debe saber: precios, coberturas, preguntas frecuentes…

- Pega el texto o sube un archivo `.txt`, `.md` o `.csv`.
- Cada documento puede ser de **una campaña** o de **todas**, y puedes pausarlo sin borrarlo.
- Leia busca en tus documentos las partes que se parecen a lo que preguntan, y reconoce las formas más comunes de preguntar («cuánto cuesta» encuentra «precio» o «prima»).
- Límites: hasta 200 documentos, de hasta 100 000 letras cada uno. No lee PDF ni Word todavía.

### Probar a Leia
Hazle una pregunta sin necesidad de una llamada. Te muestra su respuesta, de dónde la sacó y cuánto tardó.

### En Monitoreo
- En cada llamada que está sonando o en espera aparece **Enviar a Leia**.
- Se abre una ventana donde ves la conversación, puedes hablar por el micrófono como si fueras la persona, y terminar la llamada.
- El panel cuenta cuántas llamadas atendió la IA y guarda toda la conversación en el detalle de la llamada.

## Llamantes y micrófono

El **llamante** es una persona que marca llamadas desde su navegador y habla con el micrófono.

1. El administrador lo crea en el menú **Llamantes** (usuario y contraseña).
2. Entra por `/llamante/login`, elige campaña y producto, y tiene dos botones:
   - **Llamar a un agente**: la llamada suena a los agentes que pueden atenderla.
   - **Llamar a Leia**: la llamada va directo a Leia, sin sonarle a nadie.
3. **Con un agente**: cuando uno acepta, los dos hablan en vivo con el micrófono (el audio va de un navegador al otro). Cada uno puede silenciarse.
4. **Con Leia**: el llamante pulsa el micrófono, habla y hace una pausa. Su voz se convierte en texto, Leia responde y su respuesta **se escucha en voz alta**. También puede escribir.

Si desactivas o eliminas a un llamante, se cierra su sesión y se cuelga su llamada. Las llamadas que ya hizo quedan en el historial.

> El micrófono solo funciona entrando por `http://localhost` (o con https) y dando permiso al navegador.

## Pasar con un agente

Si durante la llamada con Leia la persona dice algo como *«quiero hablar con un agente»*, *«pásame con una persona»* o *«no quiero hablar con un robot»*:

1. Leia contesta *«Claro, te comunico con un agente»*.
2. **La llamada vuelve a sonar a todos los agentes** que pueden atenderla (los de esa campaña y producto que estén disponibles).
3. El primero que acepta se queda con ella y hablan en vivo.
4. El agente ve la etiqueta **«Pidió hablar con un agente»** y puede leer **lo que la persona habló antes con Leia**.

También hay un botón **«Hablar con un agente»** en la pantalla del llamante, y **«Pasar a un agente»** en la ventana de la llamada del panel.

Detalles que cuidamos:
- **Aguanta errores**: entiende el pedido aunque venga mal escrito o mal transcrito («me trasciere con un agente»).
- **Si Leia ofrece pasar con un agente** («¿Quieres que te comunique con un agente?») y la persona dice **«sí»**, también se pasa.
- **Si todos los agentes están ocupados**, la llamada espera en fila (hasta 30 segundos) y le suena al primero que se libere.
- **Si no hay ningún agente conectado**, Leia no suelta la llamada: lo dice y sigue atendiendo.
- Los tiempos de espera se cuentan **desde que pasa a los agentes**, no desde que empezó con Leia.

## Reglas que el sistema cumple siempre

El modelo de IA es útil pero puede equivocarse, así que **lo importante lo decide el sistema, no el modelo**:

- **Las cifras las calcula el sistema.** Cuántos agentes hay libres o cuánta gente espera lo calcula el sistema y se lo pasa a Leia. Si Leia dice un número que no viene de esos datos, de tus documentos ni de lo que dijo la persona, **esa respuesta se descarta** y se usa un mensaje seguro.
- **El modelo no puede prometer lo que no hace.** Si dice «te estoy comunicando con un agente» sin que la persona lo haya pedido, esa frase se cambia por la pregunta «¿Quieres que te comunique con un agente?».
- **Si el modelo falla o tarda**, Leia usa un mensaje de respaldo y la llamada **no se cae**. Si falla la voz, la conversación sigue por texto.
- **Una cosa a la vez.** Solo se atiende una respuesta de texto a la vez (el equipo no tiene tarjeta gráfica). Si se acumulan, a las que no caben se les da el mensaje de respaldo en vez de hacerlas esperar minutos.
- **Una llamada nunca tiene dos dueños.** Si un agente acepta justo cuando alguien pulsa «Enviar a Leia», gana uno solo.
- **Si la IA está apagada**, no se hace ninguna llamada a ningún servicio de IA.

## Qué se probó de verdad

**Pruebas automáticas** (con piezas simuladas, sin modelos reales): 384 pruebas en 21 archivos, también en un entorno limpio de Docker. Detalle en [PRUEBAS.md](PRUEBAS.md).

**Pruebas reales con los modelos funcionando** (28 al 30 de noviembre de 2026, en un equipo de 19 GB de memoria sin tarjeta gráfica):

- **Texto**: el modelo respondió en español; una respuesta de Leia tarda **entre 15 y 30 segundos**.
- **Voz**: Kokoro generó un audio válido en poco más de 1 segundo para una frase corta.
- **Micrófono**: Whisper transcribió sin errores una frase de unos 4 segundos en **3 a 5 segundos**.
- **Una llamada completa desde el navegador con Leia**: «Llamar a Leia» → hablar por el micrófono → se entendió la frase → Leia respondió → se escuchó. Desde que se pulsa el micrófono hasta tener la respuesta pasan unos 25 segundos.
- **Pasar a un agente**: el llamante pidió hablar con un agente; en unos 7 segundos la llamada sonó en la consola de los agentes con la etiqueta y la conversación previa; uno aceptó y se conectó el audio en vivo. Se repitió después desde el navegador del usuario.
- **Llamante con un agente**: los dos navegadores conectaron el audio y cada indicador de volumen reaccionó a lo que decía el otro.

Las pruebas reales encontraron y corrigieron varios fallos: la lista de voces de Kokoro venía en otro formato; el llamante no oía el «te comunico con un agente» porque la llamada ya había salido de Leia; y, lo más importante, el modelo prometía pasar la llamada **sin que pasara nada**, y un pedido mal escrito («me trasciere con un agente») no se reconocía. Todo está corregido y con pruebas.

**No se probó**: micrófonos y altavoces físicos reales (se usó un micrófono simulado de Chrome), otros navegadores distintos de Chrome, ni llamadas telefónicas reales.

## Límites

- **Solo llamadas simuladas o del navegador.** Con un proveedor telefónico real activo, no se pueden enviar llamadas a Leia ni marcar desde el navegador.
- **El audio entre llamante y agente no usa servidores intermedios**: funciona en el mismo equipo o en la misma red local; entre redes distintas puede no conectar. No se graba.
- **Es lenta sin tarjeta gráfica**: segundos por respuesta. Con frases largas o mucho ruido, Whisper puede equivocarse.
- **Un modelo pequeño puede fallar**: redactar raro o, a veces, afirmar algo que no está en tus documentos. Por eso las cifras y el paso a un agente los controla el sistema.
- **Los números escritos con letras** («cien dólares») no se verifican; solo los escritos con cifras.
- **La búsqueda en tus documentos es por palabras**, no por significado: reconoce las formas más comunes de preguntar, pero no todas.
- **El micrófono necesita `http://localhost` o https** y el permiso del navegador.
- **Si un producto se llama «prueba» en tu catálogo**, Leia dirá «la prueba».

## Datos técnicos

Para quien quiera cambiar o ampliar cosas.

### Piezas y variables

| Pieza | Servicio (Docker) | Variables |
|---|---|---|
| Texto | `ollama/ollama:0.40.16` con `gemma3:4b` | `OLLAMA_URL`, `OLLAMA_MODEL`, `OLLAMA_TIMEOUT_SECONDS` |
| Voz | `ghcr.io/remsky/kokoro-fastapi-cpu:v0.10.0` | `KOKORO_URL`, `KOKORO_VOICE`, `KOKORO_TIMEOUT_SECONDS` |
| Micrófono | `ghcr.io/speaches-ai/speaches:0.8.3-cpu` con `faster-whisper-small` | `WHISPER_URL`, `WHISPER_MODEL`, `WHISPER_LANGUAGE`, `WHISPER_TIMEOUT_SECONDS` |
| Interruptor | — | `AI_ENABLED` (`true` para encender) |

Los tres servicios están en el perfil `ai` de Docker Compose y **no publican puertos**: solo los ve el servidor. Junto a ellos hay dos tareas de una sola ejecución, `ollama-init` y `whisper-init`, que **descargan solas los modelos la primera vez** (si ya están, terminan en segundos). Con `COMPOSE_PROFILES=ai` en `.env`, un simple `docker compose up -d` levanta todo. Las direcciones solo se cambian por variables de entorno, no desde el panel.

Hay **dos interruptores**: `AI_ENABLED` en `.env` (servidor) y «Activada» en el panel. Con el primero apagado, el panel deja guardar ajustes y documentos, pero Leia no responde (`409 AI_DISABLED`); con el segundo apagado tampoco (`409 AI_OFF`).

### Cambiar de proveedor de IA

El sistema solo conoce tres interfaces: `AiProvider` (texto), `SpeechSynthesizer` (voz) y `SpeechRecognizer` (micrófono). Hoy las implementan Ollama, Kokoro y Whisper. Para usar otro, se escribe una clase nueva y se cambia una línea de [`ai.module.ts`](../backend/src/ai/ai.module.ts).

### Cómo se parten y se buscan los documentos

El texto se parte en fragmentos de unas 700 letras. La búsqueda es de **texto completo de PostgreSQL en español, sin importar acentos**, con una lista corta de palabras equivalentes. No usa un modelo de *embeddings*: así solo hay un modelo grande cargado a la vez. Si ninguna palabra coincide y la base es pequeña (hasta 6 fragmentos), se le entrega al modelo todo el contenido para que decida si puede responder.

### Rutas de la API

Todas bajo `/api`. Administrador, salvo que se diga otra cosa.

| Ruta | Qué hace |
|---|---|
| `GET ai/status`, `ai/health`, `ai/options` | Estado, comprobación de los tres servicios y listas de modelos y voces. |
| `GET/PATCH ai/settings` | Ajustes de Leia. |
| `POST ai/test/llm`, `ai/test/tts`, `ai/test/stt` | Pruebas reales de texto, voz y micrófono (la última genera una voz y la vuelve a entender). |
| `POST ai/ask` | Pregunta suelta. |
| `POST ai/speech` | Convierte un texto en audio (mp3). También el llamante, solo si está con Leia. |
| `GET/POST/PATCH/DELETE ai/documents` | Base de conocimiento. |
| `POST ai/calls/:id/start` | Enviar una llamada a Leia. |
| `GET ai/calls/:id/messages` | Leer la conversación (administrador, el llamante de esa llamada y el agente a quien le suena o la ganó). |
| `POST ai/calls/:id/messages` | Lo que dice la persona por texto. |
| `POST ai/calls/:id/voice` | Lo que dice la persona por micrófono (el cuerpo es el audio). |
| `POST ai/calls/:id/transfer` | Pasar la llamada a los agentes. |
| `GET caller/me`, `caller/ai`; `POST caller/calls`, `caller/calls/:id/hangup` | Lo que hace el llamante. |
| `GET/POST/PATCH/DELETE callers` | Administración de llamantes. |

El audio en vivo entre llamante y agente usa el evento `rtc:signal` de Socket.IO: el servidor solo reenvía los mensajes para conectar los dos navegadores, y únicamente entre las dos partes de una llamada ya asignada.
