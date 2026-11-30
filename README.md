# Multicanal

Un sistema para repartir llamadas entre agentes, en vivo.

Entra una llamada, **suena al mismo tiempo a todos los agentes que pueden atenderla**, el primero que contesta se la queda y a los demás se les avisa al instante. Todo se ve en un panel.

Además tiene una asistente con inteligencia artificial, **Leia**, que puede contestar llamadas con voz, y personas que llaman desde el navegador usando el micrófono. Leia funciona **en tu propio equipo**: nada se envía a internet.

## Qué puedes hacer

| Quién | Qué hace |
|---|---|
| **Administrador** | Ve las llamadas en vivo, crea agentes, campañas, productos y llamantes, configura a Leia y le carga información para que responda. |
| **Agente** | Recibe llamadas (con timbre), las acepta o rechaza y habla con la persona usando el micrófono. |
| **Llamante** | Marca una llamada desde su navegador y habla con un agente o con Leia. |
| **Leia (IA)** | Contesta con voz usando la información que le cargues. Si la persona pide hablar con alguien, **la llamada vuelve a sonar a los agentes**. |

---

## Levantarlo en 10 minutos

### Antes de empezar

- **Docker** instalado y encendido ([cómo instalarlo](https://docs.docker.com/get-docker/)). Es lo único obligatorio.
- *(Opcional)* `make`: solo da atajos más cortos. **No lo necesitas**: cada comando de esta guía tiene su versión completa.
- Conexión a internet (la primera vez se descargan cosas).
- Espacio libre: unos **5 GB** sin la IA, unos **25 GB** con la IA.
- Memoria: **8 GB** sin la IA; **16 GB** si vas a usar a Leia.

### Paso 1 · Entra a la carpeta (1 min)

```bash
cd Multicanal
```

### Paso 2 · Enciende el sistema (1 a 5 min la primera vez)

```bash
docker compose up --build -d
```

*(Atajo con `make`: `make up`.)*

La primera vez Docker descarga y arma todo, por eso tarda (en nuestra prueba desde cero, armar el sistema tomó menos de un minuto, sin contar la descarga de las imágenes base, que depende de tu internet). Las siguientes veces son segundos.

### Paso 3 · Comprueba que todo esté bien (10 segundos)

```bash
bash scripts/verificar.sh
```

*(Atajo con `make`: `make verificar`. En Windows, ejecútalo desde WSL o Git Bash.)*

Verás una lista con ✔ y ✘. Si algo falla, **te dice qué hacer**. Cuando termina con **«Todo listo»**, ya puedes usarlo.

### Paso 4 · Entra al panel (1 min)

Abre http://localhost:4200/admin/login con el usuario **`admin`** y la contraseña **`admin123`**.

### Paso 5 · Crea tu primer agente (1 min)

En el menú **Agentes** pulsa **Nuevo agente** (o **Generar 100 agentes** si quieres muchos de golpe). Marca al menos una campaña y un producto. Si usas «Generar 100 agentes», todos tienen la contraseña `123456`.

### Paso 6 · Haz tu primera llamada de prueba (2 min)

1. Abre otra pestaña en http://localhost:4200/agente/login y entra con ese agente. Queda **Disponible**.
2. Vuelve al panel, entra a **Monitoreo** y pulsa **Simular llamada**.
3. En la pestaña del agente **suena la llamada**. Pulsa **Aceptar**. Listo.

Si abres dos agentes y aceptas casi al mismo tiempo, solo uno se queda con la llamada: es lo que hace especial al sistema.

> **Ya tienes el sistema funcionando.** Lo que sigue es opcional.

---

## Encender a Leia (la IA)

Es opcional y **es la parte lenta**: la primera vez hay que descargar los modelos de inteligencia artificial.

| Qué se descarga | Para qué sirve | Espacio |
|---|---|---|
| Ollama + modelo `gemma3:4b` | Que Leia entienda y escriba las respuestas | ≈ 12 GB |
| Kokoro | Que Leia hable con voz | ≈ 5 GB |
| Whisper | Que el sistema entienda el micrófono | ≈ 3,5 GB |

> ⏳ **Esta parte tarda bastante y depende de tu internet.** En nuestra prueba desde cero, los dos modelos (≈ 4 GB) tardaron **unos 14 minutos** con una conexión de 1 a 6 MB por segundo. Las imágenes de la IA (≈ 16 GB) ya estaban descargadas en esa prueba, así que su tiempo **no está medido**: calcula que con una conexión lenta todo puede pasar de la hora, y con una rápida, unos 10 a 20 minutos. Solo pasa la primera vez: después todo queda guardado.

**Las descargas son automáticas**: al levantar la IA por primera vez, el sistema baja solo los dos modelos. No tienes que hacer nada más que esperar. Mientras tanto puedes seguir usando el sistema normal.

**1. Enciende la IA en los ajustes.** Copia el archivo de ajustes (si todavía no existe `.env`) y cambia dos líneas:

```bash
cp .env.example .env        # solo si todavía no existe .env
```

Abre `.env` y deja así estas dos líneas (la segunda trae un `#` delante: quítalo):

```
AI_ENABLED=true
COMPOSE_PROFILES=ai
```

**2. Levanta todo** (con la IA incluida):

```bash
docker compose up --build -d
```

*(Si prefieres no tocar `COMPOSE_PROFILES`, usa `docker compose --profile ai up -d`. Atajo: `make ia-up`.)*

**3. Espera a que termine la descarga.** Para ver el avance:

```bash
docker compose logs -f ollama-init whisper-init
```

Cuando veas «success» (texto) y «downloaded» (voz), terminó. Puedes salir del seguimiento con `Ctrl + C`. `bash scripts/verificar.sh` también te dice si la descarga sigue en curso. Si se corta el internet, vuelve a ejecutar el paso 2: la descarga se reintenta.

**4. Activa a Leia en el panel.** Menú **Agente IA** → **Configuración** → activa **«Activada»** → **Guardar ajustes**.

**5. Comprueba de verdad que funciona** (tarda cerca de un minuto):

```bash
bash scripts/verificar.sh --profundo
```

*(Atajo: `make verificar-profundo`.)* Hace pruebas reales: Leia escribe una respuesta, genera una voz y entiende lo que esa voz dijo.

**6. Dale información a Leia.** Menú **Agente IA** → **Conocimiento** → **Nuevo documento**. Pega precios, coberturas, preguntas frecuentes… Leia **solo responde con lo que tú le cargas**. Si no sabe algo, lo dice y ofrece pasar con un agente.

> Cuando no la uses, apágala para liberar memoria (los modelos descargados se conservan): `docker compose --profile ai stop ollama kokoro whisper` *(atajo: `make ia-down`)*.

---

## Cómo probar cada cosa

### Una llamada con Leia, usando el micrófono

1. En el panel, menú **Llamantes** → **Nuevo llamante** (usuario y contraseña).
2. En otra pestaña entra a http://localhost:4200/llamante/login con ese llamante.
3. Elige campaña y producto y pulsa **Llamar a Leia**.
4. Pulsa el micrófono, habla (el navegador te pide permiso) y espera su respuesta. También puedes escribir.

### Pasar de Leia a un agente

1. Deja abierta la consola de uno o varios agentes (estado **Disponible**).
2. Durante la llamada con Leia di o escribe **«quiero hablar con un agente»**. También funciona el botón **Hablar con un agente**.
3. La llamada **vuelve a sonar a todos los agentes**. El primero que acepta se queda con ella y hablan en vivo con el micrófono. El agente ve lo que la persona habló antes con Leia.

Si todos los agentes están ocupados, la llamada espera en una fila (hasta 30 segundos). Si no hay ningún agente conectado, Leia lo dice y sigue atendiendo.

### Llamar a un agente (sin Leia)

Como llamante pulsa **Llamar a un agente**. Cuando un agente acepta, se conecta el audio y hablan.

### Otras pruebas del panel

- **Carrera** (Monitoreo → *Escenarios de la prueba*): entra una llamada y 2, 3, 5 o 10 agentes la aceptan en el mismo instante, desde el servidor. Gana uno solo y el panel muestra la respuesta de cada uno.
- **Ráfaga de 50 o de 500 llamadas** al mismo tiempo, con llamadas por segundo y latencia p50/p95/p99.
- **Latencia por agente**: en la tarjeta de cada agente, el timbre se le entrega 200, 800 o 2.000 ms más tarde; su «Aviso» lo refleja.
- **Simular corte** (en la consola del agente): se corta su conexión hasta pulsar «Reconectar», antes o después de aceptar.
- **Cuelga el prospecto** mientras suena.
- **Reenviar el mismo evento**: el sistema detecta que es repetido y no crea otra llamada.
- Cierra la consola de un agente mientras suena: tiene 5 segundos para volver sin perder la llamada.
- Deja a todos los agentes ocupados y simula una llamada: queda **En cola** y le suena al primero que se libere.

---

## Direcciones y usuarios

| Quién | Dirección | Usuario |
|---|---|---|
| Administrador | http://localhost:4200/admin/login | `admin` / `admin123` |
| Agente | http://localhost:4200/agente/login | el que le pongas al crearlo |
| Llamante | http://localhost:4200/llamante/login | el que le pongas al crearlo |

El usuario y la clave del administrador se cambian en el archivo `.env` (`ADMIN_USER` y `ADMIN_PASSWORD`).

> El micrófono solo funciona entrando por `http://localhost` (o con https). Si abres la página desde otra dirección, el navegador lo bloquea.

---

## Comandos útiles

Cada fila tiene el comando completo (funciona con solo Docker) y su atajo con `make`, si lo tienes instalado.

| Qué hace | Comando completo | Atajo |
|---|---|---|
| Enciende todo (la información se conserva) | `docker compose up --build -d` | `make up` |
| Apaga todo **sin borrar nada** | `docker compose stop` | `make stop` |
| Revisa que todo esté bien | `bash scripts/verificar.sh` | `make verificar` |
| Lo mismo y prueba la IA de verdad | `bash scripts/verificar.sh --profundo` | `make verificar-profundo` |
| Enciende la IA (Leia) y descarga sus modelos si faltan | `docker compose --profile ai up -d` | `make ia-up` |
| Apaga la IA | `docker compose --profile ai stop ollama kokoro whisper` | `make ia-down` |
| Muestra lo que pasa en el servidor | `docker compose logs -f backend` | `make logs` |
| Demostración: varios agentes aceptan **la misma llamada a la vez** y solo uno gana | `cd backend && node scripts/race.mjs` | `make carrera` |
| Corre las pruebas automáticas (no tocan tus datos) | `docker compose -f docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from tests` | `make test` |
| **Borra todos los datos** | `docker compose down -v` | `make reset` (pide escribir BORRAR) |

Copias de seguridad:

```bash
# guardar
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' > copia.sql
# recuperar (reemplaza los datos actuales)
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < copia.sql && docker compose restart backend
```

*(Atajos: `make backup` y `make restore FILE=copia.sql`.)*

### Dónde se guardan tus datos

Lo que creas (agentes, campañas, llamadas, conversaciones con Leia…) queda guardado y **se conserva** al apagar, reiniciar el equipo o reconstruir. **Solo se borra** con `docker compose down -v` (`make reset`). Los modelos de IA descargados también se conservan.

---

## Si algo no funciona

Primero ejecuta **`bash scripts/verificar.sh`**: casi siempre te dice qué falta. Los casos más comunes:

| Qué ves | Qué hacer |
|---|---|
| La página dice «Sin conexión» o no carga datos | `docker compose restart frontend` y recarga la página. |
| «Docker no está encendido» | Abre Docker Desktop (o `sudo systemctl start docker` en Linux). |
| Un puerto ya está ocupado (4200, 3000, 5433 o 6380) | Cambia `FRONTEND_PORT`, `BACKEND_PORT`, `POSTGRES_PORT` o `REDIS_PORT` en `.env` y ejecuta `docker compose up -d`. |
| A un agente no le suena la llamada | Debe estar **Disponible**, con su consola abierta, y atender esa campaña y ese producto. |
| No se oye el timbre | Haz un clic en la pestaña del agente (el navegador bloquea el sonido hasta que interactúas). |
| El micrófono no funciona | Permite el micrófono en el candado de la barra de direcciones y entra por `http://localhost`. |
| Leia responde «no tengo esa información» | Cárgale documentos en **Agente IA → Conocimiento**. |
| Leia tarda mucho | Es normal sin tarjeta gráfica: una respuesta tarda entre 15 y 30 segundos. |
| La IA dice que falta un modelo | La descarga es automática: mira `docker compose logs ollama-init whisper-init`. Si falló por internet, ejecuta otra vez `docker compose up -d`. |

---

## Qué incluye y qué no

**Incluye y está probado**

- Reparto de llamadas a todos los agentes a la vez, con **un solo ganador garantizado**, cola de espera y avisos en vivo.
- Panel con indicadores, gestión de agentes, campañas, productos, llamantes y proveedores telefónicos.
- Timbre en la consola del agente, y datos que se conservan.
- Los 6 escenarios obligatorios de la prueba (dos agentes a la vez, desconexiones, avisos repetidos, sin agentes…).
- Leia con voz, base de conocimiento propia, micrófono y paso a un agente humano.
- 384 pruebas automáticas y un comando de revisión (`bash scripts/verificar.sh`).
- **Pruebas que se auditan a sí mismas**: `make mutacion` rompe a propósito la asignación única y comprueba que las pruebas fallan, y `make test-repetir` repite la suite completa con bases nuevas ([detalle](docs/PRUEBAS.md)).
- **Simulador en el panel** (carrera, ráfaga de 50/500, latencia por agente, corte de conexión) y **métricas** de operación: p95/p99, aceptación por agente, duplicados, llamadas facturables y `/api/metrics` para Prometheus.
- **Devolución de llamada**: una llamada que se pierde (sin agentes, sin respuesta o si el prospecto cuelga esperando) deja una tarea que un agente de esa campaña toma, resuelve o suelta; si el prospecto vuelve a llamar, se cierra sola. Es el puente con el número de devolución del Reto 1 ([ADR 0006](docs/adr/0006-devolucion-de-llamada.md)).
- Detección de agentes caídos en silencio (unos 10 s), arranque seguro en producción (`APP_ENV=production`), CORS por lista y límite de peticiones.

**Todavía no incluye** (propuesto, no implementado)

- **Prioridad de timbrado al agente dueño de una devolución** cuando el prospecto vuelve a llamar, y SMS de aviso (necesita consentimiento verificado y un proveedor real): son propuestas del Reto 1 ([ADR 0006](docs/adr/0006-devolucion-de-llamada.md)).
- **Reglas de negocio de Ecomfy en la elegibilidad**: licencia del agente por estado del prospecto, saldo y tope diario. Hoy un agente es elegible solo por estar disponible y atender la campaña y el producto.
- **Tiempo de descanso** (*wrap-up*) tras cada llamada: el agente queda disponible al instante.
- **Probado con Twilio o Telnyx reales**: hoy solo contra simulaciones de sus servicios.
- **Llamadas telefónicas reales con Leia**: funciona con llamadas simuladas y desde el navegador.
- **Audio entre llamante y agente sin servidores intermedios**: funciona en el mismo equipo o en la misma red local, y puede no conectar entre redes distintas.
- **Pruebas del frontend** (unitarias o de extremo a extremo): todas las pruebas automáticas son del backend; la interfaz no tiene ninguna.
- **Operación**: migraciones versionadas, alta disponibilidad de PostgreSQL y Redis, histogramas y alertas, y una prueba de carga con varias instancias detrás de un balanceador ([lista completa](docs/ARQUITECTURA.md#mejoras-para-llevarlo-a-producción)).
- **Video de la demostración**: hay un [guion](docs/DEMO.md) para grabarlo.
- Leia tarda unos segundos en responder (corre sin tarjeta gráfica) y, como todo modelo pequeño, puede equivocarse: por eso lo importante (cifras, pasar a un agente) lo decide el sistema y no el modelo.

---

## Más información

| Documento | Para qué sirve |
|---|---|
| [docs/AGENTE_IA.md](docs/AGENTE_IA.md) | Cómo funciona Leia, qué se probó y sus límites. |
| [docs/PRUEBAS.md](docs/PRUEBAS.md) | Las pruebas automáticas y qué comprueba cada una. |
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Detalle técnico: cómo se garantiza un solo ganador, métricas y decisiones. |
| [docs/reto1/](docs/reto1/ESTRATEGIA_CONTACTABILIDAD.md) | Reto 1: la estrategia para que más prospectos contesten (también en [Word](docs/reto1/Reto%201%20-%20Estrategia%20de%20contactabilidad.docx)). |
| [docs/DEFENSA.md](docs/DEFENSA.md) | Preparación de la defensa técnica: estructura y respuestas a las preguntas difíciles. |
| [docs/DEMO.md](docs/DEMO.md) | Guion de demostración de 10 minutos, paso a paso. |
| [docs/adr/](docs/adr/README.md) | Las decisiones de arquitectura más importantes, una por documento. |
| [docs/AI-USAGE.md](docs/AI-USAGE.md) | Qué herramientas de IA se usaron para desarrollar y para qué. |
| [docs/INTEGRACION_PROVEEDORES.md](docs/INTEGRACION_PROVEEDORES.md) y [docs/CAMBIO_DE_PROVEEDOR.md](docs/CAMBIO_DE_PROVEEDOR.md) | Conectar y cambiar de proveedor telefónico (Twilio, Telnyx). |

Prueba de carga (500 llamadas a la vez): `make load` (o `cd backend && node scripts/load.mjs`). Crea datos de prueba, así que pide confirmación; mejor hacerla en un entorno de pruebas.

### Carpetas

```
backend/    el servidor (NestJS): reparto de llamadas, agentes, IA, llamantes
frontend/   las pantallas (Angular): panel, consola del agente, pantalla del llamante
scripts/    la revisión del sistema (verificar.sh)
docs/       documentación
docker-compose.yml        el sistema completo
docker-compose.test.yml   el entorno de pruebas
```
