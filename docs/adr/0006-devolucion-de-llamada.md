# 0006 · Devolución de llamada: una tarea aparte, no un estado más de la llamada

**Estado:** aceptada

## Contexto
Cuando una llamada termina sin atenderse (no había agentes y venció la cola, nadie contestó, o el prospecto colgó esperando) el prospecto se perdía. Es justo el prospecto con intención: fue él quien llamó. La estrategia del Reto 1 propone un número de devolución que enrute al agente dueño; este sistema es el motor al que esa llamada entraría.

## Decisión
Se crea una **tarea de devolución** (tabla `callbacks`, una por llamada perdida) **en la misma transacción** que cierra la llamada, así nunca hay una llamada perdida sin su tarea ni al revés. La llamada conserva su estado terminal (`NO_AGENTS`, `NO_ANSWER`, `ABANDONED`); la tarea tiene su propio ciclo: `PENDING → CLAIMED → DONE`, o `RETURNED`, `CANCELLED`, `EXPIRED`.

- **Quién la toma lo decide Postgres**, igual que la asignación de llamadas: `UPDATE … WHERE status = 'PENDING'` y solo un agente que atienda esa campaña y producto. Dos agentes que pulsan «Tomar» a la vez no pueden quedarse con la misma tarea (probado con carreras de 2 y 5 agentes, 15 rondas cada una).
- **Si el prospecto vuelve a llamar** antes de que alguien lo llame, sus devoluciones abiertas de esa campaña pasan a `RETURNED`, apuntan a la llamada nueva y la llamada entra al reparto como cualquier otra. Es el puente con el número de devolución del Reto 1: ese número es un número publicado más y su llamada entra por el mismo `inbound`.
- **Resultados de una lista única** (contactado interesado, contactado no interesado, no contestó, número equivocado, no contactar), la que pide el Reto 1 para poder medir.
- **«No contactar» detiene todo**: al resolver una devolución con ese resultado se cancelan las demás devoluciones abiertas de ese número, de cualquier campaña.
- **Caducan** a las 4 h (`CALLBACK_TTL_MS`) si nadie las toma: el prospecto ya no está caliente. Con `0` quedan apagadas.

## Alternativas descartadas
- **Un estado `CALLBACK_PENDING` en la llamada.** Mezcla dos ciclos de vida (el de la llamada, que ya terminó, y el de la tarea, que apenas empieza), obliga a tocar todas las transiciones y rompe la lectura de «sin respuesta» en las métricas.
- **Sonar primero al agente dueño de la tarea cuando el prospecto vuelve a llamar** (propuesto en el Reto 1). Requiere una fase de timbrado con escalada y su propio vencimiento; queda como mejora (ver abajo).
- **Enviar un SMS de aviso al prospecto.** Necesita consentimiento verificado y un proveedor real (A2P 10DLC); está propuesto en el Reto 1, no implementado.

## Consecuencias
- Ninguna llamada perdida desaparece sin dejar rastro, y la tasa de recuperación se puede medir (`callbacksContacted` sobre las creadas).
- El agente que tomó la tarea no tiene prioridad de timbrado si el prospecto vuelve: suena a todos los elegibles. Es el siguiente paso natural.
- Una devolución no llama sola: el agente llama con su propio marcador (o, con un proveedor real, con un clic para llamar de la App) y registra el resultado.
