# Registros de decisiones de arquitectura (ADR)

Cada ADR explica **una** decisión: el contexto, lo que se decidió, las alternativas descartadas y lo que cuesta. El detalle técnico completo está en [ARQUITECTURA.md](../ARQUITECTURA.md); estos registros son el resumen defendible.

| # | Decisión | Estado |
|---|---|---|
| [0001](0001-asignacion-unica-en-postgres.md) | La asignación única la decide PostgreSQL, no Redis ni el frontend | Aceptada |
| [0002](0002-ciclo-de-vida-y-tiempos.md) | Ciclo de vida de la llamada y sus tiempos | Aceptada |
| [0003](0003-puerto-del-proveedor-telefonico.md) | El motor no conoce al proveedor: puerto y adaptadores | Aceptada |
| [0004](0004-cola-de-espera-sin-agentes.md) | Sin agentes disponibles: cola de espera de 30 s | Aceptada |
| [0005](0005-deteccion-de-agentes-caidos.md) | Detectar agentes caídos en silencio con el ping de Socket.IO | Aceptada |
| [0006](0006-devolucion-de-llamada.md) | Devolución de llamada: una tarea aparte, no un estado más de la llamada | Aceptada |
