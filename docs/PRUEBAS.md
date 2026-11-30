# Pruebas automáticas

Hay pruebas automáticas que comprueban que todo funciona, incluidos los casos difíciles (dos agentes aceptando a la vez, agentes que se desconectan, avisos repetidos, etc.). Se ejecutan con un solo comando y usan una base de datos desechable: **no tocan tus datos**.

> Estas pruebas usan una IA simulada. Para comprobar la IA real (texto, voz y micrófono) usa `bash scripts/verificar.sh --profundo` (atajo: `make verificar-profundo`).

```bash
docker compose -f docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
# atajo con make:  make test
```

El comando termina con código 0 si todo pasa. Son 384 pruebas en 21 archivos de [backend/test](../backend/test):

| Archivo | Qué demuestra |
|---|---|
| `auth.spec.ts` | Login de administrador y de agentes (credenciales buenas y malas, freno tras 5 errores seguidos, cada login solo sirve a su rol), contraseñas guardadas con hash, usuario único, 401 sin sesión, 403 cuando un agente toca rutas del administrador o a otro agente, y WebSocket que rechaza tokens falsos. |
| `concurrency.spec.ts` | 2, 3 y 10 agentes aceptan a la vez durante 25 rondas: siempre uno solo gana. El prospecto cuelga justo cuando varios aceptan (30 rondas): o gana el cuelgue y nadie queda asignado, o gana un agente y la llamada se completa con un solo ganador. Un agente no gana dos llamadas simultáneas. Aceptar justo cuando vence el tiempo deja un estado coherente. El índice único de Postgres impide dos ganadores. Lo mismo por WebSocket. |
| `providers.spec.ts` | **Proveedores telefónicos**: webhook con formato y firma de Twilio (firma válida, falsa, alterada, sin secreto), enrutamiento por número, reenvíos, fin de llamada, un proveedor nuevo incorporado sin tocar el motor y otro proveedor de salida conectado en su lugar. |
| `agents-admin.spec.ts` | **Gestión de agentes**: editar (usuario, contraseña, teléfono, catálogo), activar y desactivar (login, sesión, consola y llamadas que sonaban), eliminar (con y sin historial), acciones en bloque y permisos. |
| `catalog-admin.spec.ts` | **Gestión de campañas y productos**: crear, editar, activar/desactivar y eliminar (con y sin historial), qué cambia al desactivar (llamadas nuevas, números, selectores), limpieza en los agentes y catálogo inicial que no se vuelve a sembrar. |
| `providers-admin.spec.ts` | **Gestión de proveedores desde el administrador**: crear, editar, activar, probar y eliminar; credenciales cifradas y nunca devueltas; reglas de activación (incompleto, llamadas en curso, concurrencia); historial sin valores; permisos. |
| `provider-switch.spec.ts` | **Twilio y Telnyx de punta a punta contra una API falsa**, creados desde la API: webhooks firmados, órdenes con el formato documentado (`bridge`, `transfer`, `answer`, `hangup`), fallas del proveedor, **cambio de proveedor en caliente sin reiniciar** y estado de la integración. |
| `queue.spec.ts` | **Cola de espera**: el agente que se libera (al terminar, al conectarse o al ponerse disponible) recibe la llamada que sigue sin tomar, orden y una llamada por agente, dos agentes que se liberan a la vez, prospecto que cuelga en cola y red de seguridad del barrido. |
| `multi-instance.spec.ts` | **Dos copias del servidor** sobre la misma base de datos y el mismo Redis: el aviso de una llamada que entra por una llega al agente conectado a la otra, el panel ve los cambios de las dos, 25 rondas de aceptaciones simultáneas repartidas entre las dos instancias (gana uno solo), el mismo evento del proveedor repetido por las dos crea una sola llamada y el barrido de llamadas vencidas desde las dos procesa cada una solo una vez. |
| `ack.spec.ts` | **Confirmación de recepción**: el agente confirma que le llegó el timbre (queda la marca, el evento y el tiempo desde que empezó a sonar), solo cuenta la primera confirmación, un agente al que no le sonó no puede confirmar y el panel recibe el promedio, el p95 y el porcentaje confirmado. |
| `lifecycle.spec.ts` | Elegibilidad, **sin agentes disponibles** (cola y vencimiento), ganador ocupado y liberado, tiempo de timbrado vencido, rechazos, prospecto que cuelga, eventos con marca de tiempo. |
| `disconnect.spec.ts` | Agente **caído en silencio** (deja de responder sin cerrar la conexión), agente que se desconecta **antes** y **después** de aceptar, y **recarga de página** durante el periodo de gracia (conserva la llamada que suena y la que está en curso). |
| `callers.spec.ts` | **Llamantes y micrófono**: alta, edición, desactivación y baja de llamantes; login propio y permisos (un llamante no toca nada del administrador ni de otros); marcar una llamada (a un agente o directo a Leia); conversar con Leia por texto y por micrófono (audio → texto → respuesta) y sus errores; **pasar de Leia a los agentes** cuando la persona lo pide (vuelve a sonar, cola si están ocupados, no se suelta la llamada si no hay agentes); y la señalización del audio en vivo entre llamante y agente, que solo se reenvía entre las dos partes de una llamada asignada. |
| `ai.spec.ts`, `ai-adapters.spec.ts`, `ai-units.spec.ts` | **Agente IA (Leia)** sin modelos reales: apagada por defecto y sin llamadas salientes, ajustes, base de conocimiento, llamadas con Leia (incluida la carrera «aceptar contra enviar a Leia»), respaldo por error, tiempo o saturación, protección contra cifras inventadas y forma exacta de las peticiones a Ollama y Kokoro (servidores HTTP falsos). Con los servicios reales se probó a mano: ver [docs/AGENTE_IA.md](AGENTE_IA.md#qué-se-verificó-y-cómo). |
| `simulator.spec.ts` | **Simulador del panel**: la carrera desde el servidor (2, 3 y 10 agentes: gana uno solo), ráfagas de llamadas, latencia simulada por agente (el timbre llega más tarde, no se entrega si otro ya ganó, la confirmación lo refleja), validaciones, permisos y apagado. |
| `callbacks.spec.ts` | **Devolución de llamada**: una tarea por cada llamada perdida (sin agentes, cola desactivada, sin respuesta, todos rechazan, el prospecto cuelga) y ninguna si se atendió; tomarla (2 y 5 agentes a la vez, 15 rondas: gana uno solo y el resto recibe `ALREADY_TAKEN`), elegibilidad, soltarla y resolverla con un resultado, «no contactar» que cancela las demás del número, cierre automático cuando el prospecto vuelve a llamar (y no cuando es otra campaña, otro número o un evento duplicado), vencimiento, quién ve qué, avisos en vivo y estadísticas. |
| `metrics.spec.ts` | **Métricas adicionales**: p99 de asignación, webhooks duplicados, llamadas facturables (al menos 20 s con el agente) y duración promedio, y el endpoint `/api/metrics` en formato Prometheus (sesión de administrador o llave `METRICS_TOKEN`; 401 sin credenciales). |
| `security.spec.ts` | **Seguridad**: negarse a arrancar en producción con valores de ejemplo, CORS por lista de orígenes y límite de peticiones por minuto (la salud y los webhooks quedan fuera). |
| `webhooks.spec.ts` | Evento duplicado (también 20 simultáneos y con Redis vacío). |

## ¿Las pruebas detectan de verdad el defecto? Prueba de mutación

Que las pruebas pasen no demuestra nada si también pasarían con el código roto. `make mutacion`
([`scripts/prueba-de-mutacion.sh`](../scripts/prueba-de-mutacion.sh)) estropea a propósito el código que garantiza la
asignación única, corre `concurrency.spec.ts` y comprueba que **falla**; al terminar restaura el código con git. La
asignación única tiene **tres capas independientes** ([ADR 0001](adr/0001-asignacion-unica-en-postgres.md)): el `UPDATE` de la
llamada condicionado a `RINGING`, el `UPDATE` del intento del agente condicionado a `RINGING` y el índice único
`one_winner_per_call`.

| Mutación | Resultado | Lectura |
|---|---|---|
| Quitar la capa 1 (llamada sin `status = 'RINGING'`) | pasa (8/8) | Esperado: las capas 2 y 3 lo cubren. Es redundancia, no un hueco. |
| Quitar la capa 2 (intento sin `status = 'RINGING'`) | pasa (8/8) | Esperado: las capas 1 y 3 lo cubren. |
| Quitar las capas 1 y 2 | **falla (5 de 8)** | Solo queda el índice único: rechaza al segundo ganador, pero con un error y no con `ALREADY_TAKEN`; las pruebas lo detectan. |
| Quitar las tres capas | **falla (6 de 8)** | Dos agentes ganan la misma llamada; lo ven la prueba del índice y las de carrera. |
| Quitar `status = 'AVAILABLE'` al marcar ocupado al agente | **falla (1 de 8)** | Un mismo agente podría ganar dos llamadas; lo detecta la prueba «un agente no gana dos a la vez». |

Que quitar una sola capa no rompa nada es justamente lo que se busca: ningún cambio aislado puede dejar pasar dos ganadores.
Medido el 30 de noviembre de 2026 (hora UTC) en el entorno de pruebas de Docker.

## Estabilidad

Para comprobar que el resultado es estable hay un comando que repite la suite completa, cada vez con una base de datos y un
Redis nuevos (`make test-repetir`, o `make test-repetir N=25`; [`scripts/repetir-pruebas.sh`](../scripts/repetir-pruebas.sh)). Cada
ejecución usa su propio proyecto de Docker, así que otra corrida de pruebas en paralelo no puede contaminarla, y si una corrida
falla guarda su salida completa en un archivo para poder diagnosticarla.

**Resultado (30 de noviembre de 2026, hora UTC): 10 de 10 corridas pasaron, 384 de 384 pruebas cada una**, entre 103 y 134 s
por corrida (la más lenta coincidió con otra tarea del equipo).

| Corrida | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Pruebas pasadas | 384 | 384 | 384 | 384 | 384 | 384 | 384 | 384 | 384 | 384 |
| Segundos | 103 | 105 | 109 | 111 | 112 | 134 | 121 | 112 | 111 | 105 |

**Lo que falló por el camino** (se deja constancia porque así se llegó a este resultado):

- Un primer intento de 10 corridas quedó **invalidado**: otra ejecución de pruebas en paralelo reconstruyó la imagen y compartía
  contenedores con la mía, y salieron 7 y 60 fallas que no eran del código (la suite completa pasó 384 de 384 en una ejecución
  aislada con el mismo código). Por eso cada ejecución ahora tiene su propio proyecto de Docker.
- En el segundo intento, una corrida de 5 falló con `deadlock detected`. Era **un defecto de una prueba mía**, no del producto: un
  `TRUNCATE` puesto en medio de la prueba de devoluciones chocaba con escrituras en segundo plano de la ronda anterior. Se
  corrigió haciendo que cada ronda use un prospecto distinto, y el intento que vale es el de arriba, con la prueba ya corregida.

Las pruebas no usan esperas fijas para el tiempo de timbrado: adelantan el vencimiento en la base de datos y llaman
al barrido, por eso dan el mismo resultado en cada corrida.
