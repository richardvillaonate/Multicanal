# Preparación de la defensa técnica (30 a 40 minutos)

Guía para ensayar. Cada respuesta apunta al código o al documento donde se comprueba: la regla es no afirmar nada que no se pueda enseñar.

## Estructura sugerida

| Min | Qué se muestra | Dónde |
|---|---|---|
| 0–8 | **Reto 1**: embudo de la llamada, qué controla Ecomfy / el agente / terceros, el producto, el puente con el Reto 2 y la pregunta del 30 % con su número de partida | [reto1/](reto1/ESTRATEGIA_CONTACTABILIDAD.md) |
| 8–13 | **Arquitectura**: por qué PostgreSQL decide y Redis avisa, el puerto del proveedor | [ARQUITECTURA.md](ARQUITECTURA.md), [ADR 0001](adr/0001-asignacion-unica-en-postgres.md), [ADR 0003](adr/0003-puerto-del-proveedor-telefonico.md) |
| 13–25 | **Demo en vivo** | [DEMO.md](DEMO.md) |
| 25–30 | **Las pruebas**: `make test`, la prueba de mutación y la repetición | [PRUEBAS.md](PRUEBAS.md) |
| 30–40 | Camino a producción, lo que no se hizo y por qué, preguntas | más abajo |

## Preguntas difíciles y respuestas

**¿Cómo garantizas que solo un agente gana la llamada?**
Con una actualización condicionada en PostgreSQL (`UPDATE calls … WHERE status = 'RINGING'`) dentro de una transacción corta. Las demás transacciones esperan el bloqueo de esa fila, la reevalúan y afectan 0 filas. Hay **tres capas independientes**: el `UPDATE` de la llamada, el `UPDATE` del intento del agente y el índice único `one_winner_per_call`. Lo enseñas con `make carrera` o el botón «Carrera» del panel. ([ADR 0001](adr/0001-asignacion-unica-en-postgres.md))

**¿Cómo sabes que tus pruebas no pasan por suerte?**
Hay una prueba de mutación (`make mutacion`) que rompe a propósito esas capas y comprueba que las pruebas fallan. Resultado, que conviene contar tal cual: quitar **una sola** capa no rompe nada, porque las otras dos la cubren (es redundancia, no un hueco); quitar dos o las tres sí hace fallar las pruebas, igual que quitar la condición `AVAILABLE` del agente. Además, `make test-repetir` repite la suite completa con bases nuevas ([resultados](PRUEBAS.md#estabilidad)).

**¿Por qué no un lock distribuido en Redis?**
Deja dos fuentes de verdad (Redis y Postgres). Si el proceso muere entre ganar el lock y escribir en la base, queda una llamada trabada o dos ganadores. Con un `UPDATE` condicionado, el ganador y su registro son una sola operación atómica. Redis se usa solo para frenar webhooks repetidos y repartir emisiones entre instancias; si cae, el sistema sigue siendo correcto, solo más lento.

**¿Qué pasa si la API se cae justo después del COMMIT de la asignación y antes de avisar por WebSocket?**
El estado ya está en la base. Al reconectar, la consola vuelve a leer del servidor lo que suena y su llamada en curso (`sync()` en la consola del agente). Lo que **no** hay es un *outbox* que reintente el aviso perdido: es la mejora 8 de [ARQUITECTURA.md](ARQUITECTURA.md#mejoras-para-llevarlo-a-producción).

**¿Cómo escalas a 10 instancias?**
El backend no guarda estado en memoria que decida nada: asignaciones y timbrados viven en la base, y los vencimientos son `UPDATE`s condicionados (solo una instancia procesa cada uno). Socket.IO usa el adaptador de Redis. Hay una prueba con **dos** instancias sobre la misma base ([`multi-instance.spec.ts`](../backend/test/multi-instance.spec.ts)). Lo que **no** se hizo es una prueba de carga con varias instancias detrás de un balanceador.

**¿Qué pasa si un agente pierde la conexión justo después de aceptar?**
La llamada sigue siendo suya: la asignación está confirmada y la llamada real viaja por el proveedor, no por el WebSocket. Queda `BUSY` y, al terminar, `DISCONNECTED` en lugar de `AVAILABLE`. Antes de aceptar, su intento pasa a `MISSED` y la llamada sigue para los demás. Hay un periodo de gracia de 5 s para recargas, y una caída en silencio se detecta en unos 10 s ([ADR 0005](adr/0005-deteccion-de-agentes-caidos.md)).

**¿Y si el prospecto cuelga justo cuando un agente acepta?**
Gana uno de los dos y el resultado es siempre coherente: o la llamada queda abandonada y nadie la tiene, o un agente la acepta y se completa con un solo ganador. Probado con 30 rondas de 3 agentes ([`concurrency.spec.ts`](../backend/test/concurrency.spec.ts)).

**¿Cómo mides la latencia y dónde tomas las marcas?**
Todas con el reloj de Postgres (`clock_timestamp()`), así no hay desfases entre servidores: T0 entrada, T1 inicio de timbrado, T2 aviso emitido, T2' confirmación del navegador, T3 asignación, T4 fin. La confirmación T2' incluye el viaje de vuelta; no aísla la latencia de solo ida (se dice como límite). Se puede inyectar latencia por agente desde el panel. ([ARQUITECTURA.md](ARQUITECTURA.md#latencia-escenario-4))

**Dame los números de las 500 llamadas.**
Salen de `make load`, con la tabla y el contexto en [ARQUITECTURA.md](ARQUITECTURA.md#alta-concurrencia-escenario-2). Son de **una sola máquina** (generador, Postgres, Redis y backend juntos, pool de 20 conexiones): son números de laboratorio. La latencia de ~1 s con 500 a la vez es cola de espera por el pool de conexiones, no lo que cuesta una llamada (unos 9 ms sola). El «tiempo promedio de asignación» del panel después de esa prueba no es del sistema: lo domina el guion, que primero deja entrar todas las llamadas y después hace aceptar.

**¿Por qué el agente no tiene tiempo de descanso?**
El enunciado no lo pide; es un supuesto documentado ([ADR 0002](adr/0002-ciclo-de-vida-y-tiempos.md)). Lo configurable sería una mejora.

**¿Qué pasa si no hay ningún agente disponible?**
La llamada espera en cola hasta 30 s y se ofrece al primer agente elegible que se libere. Si vence, **no se pierde el prospecto**: queda una tarea de devolución que un agente toma, resuelve o suelta, y si el prospecto vuelve a llamar antes, se cierra sola ([ADR 0004](adr/0004-cola-de-espera-sin-agentes.md), [ADR 0006](adr/0006-devolucion-de-llamada.md)).

**¿Cómo se conecta esto con Twilio o Telnyx?**
Con dos contratos propios: un adaptador de entrada por proveedor (verifica la firma, traduce el webhook) y el puerto de salida `TelephonyProvider`. Los proveedores son datos en la base, con credenciales cifradas, y se cambian en caliente. Lo que **no** se hizo es probarlo con cuentas reales: hoy está probado contra una API falsa que imita sus endpoints documentados.

**¿Qué usaste de IA?**
[AI-USAGE.md](AI-USAGE.md): qué herramientas, para qué, y qué verifiqué yo. Todo cambio se comprueba con la suite contra PostgreSQL y Redis reales.

**¿Qué no hiciste y por qué?**
Lo declara el [README](../README.md#qué-incluye-y-qué-no): reglas de negocio de Ecomfy en la elegibilidad (licencia por estado, saldo, tope diario), prioridad de timbrado al agente dueño de una devolución, SMS de aviso, pruebas del frontend, proveedor real y una prueba de carga con varias instancias. Se dejó fuera lo que el enunciado no pide y lo que exige consentimiento o un proveedor real.

**El repositorio tiene pocos commits al inicio, ¿por qué?**
El primer commit llegó con el sistema ya construido; el historial desde ahí muestra el avance (seguridad, simulador, métricas, devoluciones, pruebas). No se reconstruyó un historial que no existió.

## Defender el Reto 1

- **Número de partida del 30 %:** contacto efectivo a 72 horas = leads con una conversación de al menos 60 s en 72 h ÷ leads entregados que se pueden contactar, medido 2 semanas en un grupo piloto de agentes que llaman a través de Ecomfy. El 30 % es relativo: si hoy fuera 25 %, la meta sería 32,5 %. No se promete el resultado; se promete saber en seis semanas qué palanca lo mueve.
- **Qué controla Ecomfy / qué depende del agente / qué depende de terceros:** tabla en la sección «Qué puede hacer Ecomfy y qué no».
- **Costos:** son órdenes de magnitud sin fecha de consulta ni cotización; dilo así antes de que lo pregunten.
- **Regulación:** TCPA, listas de «no llamar» y horarios; el documento aclara que no es asesoría legal y que un abogado debe validarla.
- **Puente con el Reto 2:** el número de devolución es un número publicado más y su llamada entra por el mismo motor; la devolución de llamada y el cierre automático ya están implementados y probados.

## Antes de entrar

1. `docker compose up --build -d` y `bash scripts/verificar.sh`.
2. Ensayar [DEMO.md](DEMO.md) con cronómetro (10 minutos).
3. `make test` y `make mutacion` ya corridos una vez ese día (`make mutacion` reconstruye la imagen de pruebas cinco veces; déjale tiempo).
4. Tener abiertas tres pestañas de agente y el panel.
5. No prometer nada que no esté en el README como «incluye».
