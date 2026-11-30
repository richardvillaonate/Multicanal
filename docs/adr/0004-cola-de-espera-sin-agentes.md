# 0004 · Sin agentes disponibles: cola de espera de 30 s

**Estado:** aceptada

## Contexto
Una llamada puede entrar sin agentes elegibles disponibles. Descartarla pierde a un prospecto con intención.

## Decisión
La llamada pasa a `QUEUED` y espera hasta `QUEUE_TIMEOUT_MS` (30 s). Se ofrece al primer agente elegible que se libere: de la más antigua a la más nueva y una llamada de la cola por agente en cada pasada. El barrido ofrece lo que siga en cola como red de seguridad. Si nadie se libera, termina en `NO_AGENTS`; con `QUEUE_TIMEOUT_MS=0` la cola se desactiva.

## Alternativas descartadas
- Rechazar de inmediato: se pierde el prospecto.
- Descartar la llamada al vencer la cola: se pierde el prospecto. Por eso, al vencer, queda una **tarea de devolución** ([ADR 0006](0006-devolucion-de-llamada.md)).

## Consecuencias
La cola es de un solo nivel, sin prioridades y con el mismo máximo para todas las campañas.
