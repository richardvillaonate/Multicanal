# 0002 · Ciclo de vida de la llamada y sus tiempos

**Estado:** aceptada

## Contexto
El enunciado no fija estados, ni cuánto suena, ni cuándo vuelve el agente a estar libre, ni qué pasa si el prospecto cuelga sonando.

## Decisión
- Estados: `RECEIVED → QUEUED/RINGING → ASSIGNED → COMPLETED`, más `NO_ANSWER`, `NO_AGENTS`, `ABANDONED` y `WITH_AI`.
- **Timbrado de 20 s** (`RING_TIMEOUT_MS`), guardado como `ring_deadline` en la llamada. Lo cierra un barrido cada segundo con un `UPDATE` condicionado, no un `setTimeout`: sobrevive a reinicios y es seguro con varias instancias.
- El agente que gana pasa a `BUSY` en la misma transacción y vuelve a `AVAILABLE` al terminar la llamada, **sin tiempo de descanso** (*wrap-up*). Si ya no tiene la consola abierta queda `DISCONNECTED`.
- Si el prospecto cuelga mientras suena: `ABANDONED`, se cancelan los intentos y un `accept` posterior responde `CALL_ENDED`.
- Los tiempos usan el reloj de Postgres (`clock_timestamp()`), así todas las marcas comparten reloj.

## Alternativas descartadas
- Temporizadores en memoria: se pierden si la API se reinicia.
- *Wrap-up* de 10 s: el enunciado no lo pide; queda como mejora configurable.

## Consecuencias
Una llamada puede aceptarse hasta que el barrido la cierre (menos de 1 s después del vencimiento): es un supuesto documentado.
