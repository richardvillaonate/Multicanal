# Guion de demostración (unos 10 minutos)

Sirve para mostrar el sistema en vivo o para grabar un video corto. Todo sale del panel: no hace falta ninguna terminal salvo para las pruebas.

## Preparación (1 min)

1. `docker compose up --build -d` y `bash scripts/verificar.sh`.
2. Entra como administrador en http://localhost:4200/admin/login (`admin` / `admin123`).
3. En **Agentes** pulsa **Generar 100 agentes** (o crea 3 a mano con la misma campaña y producto).
4. Abre **tres pestañas** de agente (http://localhost:4200/agente/login, un agente por pestaña; la sesión es por pestaña) y deja a los tres **Disponibles**.

## 1. Asignación única: la carrera (2 min)

1. Panel → **Monitoreo** → bloque **Escenarios de la prueba** → elige 3 agentes → **Carrera: aceptan a la vez**.
2. Se ve: ganó uno solo y los otros dos recibieron «ya fue tomada». En las pestañas de agente, a uno le queda la llamada y a los otros les aparece el aviso.
3. Clic en la fila de la llamada: la **línea de tiempo** muestra `Distribución iniciada`, `Agente notificado` y `Llamada asignada` con su hora en milisegundos.
4. Repite con 10 agentes. Mensaje clave: *la garantía la da una sentencia SQL condicionada en PostgreSQL, no el navegador* ([ADR 0001](adr/0001-asignacion-unica-en-postgres.md)).

## 2. Webhook duplicado (1 min)

**Simular llamada** y después **Reenviar el mismo evento**: el sistema responde que es un duplicado y no crea otra llamada ni vuelve a sonar.

## 3. Desconexión de un agente (2 min)

1. **Simular llamada**; en una pestaña de agente pulsa **Simular corte** antes de aceptar. A los ~5 s el agente pasa a *Desconectado* y su intento queda perdido; la llamada sigue sonando para los demás.
2. Otra llamada: acepta con un agente y **Simular corte** justo después: la llamada sigue siendo suya; al terminar queda *Desconectado* en lugar de *Disponible*.
3. Caída en silencio (sin cierre limpio): se demuestra con la prueba automática `disconnect.spec.ts` ([ADR 0005](adr/0005-deteccion-de-agentes-caidos.md)).

## 4. Latencia distinta por agente (1 min)

En la tarjeta de un agente cambia **Latencia** a 800 ms y simula una llamada. El agente lento recibe el timbre más tarde y su **Aviso** (promedio de confirmación) lo refleja; el panel muestra el promedio y el p95.

## 5. Ningún agente disponible (1 min)

Deja a todos *Ocupados* y **Simular llamada**: queda **En cola**. Pon a un agente *Disponible* y le suena de inmediato. Si nadie se libera en 30 s termina como *Sin agentes*.

## 5 bis. Devolución de llamada (1 min)

Con todos los agentes *Ocupados*, **Simular llamada** y espera 30 s (o cuelga la llamada desde la tabla): el prospecto no se pierde, queda en **Devoluciones de llamada** como «Por devolver». En la consola de un agente aparece en **Devoluciones**: pulsa **Tomar** y después elige un **Resultado**. Si vuelves a simular una llamada con el mismo número antes de que la tomen, la devolución se cierra sola como «Volvió a llamar» ([ADR 0006](adr/0006-devolucion-de-llamada.md)).

## 6. Alta concurrencia (1 min)

**Ráfaga de 500**: el panel muestra cuántas llamadas por segundo entraron, la latencia p50/p95/p99 de cada petición y en qué estado quedaron. La versión con 100 agentes y 1.500 aceptaciones simultáneas es `make load` ([resultados](ARQUITECTURA.md#alta-concurrencia-escenario-2)).

## 7. Las pruebas (2 min)

`make test`: 21 archivos y 384 pruebas, todas verdes. Menciona que las pruebas de concurrencia se repiten por rondas y comprueban el estado final en la base de datos.

---

> **Video:** este guion está pensado para grabarse de corrido. Para añadirlo al README, grábalo (por ejemplo con OBS o `peek`), guárdalo como `docs/img/demo.gif` o `docs/img/demo.mp4` y enlázalo.
