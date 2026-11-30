# 0001 · La asignación única la decide PostgreSQL

**Estado:** aceptada

## Contexto
Varios agentes pueden pulsar «Aceptar» sobre la misma llamada en el mismo milisegundo. Solo uno debe ganar, sin asignaciones duplicadas, y la garantía no puede depender del frontend. Además el backend puede tener varias instancias.

## Decisión
`accept()` ejecuta una transacción corta con actualizaciones condicionadas (*compare-and-set*):
1. `UPDATE agents SET status='BUSY' WHERE id=$a AND status='AVAILABLE'`
2. `UPDATE calls SET status='ASSIGNED', winner_agent_id=$a WHERE id=$c AND status='RINGING'` ← aquí se decide el ganador
3. el intento del agente pasa a `ACCEPTED` y los demás a `CANCELLED`.

Si el paso 2 afecta 0 filas se deshace todo y el agente recibe `ALREADY_TAKEN`. Como red de seguridad, el índice único parcial `one_winner_per_call ON call_attempts (call_id) WHERE status='ACCEPTED'` impide un segundo ganador aunque un cambio futuro se salte el paso 2.

## Alternativas descartadas
- **Lock distribuido en Redis (SETNX/Redlock) como fuente de verdad.** Deja dos verdades (Redis y Postgres) que reconciliar: si el proceso muere entre ganar el lock y escribir, queda una llamada trabada o dos ganadores.
- **Mutex en memoria.** Deja de funcionar con dos instancias.
- **`SERIALIZABLE`.** También es correcto, pero obliga a reintentar por fallos de serialización; el CAS es más simple de explicar.

## Consecuencias
- El ganador y su registro son una sola operación atómica.
- Postgres es el punto caliente con miles de aceptaciones por segundo sobre la misma fila; en ese caso se pondría un script Lua en Redis delante, sin cambiar la fuente de verdad.
- Se prueba en [`concurrency.spec.ts`](../../backend/test/concurrency.spec.ts) y [`multi-instance.spec.ts`](../../backend/test/multi-instance.spec.ts).
