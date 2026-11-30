# Integración con proveedores telefónicos

> **Documento técnico** para quien conecte un proveedor telefónico. Si solo quieres usar el sistema, empieza por el [README](../README.md).

Cómo está separada la lógica de negocio de Ecomfy del proveedor de telefonía, cómo se gestionan los proveedores desde el
administrador, qué está probado y qué falta para operar con uno real. Para el procedimiento de uso, mira
[CAMBIO_DE_PROVEEDOR.md](CAMBIO_DE_PROVEEDOR.md). Para el resto del sistema, [ARQUITECTURA.md](ARQUITECTURA.md).

## En una frase

El **núcleo** (reglas de distribución, estados, asignación única, cola, base de datos y panel) no conoce a ningún proveedor.
Habla con el exterior por dos contratos propios, uno de **entrada** y otro de **salida**. Los proveedores se **crean, editan
y activan desde el administrador**, con las credenciales cifradas en la base de datos, y el cambio de proveedor surte efecto
**en caliente**. Hay tres tipos creados (simulado, Twilio y Telnyx). Sumar un tipo nuevo es escribir su definición y
registrarla; el núcleo, la base de datos, las pruebas de concurrencia y el panel no se tocan.

```mermaid
flowchart LR
    subgraph ADM["ADMINISTRADOR · /admin/proveedores"]
        UI["crear · editar · probar<br/>activar · eliminar"]
    end

    subgraph EXT["Proveedor telefónico"]
        TW["Twilio / Telnyx / otro"]
    end

    subgraph IN["ENTRADA · ProviderWebhookAdapter"]
        AD["/api/webhooks/‹identificador›/voice<br/>verifica la firma con las credenciales<br/>de ESE proveedor · traduce · responde"]
        NR["NumberRoutingService<br/>número marcado → campaña y producto"]
    end

    subgraph CORE["NÚCLEO de Ecomfy (no importa nada de un proveedor)"]
        CS["CallsService.inbound<br/>idempotente por providerCallId"]
        DS["DistributionService<br/>cola · timbrado · asignación única"]
        DB[("PostgreSQL")]
    end

    subgraph OUT["SALIDA · TelephonyProvider"]
        DT["DynamicTelephony<br/>delega en el proveedor ACTIVO"]
        TP["answer · ring · cancelRing<br/>bridge · hangup"]
    end

    PS["ProvidersService<br/>proveedores en BD · credenciales cifradas<br/>caché + aviso por Redis"]

    UI -- "API REST (solo admin)" --> PS
    PS <--> DB
    TW -- "webhook" --> AD
    AD --> NR --> CS --> DS --> DB
    DS -- "órdenes de negocio" --> DT --> TP
    TP -- "API del proveedor" --> TW
    PS -. "adaptadores ya construidos" .-> AD
    PS -. "adaptador del activo" .-> DT
```

La regla que lo mantiene así: **el núcleo no importa nada de `providers/` ni de `integrations/`**. Solo conoce los dos contratos
de abajo.

## Tipos y proveedores

| | Qué es | Dónde vive |
|---|---|---|
| **Tipo** (`ProviderType`) | Código: sus campos de configuración, cómo crear sus adaptadores y cómo probar las credenciales | `backend/src/providers/<tipo>/` y [`provider-type.registry.ts`](../backend/src/providers/provider-type.registry.ts) |
| **Proveedor** | Una instancia de un tipo, con nombre, identificador, configuración y credenciales (puede haber varias del mismo tipo) | Tabla `telephony_providers` |
| **Activo** | El proveedor con el que se atiende ahora. Exactamente uno, garantizado por un índice único parcial | Columna `active` |

Los tipos, con sus campos:

| Tipo | Campos | Webhooks | Salida |
|---|---|---|---|
| `simulated` | — | No tiene: las llamadas entran por el panel | Solo deja registro en el log |
| `twilio` | URL pública · Account SID · **Auth Token** (secreto) · URL base de la API (avanzado) | Formulario, firma `X-Twilio-Signature` (HMAC-SHA1 de URL + parámetros), responde TwiML | REST de llamadas: `bridge` redirige la llamada viva con un `<Dial>` al teléfono del agente; `hangup` con `Status=completed` |
| `telnyx` | URL pública · **API Key** (secreto) · Clave pública de webhooks · URL base · tolerancia (avanzados) | JSON a una sola URL, firma Ed25519 (`telnyx-signature-ed25519` + `telnyx-timestamp`), tolerancia de 5 min | Call Control v2: `answer`, `transfer` al teléfono del agente y `hangup` |

## Los dos contratos

**Entrada** — [`webhook-adapter.port.ts`](../backend/src/integrations/webhook-adapter.port.ts). Un adaptador por tipo, que se
construye con la configuración de **ese** proveedor y traduce *sus* webhooks a *nuestros* eventos:

```ts
interface ProviderWebhookAdapter {
  verify(req): boolean;                          // ¿viene de verdad del proveedor? (firma)
  parseVoice(body): InboundEvent | null;         // llamada entrante  → { providerCallId, from, to }
  parseStatus(body): EndedEvent | null;          // fin de llamada    → { providerCallId }
  replyVoice(outcome): ProviderReply;            // lo que el proveedor espera de respuesta (TwiML, JSON…)
  replyStatus(): ProviderReply;
}
```

**Salida** — [`telephony.port.ts`](../backend/src/telephony/telephony.port.ts). Lo único que el negocio le pide al proveedor:

```ts
abstract class TelephonyProvider {
  answer(id)       // contestar la llamada entrante y mantener al prospecto en línea
  ring(req)        // hacer sonar la llamada en el agente
  cancelRing(req)  // dejar de sonar (otro ganó, venció, el prospecto colgó)
  bridge(req)      // conectar al prospecto con el agente que ganó (lleva su teléfono)
  hangup(id)       // cortar la llamada del lado del proveedor
}
```

Los eventos entran por el **mismo servicio** que usa el simulador (`CallsService.inbound`). Por eso la idempotencia, la cola,
la distribución y la asignación única son idénticas sin importar de qué proveedor venga la llamada.

## Cómo se cambia de proveedor en caliente

- El motor pide un `TelephonyProvider` y recibe [`DynamicTelephony`](../backend/src/providers/dynamic-telephony.ts), que en cada
  orden **delega en el proveedor activo en ese momento**. Cambiar de proveedor no requiere reiniciar.
- [`ProvidersService`](../backend/src/providers/providers.service.ts) mantiene en memoria los adaptadores ya construidos de cada
  proveedor (caché de 5 s). Al crear, editar, activar o eliminar, **se invalida y se avisa por Redis** a las demás instancias del
  backend, que olvidan lo que tenían. Si Redis fallara, cada instancia lo ve en menos de 5 s.
- Los webhooks llegan a `/api/webhooks/<identificador>/voice|status`. Se busca el proveedor por su identificador y **se verifica
  la firma con las credenciales de ese proveedor**. Solo atiende al **activo**: los de uno inactivo responden 404, para que no
  entren llamadas que el sistema no sabría conectar. Sin firma válida: 403.

## Cómo se guardan las credenciales

- En la base de datos, **cifradas con AES-256-GCM** (sal/IV aleatorio por valor; llave derivada de `SECRETS_KEY`, o de
  `JWT_SECRET` si no se define). Lo no secreto (URL pública, Account SID) va en claro.
- La API **nunca las devuelve**: solo `{ set: true, hint: "••••5678" }`. Al editar, un secreto vacío significa «conservar el
  que está».
- La bitácora (`provider_changes`) guarda qué campos cambiaron, nunca los valores.
- Si se cambia `SECRETS_KEY`, lo guardado deja de poder leerse: el proveedor aparece incompleto («No se pudo descifrar») hasta
  reescribirlo, en lugar de romper el sistema.

## Gestión desde el administrador (API)

Todas las rutas son **solo administrador** (sin sesión 401, un agente 403).

| Ruta | Qué hace |
|---|---|
| `GET /api/providers/types` | Tipos disponibles con sus campos (el formulario se genera a partir de esto) |
| `GET /api/providers` | Proveedores con su estado, qué les falta, URLs de webhooks y credenciales enmascaradas |
| `POST /api/providers` | Crea un proveedor (inactivo; se puede guardar incompleto) |
| `PATCH /api/providers/:id` | Edita nombre y/o configuración. No cambia tipo ni identificador. El activo no puede quedar incompleto |
| `POST /api/providers/:id/activate` | Cambia el activo. Exige que esté completo y, si hay llamadas en curso, `force: true` |
| `POST /api/providers/:id/test` | Prueba las credenciales contra la API del proveedor |
| `DELETE /api/providers/:id` | Elimina uno inactivo (no el activo ni el Simulado del sistema) |
| `GET /api/providers/changes` | Historial de cambios |
| `GET /api/integrations/status` | Resumen: activo, llamadas en curso, agentes sin teléfono (también para `make provider-check`) |

Reglas que aplica el sistema por el administrador: no se activa uno incompleto (`NOT_READY`); con llamadas en curso pide
confirmación (`CALLS_IN_PROGRESS`); dos activaciones simultáneas dejan un solo activo; el activo no se elimina ni se deja
incompleto (`ACTIVE_PROVIDER`, `WOULD_BREAK_ACTIVE`); el identificador es único (`SLUG_TAKEN`).

## Con un proveedor real

El prospecto queda **en línea esperando** mientras suena en las consolas de los agentes (esa es la notificación simultánea).
Solo cuando un agente gana, la llamada del prospecto se conecta al **teléfono de ese agente**. Por eso:

- `ring` y `cancelRing` **no hacen nada** con Twilio y Telnyx: «sonar» es la notificación de la consola, y no se marca a ningún
  teléfono hasta que hay ganador (así no se llama a N teléfonos para colgar N−1).
- `answer`: con Twilio no hace falta (el TwiML con el que respondemos al webhook ya contesta); con Telnyx es una orden REST.
- `bridge` necesita el **teléfono del agente** (campo `phone`, formato `+13055550100`). El administrador avisa cuántos faltan.
- Cuando cuelga el **prospecto**, el proveedor avisa por webhook y no se le devuelve una orden de colgar. Cuando termina el
  **agente**, sí se corta la llamada del lado del proveedor.

### Cuando el proveedor falla

Toda orden al proveedor pasa por un único punto del núcleo. Si falla (credenciales malas, proveedor caído, agente sin
teléfono…), **no se deshace la decisión de negocio**: quién ganó y cómo terminó siguen como estaban. Lo que falló queda como
evento `PROVIDER_ERROR` en esa llamada (operación y motivo), visible en su detalle.

## Qué está construido y qué no

| Pieza | Estado |
|---|---|
| Contratos de entrada y salida; tipos `simulated`, `twilio` y `telnyx` | Implementado y probado contra una API falsa ¹ |
| Gestión desde el administrador: crear, editar, activar, probar, eliminar, historial | Implementado y probado (UI y API) |
| Cambio de proveedor en caliente, también entre instancias (Redis) | Implementado y probado ² |
| Credenciales cifradas en BD, enmascaradas en la API y fuera de la bitácora | Implementado y probado |
| Enrutamiento de números a campaña/producto (`phone_numbers`) | Implementado y probado |
| Teléfono por agente; fallas del proveedor como `PROVIDER_ERROR` | Implementado y probado |
| Probado con cuentas y tráfico **reales** de Twilio o Telnyx | **No** ¹ |
| Más de un proveedor activo a la vez | **Propuesto** |
| Pantalla para administrar los números publicados | **Propuesto** |
| Varios administradores con permisos distintos y auditoría por usuario | **Propuesto** (hoy hay una sola cuenta de administrador) |

¹ **Qué significa «probado contra una API falsa».** Las pruebas levantan un servidor local que imita los endpoints documentados de
cada proveedor y comprueban lo que el sistema le envía (ruta, autenticación, cuerpo) y cómo reacciona a sus respuestas, incluidas
las fallidas. Las firmas se calculan en las pruebas de forma independiente. Eso demuestra que la integración está bien construida
y que cambia de proveedor sin tocar el núcleo, pero **no se ha contrastado contra Twilio ni Telnyx de verdad**: no se contrataron
servicios, como pide el enunciado. Antes de producción hay que ensayarlo con una cuenta de pruebas de cada uno (formato exacto de
eventos, firmas, comportamiento de la transferencia, y la ruta que usa «Probar conexión»).

² El aviso por Redis entre instancias está implementado, pero no se ha demostrado con dos instancias reales del backend (ver las
limitaciones en [ARQUITECTURA.md](ARQUITECTURA.md)); dentro de una instancia el cambio es inmediato y se prueba.

## Enrutamiento de números

La tabla `phone_numbers` dice a qué campaña y producto corresponde cada número publicado. Es independiente del proveedor (el
mismo número puede migrar de proveedor sin tocarla). Se siembran tres números de ejemplo:

| Número | Campaña | Producto |
|---|---|---|
| `+13055550001` | `AUTO-FL` | `AUTO` |
| `+17135550002` | `SALUD-TX` | `SALUD` |
| `+18005550003` | `MEDICARE-NAT` | `MEDICARE` |

Un número que no está en la tabla se rechaza: no se crea la llamada y se corta del lado del proveedor.

## Cómo incorporar un tipo de proveedor nuevo

Por ejemplo, Vonage:

1. **Escribir su definición** en `backend/src/providers/vonage/`: un `ProviderType` con
   - sus **campos** (cuáles son secretos, obligatorios o avanzados; el formulario del administrador se genera solo a partir de ellos),
   - `createTelephony(cfg)`: una clase que extienda `TelephonyProvider` (las cinco órdenes),
   - `createWebhook(cfg)`: una clase que implemente `ProviderWebhookAdapter` (firma, traducción, respuesta),
   - `test(cfg)`: cómo comprobar las credenciales.
2. **Registrarlo** en [`provider-type.registry.ts`](../backend/src/providers/provider-type.registry.ts).
3. **Escribir sus pruebas** siguiendo [`provider-switch.spec.ts`](../backend/test/provider-switch.spec.ts) (API falsa que anota
   lo que recibe) y [`providers.spec.ts`](../backend/test/providers.spec.ts) (un tipo inventado registrado desde la prueba).

Con eso aparece en «Nuevo proveedor», con su formulario, se puede probar y activar, y sus webhooks funcionan en
`/api/webhooks/<identificador>/…`. No hay un paso 4: el motor, la base de datos, el panel y las consolas no cambian.

## Pruebas

`make test`. Las de este tema:

| Archivo | Qué demuestra |
|---|---|
| [`providers-admin.spec.ts`](../backend/test/providers-admin.spec.ts) | Crear (borrador, identificador generado, varias cuentas del mismo tipo, validaciones), credenciales (nunca devueltas, cifradas, distinto cifrado por valor, llave cambiada), editar (secreto vacío = conservar, el activo no queda incompleto), activar (incompleto, llamadas en curso, `force`, agentes sin teléfono, concurrencia), eliminar (no el activo ni el del sistema), probar conexión, historial sin valores y permisos |
| [`provider-switch.spec.ts`](../backend/test/provider-switch.spec.ts) | Twilio y Telnyx creados desde la API y contra una API falsa: webhooks firmados, órdenes con el formato documentado (`bridge`, `transfer`, `answer`, `hangup`), quién corta la llamada, fallas del proveedor, solo atiende el activo, y **cambio en caliente sin reiniciar**: las órdenes pasan de Twilio a Telnyx y Twilio deja de recibirlas |
| [`providers.spec.ts`](../backend/test/providers.spec.ts) | Webhooks de Twilio (firma buena, falsa, alterada, otro secreto, sin secreto → falla cerrado), enrutamiento por número, reenvíos, fin de llamada, **un tipo nuevo declarado desde la prueba** que sigue las mismas reglas, y otro proveedor de salida conectado en lugar del real |

## Seguridad

- Los webhooks **no usan la sesión (JWT)**: se autentican con la firma del proveedor, calculada con **las credenciales de ese
  proveedor**. Si falta el secreto o la clave se rechazan todos (falla cerrado).
- Las firmas se comparan en tiempo constante; la de Telnyx se rechaza si el timestamp se aleja más de la tolerancia (por defecto
  5 minutos), para que no se pueda repetir un webhook capturado.
- La gestión de proveedores es solo para el administrador; las credenciales están cifradas y nunca salen por la API.
- El simulador del panel entra por `POST /api/calls/inbound` con sesión de administrador; no es una ruta pública.

## Cómo se lo explicaría a Ecomfy

> «Separé el negocio del proveedor con puertos y adaptadores: un contrato de entrada que verifica y traduce los webhooks, y uno
> de salida con las cinco cosas que el negocio le pide a la telefonía. El motor solo conoce esos contratos. Los proveedores no
> son configuración de despliegue sino datos que el administrador gestiona desde la aplicación: los crea, prueba y activa, con
> las credenciales cifradas, y el cambio es inmediato, sin reiniciar. Hay tres tipos creados —simulado, Twilio y Telnyx— y
> sumar otro es escribir su definición y registrarla. Si el proveedor falla, la decisión de negocio no se deshace: queda
> registrado en la llamada. Lo demostré con pruebas, incluido un tipo inventado que se incorpora sin tocar el motor. Lo que
> falta para producción es ensayarlo con cuentas reales de cada proveedor: hasta ahora está probado contra una API falsa que
> imita sus endpoints documentados.»
