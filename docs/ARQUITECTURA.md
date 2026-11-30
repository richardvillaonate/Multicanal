# Arquitectura y decisiones técnicas

> **Documento técnico.** Explica cómo está hecho el sistema y por qué. Si solo quieres usarlo, empieza por el [README](../README.md).

Este documento explica cómo está construido el simulador, por qué lo construí así, qué demuestran las pruebas y
qué dejé fuera a propósito. Para ejecutarlo, mira el [README](../README.md).

## Contenido

1. [Visión general](#visión-general)
2. [Stack y justificación](#stack-y-justificación)
3. [Ciclo de vida de la llamada](#ciclo-de-vida-de-la-llamada)
4. [Concurrencia: cómo se garantiza un solo ganador](#concurrencia-cómo-se-garantiza-un-solo-ganador)
5. [Los seis escenarios obligatorios](#los-seis-escenarios-obligatorios)
6. [Latencia y marcas de tiempo](#latencia-escenario-4)
7. [Alta concurrencia](#alta-concurrencia-escenario-2)
8. [Métricas del panel](#métricas-del-panel)
9. [Integración con un proveedor telefónico](#integración-con-un-proveedor-telefónico)
10. [Gestión de agentes, campañas y productos](#gestión-de-agentes-campañas-y-productos)
11. [Persistencia de los datos](#persistencia-de-los-datos)
12. [Autenticación y permisos](#autenticación-y-permisos)
13. [Errores y desconexiones](#errores-y-desconexiones)
14. [Agente IA local (Leia)](#agente-ia-local-leia) y [Llamantes y audio](#llamantes-y-audio-en-vivo)
15. [Supuestos](#supuestos)
16. [Limitaciones conocidas](#limitaciones-conocidas)
17. [Mejoras para llevarlo a producción](#mejoras-para-llevarlo-a-producción)

---

## Visión general

```mermaid
flowchart TB
    subgraph Prov["Proveedor telefónico (simulado)"]
        P["Prospecto llama<br/>POST /api/calls/inbound<br/>(hace de webhook)"]
    end

    subgraph Front["Angular (nginx)"]
        M["Monitoreo y administración"]
        C["Consola del agente<br/>(con micrófono)"]
        L["Pantalla del llamante<br/>(con micrófono)"]
    end

    subgraph Back["Backend NestJS"]
        API["API REST<br/>agentes · llamantes · llamadas · stats"]
        ENG["Motor de distribución<br/>dispatch · accept · reject · hangup · transferir"]
        SW["Barrido de llamadas vencidas<br/>(cada 1 s)"]
        GW["Gateway WebSocket<br/>Socket.IO + señalización de audio"]
        TEL["Puerto TelephonyProvider<br/>adaptador simulado"]
        LEIA["Leia (agente IA)<br/>conocimiento · cifras del sistema · respaldo"]
    end

    subgraph IA["IA local en Docker (sin GPU, apagada por defecto)"]
        OL["Ollama · gemma3:4b<br/>texto"]
        KO["Kokoro<br/>voz"]
        WH["Whisper<br/>micrófono a texto"]
    end

    PG[("PostgreSQL<br/>fuente de la verdad")]
    RD[("Redis<br/>dedupe + bus de Socket.IO")]

    P --> API
    M -- REST --> API
    L -- "marca · habla con Leia" --> API
    C -- "aceptar / rechazar" --> GW
    GW -- "call:ringing · call:taken<br/>call:updated · stats:updated" --> M & C & L
    L <-. "audio en vivo<br/>(WebRTC, directo)" .-> C
    API --> ENG
    API --> LEIA
    GW --> ENG
    SW --> ENG
    LEIA -- "pasar a un agente" --> ENG
    LEIA --> OL & KO & WH
    ENG -- "SQL atómico" --> PG
    LEIA -- "conversación y conocimiento" --> PG
    ENG --> TEL
    API -- "SET NX · freno de logins" --> RD
    GW <-- "pub/sub" --> RD
```

*Imagen del diagrama (para verlo fuera de GitHub o en un PDF): [PNG](img/arquitectura.png) · [SVG](img/arquitectura.svg).*

Cómo se comunican las piezas:

- **Entrada de llamadas**: el simulador (el botón del panel o el script de carga) hace `POST /api/calls/inbound`.
  Es exactamente lo que haría el webhook de un proveedor.
- **Comandos de los agentes**: aceptar, rechazar y terminar viajan por WebSocket con confirmación (ack), y también
  existen como REST (`POST /api/calls/:id/accept|reject|hangup`). Los dos caminos llaman al mismo método del
  motor, así que la regla de negocio está en un solo lugar.
- **Notificaciones**: el backend empuja `call:ringing`, `call:taken`, `call:cancelled`, `call:assigned` a cada agente
  (una *room* por agente) y `call:updated`, `agent:updated`, `stats:updated` al panel.
- **Llamantes**: una persona entra a su pantalla, marca una llamada (`POST /api/caller/calls`) y recibe los cambios de **su**
  llamada por una sala propia. La llamada entra por el mismo camino que el webhook del proveedor.
- **Audio en vivo**: entre el llamante y el agente va directo de navegador a navegador (WebRTC). El servidor solo reenvía los
  mensajes para conectarlos (`rtc:signal`), y únicamente entre las dos partes de una llamada ya asignada.
- **Leia**: el texto sale de Ollama, la voz de Kokoro y el micrófono se convierte en texto con Whisper, cada uno detrás de una
  interfaz que se puede cambiar. Si la persona pide un agente, Leia le devuelve la llamada al motor de distribución.
- **Estado**: todo lo que importa se guarda en PostgreSQL. Los eventos de WebSocket son avisos; si un cliente se
  desconecta y vuelve, se resincroniza leyendo la base por REST.

Cada proveedor entra por su adaptador de webhooks y sale por el puerto `TelephonyProvider`; detalle en
[INTEGRACION_PROVEEDORES.md](INTEGRACION_PROVEEDORES.md) y [CAMBIO_DE_PROVEEDOR.md](CAMBIO_DE_PROVEEDOR.md).

Un recorrido completo de una llamada (imagen: [PNG](img/recorrido-de-una-llamada.png)):

```mermaid
sequenceDiagram
    participant Pr as Proveedor (simulado)
    participant B as Backend
    participant DB as PostgreSQL
    participant A1 as Agente 1
    participant A2 as Agente 2

    Pr->>B: POST /calls/inbound (providerCallId)
    B->>DB: INSERT calls (RECEIVED) ON CONFLICT DO NOTHING
    B->>DB: agentes AVAILABLE de la campaña y producto
    B->>DB: UPDATE calls → RINGING + intentos (una transacción)
    B-->>A1: call:ringing
    B-->>A2: call:ringing
    par aceptan casi a la vez
        A1->>B: call:accept
        A2->>B: call:accept
    end
    B->>DB: A1: agente→BUSY, UPDATE calls WHERE status='RINGING' (gana)
    B->>DB: A2: UPDATE calls WHERE status='RINGING' (0 filas → pierde)
    B-->>A1: ack ok · call:assigned
    B-->>A2: ack ALREADY_TAKEN · call:taken
    Note over B,DB: cada paso queda en call_events con su hora
```

---

## Stack y justificación

| Decisión | Por qué |
|---|---|
| **NestJS** | Es el stack que domino y encaja bien con el problema: módulos claros, inyección de dependencias (permite cambiar el proveedor telefónico sin tocar el motor) y gateways de WebSocket integrados. |
| **PostgreSQL con SQL directo (`pg`)** | La garantía de asignación única es una sentencia SQL condicionada. Escribirla a mano deja a la vista exactamente qué se bloquea y en qué orden, y es más fácil de defender que un ORM que lo oculta. |
| **PostgreSQL como fuente de la verdad** | Da transacciones, restricciones únicas y bloqueos de fila. Con eso la consistencia no depende de que dos sistemas (base de datos y Redis) estén de acuerdo. |
| **Redis** | Dos usos concretos: (1) adaptador de Socket.IO para que varias instancias del backend compartan emisiones y *rooms*; (2) atajo para frenar webhooks repetidos antes de llegar a la base. No guarda estado que decida una asignación. |
| **WebSockets (Socket.IO)** | La notificación al agente tiene que ser inmediata y bidireccional (aceptar con confirmación). Socket.IO aporta reconexión, *rooms* y confirmaciones listas. |
| **Angular** | Es el front que conozco. Uso componentes independientes y *signals*: cada evento del socket actualiza una señal y la pantalla se refresca sola. |
| **Docker Compose** | Un comando levanta todo; las pruebas usan su propio entorno desechable. |

**Lo que decidí no usar**

- **Un lock distribuido en Redis para el ganador.** Funcionaría, pero obliga a mantener coherentes Redis y Postgres:
  si el proceso muere entre ganar el lock y escribir en la base, queda una llamada trabada o dos ganadores.
  Con un `UPDATE` condicionado en Postgres el ganador y su registro son una sola operación atómica.
- **Una cola de mensajes (Kafka, RabbitMQ, SQS).** A este tamaño añadiría piezas sin resolver ningún problema real.
  Queda como mejora si el tráfico lo pide (ver *Mejoras*).
- **Microservicios.** Un monolito modular con una frontera clara hacia el proveedor es suficiente y más fácil de operar.
- **ORM.** Ver arriba.

---

## Ciclo de vida de la llamada

El enunciado dejaba esto abierto. Esto es lo que definí (imagen: [PNG](img/ciclo-de-vida.png)):

```mermaid
stateDiagram-v2
    [*] --> RECEIVED: entra el webhook
    RECEIVED --> QUEUED: no hay agentes elegibles disponibles
    RECEIVED --> RINGING: suena en todos los elegibles
    QUEUED --> RINGING: un agente elegible queda disponible
    QUEUED --> NO_AGENTS: nadie se libera en 30 s
    QUEUED --> ABANDONED: el prospecto cuelga mientras espera
    RECEIVED --> WITH_AI: «llamar a Leia» (llamante)
    QUEUED --> WITH_AI: el administrador la envía a Leia
    RINGING --> WITH_AI: el administrador la envía a Leia
    WITH_AI --> RECEIVED: la persona pide un agente (vuelve a distribuirse)
    WITH_AI --> COMPLETED: termina la conversación
    RINGING --> ASSIGNED: un agente acepta primero
    RINGING --> NO_ANSWER: vence el tiempo (20 s) o todos rechazan / se desconectan
    RINGING --> ABANDONED: el prospecto cuelga mientras suena
    ASSIGNED --> COMPLETED: termina la llamada (agente, prospecto o proveedor)
    NO_AGENTS --> [*]
    NO_ANSWER --> [*]
    ABANDONED --> [*]
    COMPLETED --> [*]
```

### Las cuatro preguntas del enunciado

| Pregunta | Decisión |
|---|---|
| **¿Cuánto suena antes de darse por no contestada?** | **20 segundos** (`RING_TIMEOUT_MS`). Es un valor razonable: suficiente para que alguien llegue al teléfono y corto para que el prospecto no se rinda. Se guarda como `ring_deadline` en cada llamada y un barrido cada segundo cierra las vencidas. |
| **¿Qué pasa con el agente que gana y cuándo vuelve a estar disponible?** | Al ganar pasa a **ocupado** en la misma transacción que la asigna. Vuelve a **disponible en cuanto la llamada termina**, sin tiempo de descanso (*wrap-up*). Si en ese momento ya no tiene la consola abierta, queda **desconectado** en vez de disponible. Mientras tiene una llamada asignada no se le puede cambiar el estado a mano (responde 409). |
| **¿Cómo termina una llamada?** | `ASSIGNED → COMPLETED` cuando cuelga el agente (consola o `hangup`) o el prospecto (en producción lo avisaría el proveedor con un webhook de fin de llamada; aquí es el botón «Terminar»). Terminar dos veces no hace nada: responde 409. |
| **¿Qué pasa si el prospecto cuelga mientras suena?** | La llamada pasa a **ABANDONED**, todos los intentos que seguían sonando se cancelan, los agentes reciben `call:cancelled` y nadie puede aceptarla después (responde `CALL_ENDED`). Lo mismo si cuelga mientras espera en cola. |
| **¿Y si al entrar no hay ningún agente disponible?** | Espera en **cola** hasta 30 s (`QUEUE_TIMEOUT_MS`) y se ofrece al primer agente elegible que se libere. Ver [escenario 6](#escenario-6-ningún-agente-disponible). |

### Estados de cada intento (un agente notificado)

`RINGING` (suena) → `ACCEPTED` (ganó) · `REJECTED` (rechazó) · `CANCELLED` (otro ganó o el prospecto colgó) · `MISSED` (venció el tiempo o el agente se desconectó).

### Estados del agente

| Estado | Cuándo |
|---|---|
| `AVAILABLE` | Puede recibir llamadas. Se llega abriendo la consola (si estaba desconectado), cambiándolo a mano, o al terminar una llamada con la consola abierta. |
| `BUSY` | Tiene una llamada asignada, o se puso «ocupado» a mano. No recibe llamadas nuevas. |
| `DISCONNECTED` | Cerró la consola (se cayó la última conexión) o se puso desconectado a mano. |

### Elegibilidad

Una llamada suena en los agentes que, **en ese instante**, están `AVAILABLE`, tienen la **campaña** de la llamada
y pueden atender su **producto**. Es una sola consulta sobre `agents` (`campaña = ANY(campaigns) AND producto = ANY(products)`).

---

## Concurrencia: cómo se garantiza un solo ganador

**El problema**: tres agentes pulsan «Aceptar» sobre la misma llamada en el mismo milisegundo. Solo uno debe ganar,
sin asignaciones duplicadas, y los otros deben enterarse. Y la garantía no puede depender del frontend.

**La solución**: la decide Postgres con una actualización condicionada. En
[`distribution.service.ts`](../backend/src/calls/distribution.service.ts), `accept()` ejecuta una sola transacción:

```sql
-- 1) el agente pasa a ocupado solo si sigue disponible
UPDATE agents SET status = 'BUSY' WHERE id = $agente AND status = 'AVAILABLE';

-- 2) la llamada se asigna solo si sigue sonando  ← aquí se decide el ganador
UPDATE calls SET status = 'ASSIGNED', winner_agent_id = $agente, assigned_at = clock_timestamp()
 WHERE id = $llamada AND status = 'RINGING';

-- 3) su intento queda aceptado
UPDATE call_attempts SET status = 'ACCEPTED' WHERE call_id = $llamada AND agent_id = $agente AND status = 'RINGING';

-- 4) los demás intentos se cancelan
UPDATE call_attempts SET status = 'CANCELLED' WHERE call_id = $llamada AND status = 'RINGING';
```

**Por qué funciona**: el paso 2 toma el bloqueo de la fila de la llamada. Las demás transacciones esperan en esa
misma fila; cuando la ganadora confirma, Postgres vuelve a evaluar su `WHERE` y ya no cumple (`status` ahora es
`ASSIGNED`), así que actualizan **0 filas**. Eso es un *compare-and-set*: no hay ventana entre «mirar» y «escribir».
Si el paso 2 afecta 0 filas, se lanza una excepción interna que deshace toda la transacción (incluido el paso 1, por
eso el agente perdedor no queda marcado como ocupado) y se responde `ALREADY_TAKEN`.

**Capas de protección**

1. **`UPDATE` condicionado** (lo de arriba): una sola transacción gana.
2. **Índice único parcial** `one_winner_per_call ON call_attempts (call_id) WHERE status = 'ACCEPTED'`: aunque algún
   día un cambio en el código se saltara el paso 2, la base de datos **rechazaría** un segundo ganador. Hay una prueba
   que lo demuestra insertándolo a mano.
3. **El agente también se reclama con compare-and-set** (paso 1): un mismo agente no puede ganar dos llamadas a la vez.
   Si aceptara dos al mismo tiempo, una falla con `AGENT_NOT_AVAILABLE` y la otra llamada sigue sonando para los demás.

**Interbloqueos (deadlocks)**: todas las transacciones toman los bloqueos en el mismo orden relativo. `accept` va
agente → llamada → intento. El barrido, el rechazo, la desconexión y el colgado van llamada → intento (y el colgado,
al final, el agente ganador). Además el contador de llamadas recibidas/aceptadas **no** es una columna que se
incremente (todas las llamadas peleando por las mismas filas de agentes); se calcula contando intentos.

**Reintentos**: si el agente ganador repite su `accept` (por ejemplo, perdió la respuesta), recibe el mismo resultado
exitoso en vez de un error.

**Qué demuestran las pruebas** ([`concurrency.spec.ts`](../backend/test/concurrency.spec.ts)):

- 2, 3 y 10 agentes aceptan a la vez, **25 rondas** cada caso (75 llamadas disputadas): siempre exactamente una
  respuesta 200 y las demás `ALREADY_TAKEN`; en la base, un solo intento `ACCEPTED`, el resto `CANCELLED`, el ganador
  `BUSY` y los demás `AVAILABLE`.
- Un mismo agente no gana dos llamadas simultáneas.
- Aceptar justo cuando vence el tiempo (25 rondas): el resultado final siempre es coherente, o asignada con un solo
  ganador o sin respuesta sin ganador, nunca mezcla de ambos.
- El índice único impide dos ganadores.
- Lo mismo **por WebSocket**: tres consolas aceptan a la vez, una recibe `ok`, las otras `ALREADY_TAKEN` y su evento
  `call:taken`, y el monitor ve la llamada asignada.

---

## Los seis escenarios obligatorios

| # | Escenario | Qué hace el sistema | Dónde se prueba |
|---|---|---|---|
| 1 | **Dos agentes aceptan simultáneamente** | Gana uno solo; los demás reciben `ALREADY_TAKEN`. Ver la sección anterior. | `concurrency.spec.ts` |
| 2 | **Alta concurrencia (500 llamadas)** | Ver [la sección siguiente](#alta-concurrencia-escenario-2). | `scripts/load.mjs` |
| 3 | **Desconexión de un agente** | Ver abajo. | `disconnect.spec.ts` |
| 4 | **Latencia** | Ver [la sección de latencia](#latencia-escenario-4). | `lifecycle.spec.ts` (eventos y marcas) |
| 5 | **Webhooks duplicados** | Ver abajo. | `webhooks.spec.ts` |
| 6 | **Ningún agente disponible** | Ver abajo. | `lifecycle.spec.ts` |

### Escenario 3: desconexión de un agente

La consola del agente mantiene un WebSocket. Cuando se cae la **última** conexión de ese agente
(si tiene dos pestañas abiertas, cerrar una no lo desconecta) **no se actúa de inmediato**: hay un **periodo de gracia de
5 segundos** (`DISCONNECT_GRACE_MS`). Recargar la página o un corte breve de red es lo más común, y no debe tumbar la
llamada que está sonando. Durante la gracia el agente sigue contando como conectado y sus llamadas siguen sonando;
si vuelve a tiempo, su consola vuelve a leer del servidor lo que sigue sonando y su llamada en curso, y no se perdió nada.
Si pasa la gracia sin que vuelva:

- **Pierde la conexión antes de aceptar**: su estado pasa a `DISCONNECTED` y sus intentos que seguían sonando pasan a
  `MISSED` (evento `AGENT_DISCONNECTED`). La llamada **sigue sonando para los demás agentes**; si era el único que
  sonaba, la llamada termina de inmediato como `NO_ANSWER` en lugar de esperar los 20 s. Si intenta aceptar
  estando desconectado, la respuesta es `AGENT_NOT_AVAILABLE`.
- **Pierde la conexión justo después de aceptar**: la llamada **sigue siendo suya**. La asignación ya está confirmada
  en la base de datos y la llamada telefónica real viaja por el proveedor, no por el WebSocket. El agente se mantiene
  `BUSY` (no se le quita la llamada por un parpadeo de red). Cuando la llamada termine, como no está conectado, queda
  `DISCONNECTED` en lugar de `AVAILABLE`, para no ofrecerle llamadas que no puede recibir. Si vuelve a abrir su consola
  mientras tanto, la consola recupera su llamada en curso al reconectar.

**Caída en silencio (sin cierre limpio).** Un corte de red, un cable o un equipo suspendido no cierran el socket. Para no
esperar los ~45 s que trae Socket.IO por defecto, el servidor hace ping a cada consola cada 5 s y da 5 s de espera
(`SOCKET_PING_INTERVAL_MS`, `SOCKET_PING_TIMEOUT_MS`): a los ~10 s sin respuesta entra en el flujo normal de desconexión (más la
gracia). Se eligió el ping del protocolo y no un latido de la consola porque los temporizadores de una pestaña en segundo plano
se estrangulan y daría falsos desconectados (ver [ADR 0005](adr/0005-deteccion-de-agentes-caidos.md)). Probado pausando la
lectura del socket de un cliente.

Detalle: la gracia se controla en la instancia que vio caer la conexión, pero al vencer comprueba en todo el clúster
(a través de Redis) si el agente volvió, así que reconectar a otra instancia también cuenta.

### Escenario 5: webhooks duplicados

El proveedor puede enviar el mismo evento dos veces (o en paralelo). La llave de idempotencia es `providerCallId`
(en Twilio sería el `CallSid`). Hay dos capas:

1. **Redis** (`SET inbound:<id> NX EX 3600`): si la llave ya existe, el reenvío se responde enseguida con la llamada
   existente, sin tocar la base. Es un atajo para absorber ráfagas de reenvíos.
2. **Restricción `UNIQUE (provider_call_id)` en Postgres** con `INSERT … ON CONFLICT DO NOTHING`: es la que decide de
   verdad. Si Redis se vació, se cayó o dos envíos llegaron en el mismo instante, solo uno inserta.

El primer envío responde **201** y los repetidos **200** con `duplicate: true` y el mismo Call ID. La distribución
ocurre una sola vez (los agentes no reciben dos notificaciones). Cada repetición queda como evento
`DUPLICATE_WEBHOOK`. Pruebas: envío doble, **20 envíos simultáneos** del mismo evento y el caso con Redis vacío.

### Escenario 6: ningún agente disponible

Si en el instante de entrar la llamada no hay agentes elegibles disponibles, **no se pierde**: pasa a estado
`QUEUED` (en cola) y espera hasta **30 segundos** (`QUEUE_TIMEOUT_MS`; con `0` la cola se desactiva y la llamada termina
enseguida como `NO_AGENTS`). Mientras espera:

- **Un agente elegible se libera** → la llamada pasa a `RINGING` y le suena (y al resto de elegibles disponibles en ese
  momento), como cualquier otra. «Se libera» significa: termina su llamada, abre su consola, se pone *Disponible* a mano
  o se crea ya disponible. El agente ve en su consola cuánto lleva esperando el prospecto.
- **Nadie se libera en 30 s** → termina como `NO_AGENTS`, cuenta como **sin respuesta** y queda registrada.
- **El prospecto cuelga** → `ABANDONED`.

Reglas para que sea justo y consistente:

- **Orden**: de la más antigua a la más nueva.
- **Una llamada de la cola por agente en cada pasada**: si un agente se libera y hay cinco esperando, le suena la más
  antigua; no cinco a la vez. Cuando termine esa, le llega la siguiente.
- **Solo agentes elegibles** para la campaña y producto de esa llamada.
- **Sin duplicados**: pasar de `QUEUED` a `RINGING` es un `UPDATE … WHERE status IN ('RECEIVED','QUEUED')`. Si dos
  agentes se liberan a la vez (o dos instancias lo intentan), una sola transición gana y la llamada suena una vez.
  La asignación única sigue decidiéndose igual que antes (ver la sección de concurrencia).
- **Red de seguridad**: además de los avisos directos, cada barrido (1 s) ofrece lo que siga en cola. Si un aviso se
  pierde o el agente se liberó desde otra instancia, la llamada se ofrece como máximo un segundo después.
- Los tiempos son honestos: «hasta la asignación» cuenta desde que el prospecto llamó, **incluida la espera en cola**; «tiempo
  timbrando» cuenta desde que empezó a sonar.

El panel tiene indicadores propios: *en cola* ahora mismo, *espera en cola (promedio)* y *sin agentes disponibles*
(las que esperaron y nadie se liberó). Distinguen «faltan agentes» de «los agentes no contestaron».

---

## Devolución de llamada

Una llamada que termina sin atenderse no se pierde: deja una **tarea de devolución** que un agente elegible toma, resuelve o
suelta ([ADR 0006](adr/0006-devolucion-de-llamada.md)). Es el eslabón entre este motor y la estrategia del Reto 1: el número de
devolución que allí se propone es un número publicado más, y la llamada del prospecto entra por el mismo `inbound`.

| Nace cuando… | `reason` |
|---|---|
| vence la cola sin que se libere ningún agente (o la cola está desactivada) | `NO_AGENTS` |
| vence el timbrado sin que nadie acepte, o todos rechazan o se desconectan | `NO_ANSWER` |
| el prospecto cuelga mientras suena o espera | `ABANDONED` |

```mermaid
stateDiagram-v2
    [*] --> PENDING: la llamada termina sin atenderse (misma transacción)
    PENDING --> CLAIMED: un agente elegible la toma (gana uno solo)
    CLAIMED --> PENDING: el agente la suelta
    CLAIMED --> DONE: el agente registra un resultado
    PENDING --> RETURNED: el prospecto vuelve a llamar
    CLAIMED --> RETURNED: el prospecto vuelve a llamar
    PENDING --> CANCELLED: el prospecto pidió que no lo contacten (otra devolución suya)
    CLAIMED --> CANCELLED: ídem
    PENDING --> EXPIRED: nadie la toma en CALLBACK_TTL_MS (4 h)
    DONE --> [*]
    RETURNED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

- **Tomarla** es un `UPDATE … WHERE status = 'PENDING'` condicionado a que el agente atienda esa campaña y producto; el que pierde
  recibe `ALREADY_TAKEN` (409) y el que no es elegible, 403. Mismo principio que `accept()`, con la misma garantía.
- **Si el prospecto vuelve a llamar**, sus devoluciones abiertas de esa campaña pasan a `RETURNED` y la llamada nueva registra el
  evento `CALLBACK_RETURNED` (con el agente que la tenía tomada, si había uno). Nadie le devuelve una llamada que él ya hizo.
- **Resultado** de una lista única: `CONTACTED_INTERESTED`, `CONTACTED_NOT_INTERESTED`, `NO_ANSWER`, `WRONG_NUMBER`, `DO_NOT_CONTACT`.
  `DO_NOT_CONTACT` cancela las demás devoluciones abiertas de ese número, de cualquier campaña: una baja detiene todo.
- **Quién ve qué**: el administrador ve todas (panel de monitoreo); un agente, las que puede tomar y las suyas, y se le avisan en vivo
  (`callback:updated`). Rutas: `GET /api/callbacks`, `POST /api/callbacks/:id/claim|release|complete`.
- **Métricas**: por tomar, tomadas, resueltas, volvieron a llamar y cuántas lograron hablar con el prospecto; también en `/api/metrics`.
- **Qué no hace**: no llama sola, no envía SMS de aviso (necesita consentimiento verificado y un proveedor real) ni da prioridad de
  timbrado al agente que tomó la tarea cuando el prospecto vuelve; son propuestas del Reto 1. Con `CALLBACK_TTL_MS=0` está apagada.
  Probado en [`callbacks.spec.ts`](../backend/test/callbacks.spec.ts).

---

## Latencia (escenario 4)

El enunciado señala que los agentes reciben las notificaciones en tiempos distintos. Para poder medirlo, cada llamada
guarda marcas de tiempo tomadas **con el reloj de Postgres** (`clock_timestamp()`), de modo que todas comparten el
mismo reloj y no hay desfases entre servidores:

| Marca | Dónde se toma | Dónde queda |
|---|---|---|
| **T0** entrada | Al insertar la llamada, apenas llega el webhook | `calls.received_at` |
| **T1** inicio de timbrado | En la transacción que pasa la llamada a `RINGING` | `calls.ringing_at` |
| **T2** agente notificado | Justo después de emitir el evento por WebSocket a ese agente | `call_attempts.notified_at` y evento `AGENT_NOTIFIED` |
| **T3** asignación | En la transacción ganadora | `calls.assigned_at` |
| **T4** fin | Al colgar, vencer o abandonarse | `calls.ended_at` |

De ahí salen las métricas: *aviso a agentes* = T2 − T0, *tiempo hasta la asignación* = T3 − T0, *tiempo que timbró* =
T3 − T1 (o T4 − T1 si nadie ganó). Además cada llamada trae el *tiempo de conexión del proveedor (simulado)*, que el
simulador envía en el webhook.

La línea de tiempo de cada llamada se ve en el panel (clic en una fila) con la diferencia en ms respecto a T0.

**Cómo lo optimizaría**

- Hoy, antes de emitir, la ruta caliente hace varias consultas y una transacción (validar campaña, insertar, buscar elegibles, pasar a `RINGING`). Se puede recortar guardando en Redis el
  conjunto de agentes disponibles por campaña y producto y evitando la consulta de elegibilidad.
- Emitir una sola vez a una *room* por campaña/producto en lugar de una vez por agente.
- Mirar el **percentil 95** de T2 − T0 y no solo el promedio: el promedio esconde justo a los agentes que reciben tarde.
  Por eso el panel lo muestra.

**T2' (confirmación del navegador)**: T2 es cuando el servidor termina de emitir, no cuando el navegador del agente lo
recibe. Para medir la latencia de punta a punta, la consola confirma la recepción del timbre (evento `call:received`) y
el servidor guarda esa hora, con su reloj, como `T2'` en `call_attempts.acked_at` (evento `AGENT_ACKED`). El panel muestra
el promedio y el p95 de T2' − T1 (*aviso confirmado por el agente*) y el porcentaje de avisos confirmados. Está probado en
[`ack.spec.ts`](../backend/test/ack.spec.ts).

**Qué sigue sin medir (límite honesto)**: T2' es un viaje de ida y vuelta (servidor → navegador → servidor): incluye el
regreso de la confirmación y lo que tarda la consola en procesar el aviso, así que no aísla la latencia de solo ida.
Separarla exigiría relojes sincronizados o medir el reloj del navegador (ver *Mejoras*, punto 5).

---

## Alta concurrencia (escenario 2)

**Cómo se ejecutó**: `make load` (o `node backend/scripts/load.mjs`). Con el sistema levantado en Docker:

1. Crea 100 agentes disponibles, cada uno con 1–2 campañas y 1–2 productos al azar.
2. Hace entrar **500 llamadas al mismo tiempo** (500 peticiones `POST /calls/inbound` en paralelo).
3. Para cada llamada, hace que **3 agentes** de los que están sonando acepten a la vez (1.500 peticiones simultáneas).
4. Espera a que el barrido cierre las llamadas sin ganador y **verifica la consistencia** sobre lo guardado.

**Resultados** (30 de noviembre de 2026, hora UTC). Portátil con 8 hilos y 19 GB que además tenía otras aplicaciones y contenedores
corriendo; generador de carga, Postgres, Redis y **una sola instancia** del backend compartiendo la misma máquina; pool de 20
conexiones a Postgres. Para poder comparar con honestidad se corrió **6 veces el código actual y 6 veces el código original** (el
commit inicial), **alternándolos** (original, actual, original, actual…) sobre pilas de Docker aisladas y con prospectos distintos
en cada corrida:

| Medida | Código actual (6 corridas) | Código original (6 corridas) |
|---|---|---|
| Llamadas entrantes en paralelo | 500, **0 errores** | 500, **0 errores** |
| Tiempo total en recibir y distribuir las 500 | 2,9 – 4,0 s (125 – 171 llamadas/s) | 2,7 – 3,5 s (145 – 184 llamadas/s) |
| Latencia de cada petición de entrada, con las 500 a la vez | p50 2,1 – 2,9 s · p95 2,8 – 3,9 s · máx 2,9 – 3,9 s | p50 1,9 – 2,4 s · p95 2,6 – 3,3 s · máx 2,6 – 3,4 s |
| Aviso a agentes (T2 − T0), promedio | 635 – 673 ms | 494 – 564 ms |
| Intentos de aceptación simultáneos | 1.500 en 3,1 – 4,3 s | 1.500 en 3,1 – 3,8 s |
| Respuestas a esos intentos | 99–100 `ASSIGNED` · 180–194 `ALREADY_TAKEN` · 1.206–1.220 `AGENT_NOT_AVAILABLE` | 99–100 `ASSIGNED` · 177–190 `ALREADY_TAKEN` · 1.210–1.223 `AGENT_NOT_AVAILABLE` |
| Estado final | 99–100 asignadas y 400–401 sin respuesta (vencidas por el barrido a los 20 s) | igual |
| **Llamadas con más de un ganador** | **0** | **0** |
| **Agentes con más de una llamada activa** | **0** | **0** |

**Cómo leerlo**

- **La garantía de consistencia no cambió con nada de lo que se añadió**: en las 12 corridas, 0 llamadas con dos ganadores y 0
  agentes con dos llamadas activas. Hay 100 agentes y 500 llamadas, y cada agente solo puede atender una a la vez: por eso como máximo
  ~100 llamadas se asignan y el resto vence. Es lo esperado, y justamente lo que prueba que un agente no puede ganar dos llamadas.
- La mayoría de las respuestas son `AGENT_NOT_AVAILABLE`: agentes que ya habían ganado otra llamada un instante antes.
- **El código actual es entre un 10 % y un 20 % más lento que el original bajo esta carga** (el aviso a agentes sube de ~0,5 s a
  ~0,65 s). **No he aislado la causa.** Las sospechas son consultas adicionales por llamada (el seguimiento de devoluciones y unas
  estadísticas del panel más ricas) compitiendo por las 20 conexiones del pool; descarté una causa concreta que sí encontré y corregí
  (ver el siguiente punto), y mover una de esas consultas fuera del camino del timbre no mostró mejora medible. Con una sola llamada
  la diferencia no se nota; aparece con 500 peticiones a la vez compartiendo una sola máquina.
- Una primera tanda mostraba un empeoramiento progresivo en cada repetición: era un artefacto del propio script, que reutilizaba los
  mismos 500 teléfonos, así que la segunda corrida «devolvía» las devoluciones de la primera. Ahora cada corrida usa prospectos
  distintos. Además se añadió un índice parcial sobre los eventos que el panel cuenta en cada recálculo (recorrían la tabla entera: 4 ms
  con 62.000 filas y creciendo).
- **Los números de hoy no son comparables con los de la medición anterior** (211 – 247 llamadas/s, aviso de 249 – 407 ms): hoy el código
  *original* solo llega a 145 – 184 llamadas/s, o sea que la máquina estaba más ocupada. Compárese solo dentro de la misma tabla. Tampoco
  se volvió a medir la latencia de una llamada sola (8,9 ms en la medición anterior).
- La latencia de ~2 s **no es lo que cuesta una llamada**: es la cola de espera cuando 500 peticiones llegan en el mismo instante y
  solo hay 20 conexiones a la base. Con más instancias o más conexiones baja.
- El «tiempo promedio de asignación» que muestra el panel después de esta prueba **no es del sistema**: lo domina el guion, que
  primero deja entrar todas las llamadas y solo después hace aceptar a los agentes. La medida del sistema es el aviso a agentes.

**Cómo respondería la arquitectura a un incremento importante de tráfico**

- **El backend no guarda estado en memoria que importe**: ni asignaciones ni timbrados. Se pueden levantar N
  instancias detrás de un balanceador. Socket.IO con el adaptador de Redis ya reparte las emisiones entre
  instancias, y el barrido de vencidas es seguro con varias instancias porque cada vencimiento es un `UPDATE`
  condicionado (solo una lo procesa).
- **El cuello de botella real es Postgres**, y es el correcto: ahí vive la consistencia. Primero se sube el pool y se
  añade PgBouncer; luego se particiona `call_events` por fecha y se archiva lo antiguo; después, réplica de lectura
  para el panel.
- **El panel no consulta por cada evento**: las estadísticas se recalculan agrupadas (como máximo cada 150 ms) y se
  emiten a todos, sin importar cuántas llamadas cambiaron.
- **Si llega mucho más**: poner una cola delante de la entrada para absorber picos, y mover el conjunto de agentes
  disponibles a Redis para no consultar la base en cada llamada (ver *Mejoras*).

---

## Simulador del panel

El bloque **Escenarios de la prueba** del monitoreo dispara desde el servidor lo que en producción harían un proveedor y
varios agentes, para poder demostrar los escenarios en vivo. Entran por los mismos métodos que usa todo lo demás
(`CallsService.inbound` y `DistributionService.accept`): no hay atajos ni reglas propias. Solo administrador, y apagado
con `SIMULATOR_ENABLED=false` (por defecto, apagado con `APP_ENV=production`).

| Botón | Qué hace | Ruta |
|---|---|---|
| **Carrera: aceptan a la vez** | Entra una llamada y los agentes que están sonando (2 a 50) la aceptan en el mismo instante, desde el servidor. Devuelve quién ganó y la respuesta de cada uno. Exige al menos 2 agentes disponibles. | `POST /api/simulator/race` |
| **Ráfaga de 50 / 500** | Entran N llamadas al mismo tiempo (hasta 1.000) como una ráfaga de webhooks. Devuelve llamadas por segundo, latencia p50/p95/p99 por petición y el estado en que quedó cada una. | `POST /api/simulator/burst` |
| **Latencia** (en cada agente) | El timbre se entrega a ese agente 0, 200, 800 o 2.000 ms más tarde (hasta 5.000). Si otro ya ganó antes de que llegue, ese timbre no se entrega. La confirmación T2' y el promedio **Aviso** lo reflejan. | `PUT /api/simulator/agents/:id/latency` |
| **Simular corte** (consola del agente) | La consola cierra su WebSocket y se queda desconectada hasta pulsar «Reconectar»: sirve para mostrar la desconexión antes y después de aceptar. | solo en el navegador |

La carrera por el panel y la prueba [`concurrency.spec.ts`](../backend/test/concurrency.spec.ts) demuestran lo mismo desde
ángulos distintos; la primera es para mostrarlo, la segunda para que nadie tenga que creerlo. Probado en
[`simulator.spec.ts`](../backend/test/simulator.spec.ts).

---

## Métricas del panel

Las 7 que pide el enunciado y las que agregué porque, mirando el sistema, responden «¿está sano?» y «¿dónde se rompe?».

**Mínimas (las del enunciado)**

| Indicador | Cómo se calcula (fuente) |
|---|---|
| Llamadas entrantes | `count(calls)` |
| En proceso de distribución | llamadas en `RECEIVED`, `QUEUED` o `RINGING` |
| Asignadas | llamadas en `ASSIGNED` o `COMPLETED` |
| Sin respuesta | llamadas en `NO_ANSWER` o `NO_AGENTS` |
| Agentes disponibles / ocupados | `count(agents)` por estado |
| Tiempo promedio de asignación | promedio de `assigned_at − received_at` |

Y por llamada: Call ID, campaña, producto, hora de entrada, estado, agente ganador, tiempo hasta la asignación, tiempo
que timbró y tiempo de conexión del proveedor (simulado). Por agente: nombre, estado, campañas, llamadas recibidas
(intentos creados) y aceptadas (intentos `ACCEPTED`).

**Las que agregué y por qué**

| Indicador | Cómo se calcula | Por qué lo elegí |
|---|---|---|
| **Asignación p95 y p99** | percentiles 95 y 99 de `assigned_at − received_at` | El promedio esconde a las llamadas lentas, que son las que hacen colgar al prospecto. Si el p95 se dispara con el promedio estable, hay un problema que el promedio no muestra; el p99 enseña la cola más larga. |
| **Aviso a agentes (promedio)** | promedio de `notified_at − received_at` por intento | Aísla la velocidad **del sistema** de la velocidad **del agente**. Si sube, el problema está de nuestro lado, antes de que suene. |
| **Tasa de respuesta** | asignadas ÷ (asignadas + sin respuesta + abandonadas) | Es la métrica de negocio: de las llamadas que ya terminaron, cuántas llegaron a un agente. |
| **En cola / Espera en cola (promedio)** | llamadas en `QUEUED`; promedio de `ringing_at − received_at` de las que esperaron | Dice cuánto aguanta el prospecto sin agentes libres. Si sube, hay que sumar agentes en esa campaña antes de que empiecen a colgar. |
| **Sin agentes disponibles** | llamadas en `NO_AGENTS` (esperaron en cola y nadie se liberó) | Distingue «faltan agentes» de «los agentes no contestaron». Es una alerta de capacidad, no de calidad. |
| **Colgó el prospecto** | llamadas en `ABANDONED` (sonando o en cola) | Mide cuánto espera la gente antes de rendirse; es dinero que se pierde. |
| **Intentos tardíos rechazados** | eventos `CLAIM_REJECTED` | Cuenta cuántos agentes llegaron segundos tarde. Si es muy alto, hay mucha competencia por pocas llamadas: sobran agentes en esa campaña o el timbrado simultáneo a todos es excesivo. |
| **Tasa de aceptación por agente** | intentos `ACCEPTED` ÷ intentos recibidos de ese agente | Base para ver quién rinde y quién llega siempre tarde. Se ve en cada tarjeta de agente; una tasa baja con muchos «intentos tardíos» apunta a mala conexión, no a desinterés. |
| **Intentos tardíos por llamada asignada** | `CLAIM_REJECTED` ÷ llamadas asignadas | Mide la contención: con muchos agentes por campaña, cada llamada atrae aceptaciones que pierden. Si es alta conviene repartir el timbre por oleadas. |
| **Eventos duplicados** | eventos `DUPLICATE_WEBHOOK` | Si el proveedor reenvía más de lo normal, tiene problemas (o los tenemos al contestarle). Es una alerta de integración. |
| **Llamadas facturables** y **duración promedio** | llamadas `COMPLETED` con agente cuya conversación (`ended_at − assigned_at`) dura al menos `BILLABLE_MIN_SECONDS` (20 s); y su promedio | Conecta la operación con lo que Ecomfy cobra: una llamada asignada que dura 3 s no es ingreso. La tasa facturable cae si los agentes contestan y cuelgan o si el prospecto no está. |
| **Aviso por agente (promedio)** | promedio de `acked_at − ringing_at` de los intentos de ese agente | Detecta al agente que «nunca gana» por mala conexión y no por desinterés. Se ve en cada tarjeta de agente. |
| **Agentes desconectados** | `count(agents)` en `DISCONNECTED` | Capacidad contratada que hoy no se usa; ayuda a entender un pico de «sin agentes». |

---

### Métricas para Prometheus

`GET /api/metrics` entrega las mismas cifras del panel en el formato de texto de Prometheus (`multicanal_calls{status=…}`,
`multicanal_agents{status=…}`, `multicanal_assignment_seconds{quantile="0.99"}`, `multicanal_claims_lost_total`,
`multicanal_duplicate_webhooks_total`, `multicanal_billable_calls_total`, etc.; los tiempos van en segundos). Se entra con la
sesión del administrador o, para un raspador, con `METRICS_TOKEN` (`Authorization: Bearer <llave>`); sin ninguna de las dos
responde 401. Las cifras sin datos se omiten en lugar de escribir `NaN`. Probado en [`metrics.spec.ts`](../backend/test/metrics.spec.ts).
Sigue faltando lo que Prometheus hace mejor: histogramas por petición y alertas (ver *Mejoras*).

### Umbrales de alerta

Medir sin decidir qué hacer con el número no sirve. Estas son las alertas que propongo y qué haría cada una; están como
reglas de Prometheus en [`ops/prometheus-alertas.yml`](../ops/prometheus-alertas.yml) (sintaxis comprobada con `promtool check rules`;
no las he visto dispararse contra un Prometheus real). **Los umbrales son puntos de partida razonados, no verdades medidas en
producción**: se ajustan con una o dos semanas de datos reales. Referencia de lo medido con una máquina y 500 llamadas a la vez:
p50 de entrada de 1,1 a 1,7 s y aviso a agentes de 249 a 407 ms; una llamada sola, 9 ms.

| Alerta | Umbral (durante) | Por qué ahí | Qué hacer |
|---|---|---|---|
| Asignación lenta | p95 > 1 s (5 min) | Con carga normal el sistema tarda milisegundos; 1 s ya es una cola en el pool de conexiones | Mirar el aviso a agentes: si también sube, es nuestro (pool, Postgres, instancias); si no, la velocidad de los agentes |
| Asignación muy lenta (crítica) | p95 > 3 s (5 min) | Un prospecto que espera 3 s en silencio empieza a colgar | Sumar instancias o conexiones, revisar Postgres |
| Aviso a agentes lento | media > 500 ms (5 min) | Por encima de lo medido con 500 a la vez; aísla el problema del lado del sistema | Consulta de elegibilidad, Redis, saturación del backend |
| Consolas sin confirmar | < 90 % confirmado (10 min) | Un timbre sin confirmar es un agente que quizá no lo recibió | WebSocket caído, afinidad de sesión del balanceador, mala conexión |
| Timbre confirmado lento | p95 > 3 s (10 min) | A los 20 s se acaba el timbrado; 3 s ya come una parte | Red o carga del cliente; ver «Aviso» por agente |
| Tasa de respuesta baja | < 70 % en 15 min, con al menos 20 llamadas | Es la métrica de negocio; el mínimo de llamadas evita falsas alarmas | Faltan agentes o están mal configurados; avisar al líder |
| Llamadas en cola | > 5 (2 min) | La cola es de 30 s: con 5 esperando ya hay agentes que no alcanzan | Sumar agentes disponibles en esa campaña |
| Sin agentes disponibles (crítica) | 0 disponibles con llamadas entrando (2 min) | Todo lo que entra va a cola y luego a devolución | Llamar al equipo |
| Devoluciones acumuladas | > 20 sin tomar (10 min) | Caducan a las 4 h: son prospectos enfriándose | Asignar a alguien |
| Mucha contención | > 3 aceptaciones perdidas por llamada asignada (15 min) | Con 3 o más perdedoras por ganadora, el timbre simultáneo es excesivo | Valorar repartir por oleadas o bajar agentes por campaña |
| Proveedor reenviando eventos | > 50 duplicados en 10 min | Un duplicado ocasional es normal; ráfagas indican reintentos del proveedor | Revisar latencia de nuestro webhook y el estado del proveedor |
| Facturables bajas | < 50 % de las terminadas en 1 h, con al menos 10 | Una llamada asignada que dura menos de 20 s no es ingreso | Revisar por agente y por campaña |

Las cifras en forma de proporción del panel son **acumuladas desde que se creó la base**; por eso las reglas de tasa miran una
ventana con `delta()` sobre los conteos por estado y no el acumulado.

## Integración con un proveedor telefónico

> El detalle completo —contratos, tipos de proveedor, gestión, pruebas, cómo sumar uno— está en
> **[INTEGRACION_PROVEEDORES.md](INTEGRACION_PROVEEDORES.md)**, y el procedimiento de uso (crear, editar, activar, cambiar)
> en **[CAMBIO_DE_PROVEEDOR.md](CAMBIO_DE_PROVEEDOR.md)**.

El motor no conoce a Twilio ni a Telnyx. Se separa en dos contratos propios:

- **Entrada**: [`ProviderWebhookAdapter`](../backend/src/integrations/webhook-adapter.port.ts). Un adaptador por tipo, construido con
  la configuración de cada proveedor, verifica la firma del webhook, lo traduce a un evento de Ecomfy (`providerCallId`, `from`,
  número marcado) y responde lo que el proveedor espera (TwiML, JSON…). El número marcado se convierte en campaña y producto con
  la tabla `phone_numbers`. El evento entra por el **mismo servicio** que usa el simulador, así que idempotencia, cola,
  distribución y asignación única son idénticas para cualquier proveedor.
- **Salida**: el puerto [`TelephonyProvider`](../backend/src/telephony/telephony.port.ts) con lo único que el negocio le pide a la
  telefonía: `answer`, `ring`, `cancelRing`, `bridge` y `hangup`.

```mermaid
flowchart LR
    ADM["Administrador<br/>/admin/proveedores"] --> PS["ProvidersService<br/>proveedores en BD<br/>credenciales cifradas"]
    TW["Proveedor<br/>(Twilio, Telnyx…)"] -- webhook --> AD["Adaptador de entrada<br/>firma · traducción · respuesta"]
    AD --> CORE["Núcleo de Ecomfy<br/>distribución · estados · BD"]
    CORE --> DT["DynamicTelephony<br/>→ proveedor activo"]
    DT -- API --> TW
    PS -. adaptadores .-> AD
    PS -. adaptador del activo .-> DT
```

**Los proveedores son datos, no configuración de despliegue.** El administrador los **crea, edita, prueba, activa y elimina** desde
la aplicación; las credenciales se guardan cifradas (AES-256-GCM) y la API nunca las devuelve. **Activar** uno cambia el proveedor
**en caliente, sin reiniciar**: el motor habla con `DynamicTelephony`, que delega en el activo; el cambio se comunica a las demás
instancias por Redis. Antes de activar, el sistema exige que esté completo y que no haya llamadas en curso (o confirmación
explícita). Un historial registra cada cambio sin guardar valores.

**Tipos creados**: `simulated`, `twilio` y `telnyx`. Sumar un tipo nuevo es escribir su definición (campos, adaptadores, prueba de
credenciales) y registrarla; aparece sola en el formulario del administrador y el motor no cambia.

**Con un proveedor real**, el prospecto espera en línea mientras suena en las consolas; solo al ganar un agente se conecta su
llamada al **teléfono del agente** (campo `phone`). Si una orden al proveedor falla, la decisión de negocio no se deshace: queda un
evento `PROVIDER_ERROR` en la llamada.

**Qué no**: probar con cuentas y tráfico **reales** de Twilio o Telnyx (hoy está probado contra una API falsa que imita sus endpoints
documentados), usar varios proveedores a la vez, varios administradores con permisos distintos, y una pantalla para los números
publicados.

---

## Gestión de agentes, campañas y productos

Todo se administra desde el panel de administración (**Agentes**, **Campañas** y **Productos**), sin tocar código ni la base
de datos. Las tres pantallas ofrecen lo mismo: crear, editar, activar/desactivar y eliminar, con búsqueda y filtros.

| | Agentes | Campañas y productos |
|---|---|---|
| **Crear** | Nombre, usuario, contraseña, teléfono (opcional), campañas y productos que atiende | Código estable en MAYÚSCULAS y nombre |
| **Editar** | Todo lo anterior, incluido el usuario y **restablecer la contraseña** | El nombre (el código no cambia: lo usan agentes, llamadas y números) |
| **Activar / desactivar** | Un desactivado no recibe llamadas, no puede entrar y su sesión se corta al instante | Uno desactivado deja de aceptar llamadas nuevas; lo que ya estaba en curso y el historial no se tocan |
| **Eliminar** | Solo si nunca recibió una llamada | Solo si nunca se usó en una llamada |
| **Varios a la vez** | Seleccionar y activar, desactivar o eliminar en bloque (el resultado explica a quién no se pudo y por qué) | — |

**Por qué «desactivar» y «eliminar» son cosas distintas.** Las llamadas guardan a quién se le ofreció, quién contestó y a qué
campaña y producto pertenecían. Eliminar algo con historial borraría ese registro (y la base de datos lo impide con sus
llaves foráneas). Por eso, si tiene historial el sistema responde `HAS_HISTORY` y propone **desactivarlo**: deja de usarse pero
se conserva todo. Lo que nunca se usó sí se puede borrar del todo, y entonces se **limpia de los agentes que lo tenían** y se
borran los números publicados que apuntaban a él.

**Qué comprueba el sistema por ti**

- Un agente solo puede tener campañas y productos que **existen** en el catálogo.
- Una llamada solo entra si su campaña y su producto existen y están **activos** (por el simulador, por la API o por un
  webhook de un proveedor: un número cuya campaña o producto está desactivado deja de enrutar y la llamada se rechaza).
- No se desactiva ni se elimina a un agente que está en una llamada (`AGENT_ON_CALL`); primero debe terminar.
- Un agente desactivado no se puede poner «Disponible» a mano (`AGENT_INACTIVE`).
- Al desactivar a un agente: pasa a desconectado, lo que le estaba sonando se le quita (la llamada sigue para los demás), se
  cierran sus consolas abiertas (en cualquier instancia, por Redis) y su sesión deja de servir. Su consola se cierra sola y la
  pantalla de ingreso le explica el motivo.
- El catálogo inicial (3 campañas, 4 productos y 3 números de ejemplo) se crea **una sola vez**: lo que el administrador
  elimina o edita no vuelve a aparecer en un reinicio.

**Tipos de dato.** `campaigns` y `products` son tablas (`id`, `name`, `active`); los agentes guardan los códigos que atienden.
Las rutas son `/api/agents`, `/api/campaigns` y `/api/products` (solo administrador) más `POST /api/agents/bulk`; `/api/catalog`
devuelve solo lo activo, para los selectores.

### Timbre de la llamada

La consola del agente suena mientras tenga al menos una llamada sonando, y se detiene al aceptarla, rechazarla, tomarla otro
agente, venir el tiempo o colgar el prospecto. El sonido (doble timbrazo con un temblor de 20 Hz, como un teléfono de campana)
se genera con **Web Audio**, así que no hay archivos de audio que cargar.

- **Bloqueo del navegador.** Los navegadores no dejan reproducir audio hasta que la persona interactúa con la página. Si el
  agente recarga su consola y entra una llamada antes de su primer clic, aparece un aviso «Haz clic aquí para activar el sonido»
  y en cuanto hace cualquier clic o pulsa una tecla, suena de inmediato (un solo timbrazo, no dos superpuestos).
- **Silenciar.** Un botón de campana en la barra superior silencia o activa el timbre; se recuerda entre sesiones.
- **Probar.** Mientras no hay llamadas, un botón «Probar el sonido».
- Cómo se probó: con un navegador real que simula la política de bloqueo y cuenta los osciladores de audio que se arrancan
  (sin interacción no suena y aparece el aviso; tras el clic suena y sigue en ciclos; al aceptar, rechazar o silenciar se detiene).
  Lo que **no** se puede comprobar de forma automática es cómo suena en un altavoz concreto.

---

## Persistencia de los datos

Todo lo que se crea (agentes, campañas, productos, llamadas, proveedores, historial) vive en **PostgreSQL**, en un volumen de Docker
con nombre fijo (`multicanal_pgdata`). Redis también guarda a disco (`multicanal_redisdata`).

| Operación | ¿Se conservan los datos? |
|---|---|
| Reiniciar un contenedor, `docker compose restart`, `make stop` y `make up` | Sí |
| Reconstruir y recrear contenedores (`docker compose up --build`) | Sí |
| Reiniciar el equipo | Sí (los servicios tienen `restart: unless-stopped`) |
| Actualizar el código | Sí: el esquema se actualiza solo al arrancar (`ADD COLUMN IF NOT EXISTS`, sin borrar nada) |
| `make reset` / `docker compose down -v` | **No**: borra los volúmenes. `make reset` pide escribir «BORRAR» y avisa que antes conviene un respaldo |

**Respaldo y restauración.** `make backup` guarda un `.sql` con fecha en `backups/` (ignorado por git) y
`make restore FILE=backups/archivo.sql` lo restaura reemplazando los datos actuales. El respaldo incluye las credenciales de los
proveedores **cifradas** y los hashes de contraseñas: se debe guardar como algo sensible, y para poder leer esas credenciales
al restaurar hay que usar la misma `SECRETS_KEY` (o `JWT_SECRET`) con la que se hicieron.

Las pruebas automáticas (`make test`) usan su propia base de datos desechable (en memoria): nunca tocan estos datos.
**La prueba de carga (`make load`) sí crea agentes y llamadas en la base de la aplicación**, por eso ahora pide confirmación.

---

## Autenticación y permisos

Hay dos accesos en rutas distintas: **`/admin/login`** para el administrador y **`/agente/login`** para los agentes.
Cada login solo sirve a su rol: las credenciales del administrador no entran por el login de agentes y viceversa.

- **Administrador**: una cuenta definida por `ADMIN_USER` y `ADMIN_PASSWORD`.
- **Agentes**: cada uno tiene `username` único y contraseña. La contraseña se guarda con `scrypt` y sal aleatoria
  (nunca en claro ni en las respuestas de la API). Al crear un agente a mano se le asigna la contraseña que se escriba
  (mínimo 6 caracteres); el botón **Generar 100 agentes** crea usuarios `nombre.apellido` con contraseña `123456`.
- **Sesión**: token JWT firmado con `JWT_SECRET`, de 12 horas. Un login fallido responde siempre el mismo mensaje
  (no revela si el usuario existe) y tarda lo mismo.

**Configuración segura para producción.** Con `APP_ENV=production` el servidor **se niega a arrancar** si `JWT_SECRET` o
`SECRETS_KEY` miden menos de 32 caracteres, si `ADMIN_PASSWORD` mide menos de 12, o si alguno conserva el valor de ejemplo.
En ese modo además solo acepta llamadas de otro dominio desde `CORS_ORIGINS` (también el WebSocket) y aplica un límite de
peticiones por dirección y minuto (`RATE_LIMIT_PER_MINUTE`, 600 por defecto; la salud y los webhooks de los proveedores
quedan fuera, y si Redis falla no se frena). Con `APP_ENV=local` (el valor por defecto, para probar con Docker) solo avisa en el log. Probado
en [`security.spec.ts`](../backend/test/security.spec.ts).

Seguro por defecto: un guardia global exige sesión en **todos** los endpoints (salvo login y salud) y, si el endpoint
no declara otra cosa, rol de administrador. Lo que puede hacer un agente está declarado de forma explícita:

| Acción | Administrador | Agente |
|---|---|---|
| Listar/crear agentes, catálogo, estadísticas, listar llamadas, simular llamada entrante | Sí | No (403) |
| Ver un agente y sus llamadas sonando | Cualquiera | Solo el suyo |
| Cambiar el estado de un agente | Cualquiera, y también nombre, campañas y productos | Solo su propio estado |
| Aceptar / rechazar una llamada | En nombre del agente que indique | Solo como él mismo; no puede actuar por otro |
| Ver el detalle de una llamada | Completo, con eventos | Solo si participó, y sin eventos ni otros agentes |
| Colgar una llamada | Cualquiera | Solo la que ganó |
| WebSocket | Sala del panel de monitoreo | Su propia sala |

En el WebSocket la identidad sale **del token**, no de lo que diga el cliente: un agente no puede escuchar las
llamadas de otro. Una conexión sin token válido se corta. El token del navegador se guarda en `sessionStorage`
(una sesión por pestaña, por eso se pueden tener varios agentes y el administrador a la vez); si la API responde 401, el
frontend cierra la sesión y envía al login.

---

## Errores y desconexiones

| Situación | Comportamiento |
|---|---|
| Agente pierde la conexión | Ver [escenario 3](#escenario-3-desconexión-de-un-agente). |
| Se cae el panel / vuelve | Al reconectar se resincroniza leyendo el estado de la base por REST. Los eventos de WebSocket son avisos, no la fuente de la verdad. |
| Se cae el backend en mitad de una llamada | El estado está en Postgres. Al volver a arrancar, el barrido cierra las llamadas que ya vencieron. Las asignadas siguen asignadas. |
| Se reinicia el backend | El estado está en Postgres. Las consolas se reconectan solas. A los ~15 s del arranque (`STARTUP_RECONCILE_MS`) los agentes que figuran conectados pero no volvieron se marcan desconectados, sin quitarle la llamada a quien la tiene en curso. |
| El proveedor telefónico falla al recibir una orden | La decisión de negocio no se deshace; queda un evento `PROVIDER_ERROR` en la llamada con la operación y el motivo. |
| Redis no responde | El dedupe de webhooks se salta y decide Postgres (más lento, igual de correcto). Las emisiones entre instancias dependerían de Redis. Un cambio de proveedor tardaría hasta 5 s en verse en las demás instancias (caché). |
| Petición inválida | Validación con `class-validator`: 400 con mensaje claro (teléfono mal formado, campaña o producto inexistente). |
| Intento imposible (aceptar una llamada ya tomada, terminada o que no sonó para ese agente) | 409 con un código estable: `ALREADY_TAKEN`, `CALL_ENDED`, `AGENT_NOT_AVAILABLE`, `NOT_RINGING`. |
| Aceptar justo cuando vence el tiempo | Una de las dos operaciones gana y la otra no cambia nada. Probado. |
| Cierre ordenado del servidor | Se espera a que termine el cierre de Socket.IO antes de cortar las conexiones a Redis y a la base. |

---

## Agente IA local (Leia)

Función opcional: una agente virtual con voz que puede atender una llamada en lugar de un agente humano. El detalle
(puesta en marcha, variables, verificación y límites) está en **[AGENTE_IA.md](AGENTE_IA.md)**; aquí, cómo encaja en la
arquitectura:

- **Un estado más en el ciclo de la llamada: `WITH_AI`.** «Enviar a Leia» es otra forma de *tomar* la llamada, así que usa
  la misma garantía que aceptar: una actualización condicional en Postgres (`RINGING` o `QUEUED` → `WITH_AI`). Si un agente
  humano acepta al mismo tiempo, gana uno solo (probado en 15 rondas). Los intentos que sonaban se cancelan con motivo
  `TAKEN_BY_AI` y las consolas reciben `call:cancelled` con motivo `AI`.
- **Puertos y adaptadores.** El negocio solo conoce `AiProvider` y `SpeechSynthesizer`; Ollama y Kokoro son implementaciones
  intercambiables.
- **Apagada por defecto, con dos interruptores** (`AI_ENABLED` en el servidor y «Activada» en el administrador). Sin el
  primero no hay ninguna llamada saliente.
- **El modelo redacta, el código calcula.** Las cifras operativas (agentes libres, cola, hora) salen de SQL y se entregan
  como datos; si el modelo dice un número que no viene de ahí, del conocimiento o de lo que dijo la persona, se descarta.
- **Recursos acotados.** Un modelo cargado y una petición a la vez (limitador con cola corta); lo que no cabe recibe un
  texto de respaldo en lugar de acumularse. Timeout y respaldo ante cualquier falla.
- **Conocimiento** en PostgreSQL con búsqueda de texto completo en español (sin un segundo modelo de *embeddings*).

### Llamantes y audio en vivo

Un tercer rol, el **llamante**, marca llamadas desde el navegador (`/llamante/consola`, JWT con rol `caller` y comprobación
de que sigue activo). Su llamada entra por el mismo `inbound` que el webhook (con `caller_id`), así que reutiliza todo el
motor: elegibilidad, cola, gana el primero que acepta. «Llamar a Leia» la crea y la pasa a `WITH_AI` sin distribuirla.
El llamante recibe `call:updated` de **su** llamada por una sala propia de Socket.IO.

El audio entre el llamante y el agente va **directo entre navegadores (WebRTC)**. El servidor solo reenvía los mensajes de
señalización (`rtc:signal`): el destino se calcula en la base (la otra parte de una llamada `ASSIGNED`), no lo elige el
cliente; si la llamada no está asignada o quien emite no es una de las dos partes, no se reenvía. El agente ofrece y el
llamante responde; cada lado avisa con `hello` cuando su micrófono está listo para no perder la oferta. Sin STUN/TURN: vale
para el mismo equipo y la red local.

**Transferencia de Leia a los agentes.** `WITH_AI → RECEIVED` es otro cambio condicional (solo una transacción lo gana) que
limpia los intentos anteriores, guarda `transferred_at` y llama otra vez a `dispatch`: suena a todos los elegibles, o a la
cola si están ocupados. Los tiempos de espera y asignación se miden desde `transferred_at`. El pedido de la persona lo
detecta el código (`wantsHuman`), no el modelo.

Con Leia, el micrófono del llamante se convierte en texto con Whisper (`SpeechRecognizer`, detrás de una interfaz como
`AiProvider` y `SpeechSynthesizer`) y la respuesta sigue el flujo de siempre. Detalle y verificación en
[AGENTE_IA.md](AGENTE_IA.md#llamantes-y-micrófono).

## Supuestos

Donde el enunciado no lo decía:

1. **Timbrado de 20 s** antes de dar la llamada por no contestada. Configurable.
2. **Sin *wrap-up***: el agente vuelve a estar disponible en cuanto termina la llamada.
3. **Sin agentes → espera en cola hasta 30 s** (`QUEUE_TIMEOUT_MS`) y se ofrece al primer agente elegible que se libere; si nadie se libera, termina como `NO_AGENTS` y deja una [devolución de llamada](#devolución-de-llamada).
4. **Un agente no recibe llamadas nuevas mientras tiene una asignada.** Si estaba sonando para varias a la vez y gana una,
   el resto de sus intentos fallan al aceptar (`AGENT_NOT_AVAILABLE`) pero siguen sonando para los demás.
5. **Una llamada puede aceptarse hasta que el barrido la cierre**: si ya pasó el tiempo pero el barrido todavía no corrió
   (menos de 1 s), aún se puede aceptar.
6. **Campañas y productos son un catálogo que administra el administrador** (se siembran 3 campañas y 4 productos de ejemplo la
   primera vez). Desactivar conserva el historial; eliminar solo se permite si nunca se usaron en una llamada.
7. **Hay un único administrador**, definido por variables de entorno, y cada agente tiene su usuario y contraseña.
8. **El «tiempo de conexión desde el proveedor» es simulado**: lo envía el simulador en el webhook (80–380 ms al azar).
9. **«Sin respuesta»** agrupa `NO_ANSWER` y `NO_AGENTS`; las llamadas que cuelga el prospecto se cuentan aparte
   como abandonadas.

---

## Limitaciones conocidas

- Hay freno a las contraseñas probadas una tras otra (5 errores seguidos por usuario y dirección, 15 min de bloqueo) y, con `APP_ENV=production`, un límite general por dirección (600 por minuto, ajustable). Es por dirección IP, no por usuario, y detrás de un balanceador hay que fijar `TRUST_PROXY`.
- El administrador es una sola cuenta compartida (no hay usuarios admin ni cambio de contraseña desde la interfaz).
- Los agentes generados comparten la contraseña `123456`: sirve para la prueba, no para producción.
- No hay cierre de sesión en el servidor: un token sigue valiendo hasta que vence (12 h).
- La latencia que percibe el agente se mide con la confirmación de recepción de su consola (T2'), que es un viaje de ida y vuelta: incluye el regreso de la confirmación y el tiempo de la consola en procesar el aviso. Solo existe para agentes con la consola abierta.
- Una llamada que suena a un agente que se va **más de 5 s** (la gracia) se pierde para él; si vuelve después ya no la ve.
- Durante la gracia, una llamada nueva puede sonarle a un agente que en realidad ya cerró su consola; si no vuelve, ese intento se marca perdido al vencer la gracia.
- La cola es por orden de llegada y de un solo nivel: no hay prioridades ni cola por campaña con reglas propias, y el tiempo máximo de espera (30 s) es el mismo para todas.
- `call_events` y `call_attempts` crecen sin límite; no hay archivado.
- El panel muestra las últimas 200 llamadas y las estadísticas globales desde que se creó la base; no hay filtros por
  fecha ni por campaña.
- El timbrado es simultáneo a **todos** los elegibles (así lo pide el enunciado); con muchos agentes por campaña esto
  genera muchas notificaciones descartadas.
- Con varias instancias hay una prueba de dos copias del servidor sobre la misma base y Redis (`multi-instance.spec.ts`), pero no
  una prueba de carga con varias instancias ni detrás de un balanceador real.
- El audio entre llamante y agente (WebRTC) no usa servidores STUN/TURN: funciona en el mismo equipo o en la red local, y puede
  no conectar entre redes distintas. Los llamantes, el micrófono y Leia solo funcionan con el proveedor «Simulado».
- Leia responde en 15 a 30 segundos (sin tarjeta gráfica) y su modelo es pequeño: por eso las cifras y el paso a un agente los
  decide el sistema. Detalle en [AGENTE_IA.md](AGENTE_IA.md#límites).
- Los datos de la prueba de carga quedan en la base hasta que se hace `make reset`.

## Mejoras para llevarlo a producción

**Producto**
1. Dar prioridad de timbrado al agente que tomó la devolución cuando el prospecto vuelve a llamar, SMS de aviso con consentimiento verificado, buzón de voz, y prioridades dentro de la cola.
2. Distribución con reglas (prioridad, orden por antigüedad, ponderación) además del timbrado simultáneo.
3. Administración de campañas y de reglas de enrutamiento.
4. Tiempo de descanso configurable tras la llamada.

**Fiabilidad y escala**
5. Separar en la confirmación de recepción la ida de la vuelta (relojes sincronizados o medición de reloj en el navegador) para saber la latencia solo de ida.
6. Gracia distinta según el motivo de la desconexión (cierre limpio frente a caída en silencio).
7. Conjunto de agentes disponibles por campaña/producto en Redis para evitar la consulta de elegibilidad.
8. Cola (por ejemplo SQS o RabbitMQ) delante de la entrada para absorber picos, y *outbox* para publicar eventos de forma fiable.
9. PgBouncer, particionado de `call_events` por fecha, archivado y réplica de lectura para el panel.
10. Una prueba de carga con varias instancias del backend detrás de un balanceador con afinidad de sesión para WebSocket (la prueba funcional de dos instancias ya existe).

**Seguridad y operación**
11. Rotación de tokens con *refresh*, cierre de sesión en el servidor, varios administradores y cambio de contraseña.
12. Validación de firma de los webhooks del proveedor (hoy el simulador entra con la sesión del administrador).
13. Ensayar los adaptadores de Twilio y Telnyx con cuentas de prueba reales (hoy están probados contra una API falsa), varios proveedores de salida a la vez (guardando el proveedor en cada llamada) y pantalla para administrar los números publicados.
14. Migraciones versionadas (hoy el esquema se aplica al arrancar con `CREATE … IF NOT EXISTS`).
15. Histogramas por petición, trazas (OpenTelemetry) y alertas sobre el p95 de asignación, la tasa de respuesta y las llamadas
    sin agentes.
16. Pruebas de extremo a extremo del panel y pruebas de falla (matar Redis o Postgres durante una carga).
