# Uso de herramientas de inteligencia artificial

El enunciado permite usar herramientas de IA como apoyo y pide indicar cuáles y para qué. Esta es la declaración.

## Herramientas usadas para desarrollar

| Herramienta | Para qué se usó |
|---|---|
| **Claude Code** (Anthropic, modelos Claude) | Asistente de programación en el repositorio: escribir y refactorizar código del backend (NestJS) y del frontend (Angular), escribir pruebas, revisar el proyecto contra el enunciado, corregir documentación y endurecer la seguridad. |
| **Claude** (conversación) | Investigar la regulación de llamadas comerciales en Estados Unidos (TCPA, DNC, STIR/SHAKEN, A2P 10DLC) y ordenar la estrategia del Reto 1 a partir del documento «circuito cerrado» y del contexto de procesos de Ecomfy. |

## Qué hice yo y qué hizo la herramienta

- **Decisiones de diseño**: la herramienta propone, la decisión es mía. Las que más pesan están en [ADR](adr/README.md): asignación única con `UPDATE` condicionado en PostgreSQL (no un lock en Redis), ciclo de vida de la llamada, puerto del proveedor telefónico y cola de espera.
- **Verificación**: todo cambio se comprueba con la suite automática (`make test`) contra PostgreSQL y Redis reales, no con simulaciones de la base de datos. Las pruebas de concurrencia no confían en el código que prueban: se repiten por rondas y comprueban el estado final en la base.
- **Revisión**: leo y puedo explicar cada pieza que entrego, en especial el motor de distribución ([`distribution.service.ts`](../backend/src/calls/distribution.service.ts)), el esquema y los índices únicos.
- **Documentación**: la herramienta ayuda a redactarla; los números (pruebas, latencias, costos) los saco de ejecuciones reales o los marco como aproximados.

## Qué es IA dentro del producto (no es una herramienta de desarrollo)

La agente **Leia** funciona con modelos que corren en tu propio equipo, sin enviar nada a internet: Ollama con `gemma3:4b` (texto), Kokoro (voz) y Whisper (micrófono a texto). Está apagada por defecto. Detalle en [AGENTE_IA.md](AGENTE_IA.md).

## Límites que me impuse

- No se pegó información real de clientes ni credenciales en ninguna herramienta.
- Nada de lo que produjo una herramienta se entregó sin ejecutarlo o sin leerlo.
- Si una cifra no salió de una medición mía, el documento lo dice («aproximado», «supuesto»).
