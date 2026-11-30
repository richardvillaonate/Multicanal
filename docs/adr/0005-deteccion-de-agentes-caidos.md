# 0005 · Detectar agentes caídos en silencio con el ping de Socket.IO

**Estado:** aceptada

## Contexto
Si la red de un agente se corta sin cierre limpio (cable, Wi-Fi, suspensión del equipo), el socket no avisa. Con los valores por defecto de Socket.IO (ping cada 25 s y 20 s de espera) pueden pasar unos 45 s antes de notarlo, y durante ese tiempo el agente figura `AVAILABLE` y recibe timbres que no puede contestar.

## Decisión
Se acorta el ping del servidor: `SOCKET_PING_INTERVAL_MS=5000` y `SOCKET_PING_TIMEOUT_MS=5000`. Una consola que no responde se da por caída en unos 10 s y entra en el flujo normal de desconexión (periodo de gracia de `DISCONNECT_GRACE_MS`, después `DISCONNECTED` y sus intentos pasan a `MISSED`). No hay un segundo mecanismo: la desconexión limpia y la silenciosa convergen en el mismo código.

## Alternativas descartadas
- **Latido propio enviado por la consola cada pocos segundos.** Parecía lo natural, pero un temporizador de JavaScript en una pestaña en segundo plano se estrangula (el navegador lo limita a una vez por minuto tras unos minutos oculta), y las consolas de los agentes suelen quedar en segundo plano: habría falsos «desconectado». El ping del protocolo lo contesta el navegador por evento, no por temporizador, y no sufre eso.
- **Dejar los valores por defecto:** deja unos 45 s con timbres perdidos.

## Consecuencias
- Detección de unos 10 s más la gracia (5 s por defecto), frente a unos 50 s antes.
- Un ping cada 5 s por consola: 200 por segundo con 1.000 agentes conectados, un costo despreciable.
- Un corte real de más de ~10 s hace perder los timbres de ese momento; al volver, la consola se reconecta sola y recupera el estado desde el servidor.
- Se prueba en [`disconnect.spec.ts`](../../backend/test/disconnect.spec.ts) pausando la lectura del socket del cliente (no contesta pings ni avisa que se va).
