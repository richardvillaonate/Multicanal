# Cómo gestionar y cambiar de proveedor telefónico

> **Documento técnico** para quien cambie de proveedor telefónico. Si solo quieres usar el sistema, empieza por el [README](../README.md).

Todo se hace desde el **administrador**, en el menú **Proveedores** (`/admin/proveedores`): crear, editar, probar,
activar y eliminar proveedores. El cambio de proveedor surte efecto **al instante, sin reiniciar nada ni tocar variables
de entorno**. Para entender cómo está construido, mira [INTEGRACION_PROVEEDORES.md](INTEGRACION_PROVEEDORES.md).

## Conceptos

| Concepto | Qué es |
|---|---|
| **Tipo** | Lo que el código sabe hacer: `simulated`, `twilio`, `telnyx`. Cada tipo define sus campos de configuración. |
| **Proveedor** | Una instancia de un tipo, con sus credenciales. Puede haber varias del mismo tipo (por ejemplo, dos cuentas de Twilio). |
| **Activo** | El proveedor con el que el sistema recibe y conecta las llamadas **ahora**. Siempre hay exactamente uno. |
| **Identificador** | Parte de la URL de sus webhooks (`/api/webhooks/<identificador>/voice`). Se define al crear y **no se puede cambiar** (las URLs ya configuradas en el proveedor dejarían de funcionar). |

El sistema arranca con el proveedor **Simulado** creado y activo. No se puede eliminar.

## Pantalla de Proveedores

- **Proveedor activo** (franja azul): cuál es, si su configuración está completa, cuántas llamadas hay en curso y cuántos agentes
  no tienen teléfono.
- **Tarjetas**: cada proveedor con su estado (activo/inactivo), si está completo o qué le falta, sus datos (las credenciales
  solo como pista: `••••5678`), las **URLs de webhooks** con botón de copiar y las acciones **Activar**, **Editar**,
  **Probar conexión** y **Eliminar**.
- **Historial de cambios**: quién hizo qué y cuándo (crear, editar, activar, probar, eliminar). Registra *qué campos* cambiaron,
  nunca los valores.

## Crear un proveedor

1. **Nuevo proveedor** → elegir el tipo (Twilio, Telnyx…).
2. Completar el **nombre**, el **identificador** (se sugiere a partir del nombre) y los campos del tipo:

   | Tipo | Campos obligatorios |
   |---|---|
   | Simulado | ninguno |
   | Twilio | URL pública del backend, Account SID, Auth Token |
   | Telnyx | URL pública del backend, API Key, Clave pública de webhooks |

   Las **opciones avanzadas** (URL base de la API, tolerancia de la firma) traen valores por defecto y casi nunca se tocan.
3. **Crear proveedor**. Queda **inactivo**: crearlo no cambia nada del funcionamiento actual. Se puede guardar incompleto
   (como borrador); la tarjeta dirá qué le falta.

> **URL pública del backend**: debe ser la URL **externa** exacta con la que el proveedor llama a Ecomfy (con HTTPS). Si hay
> un proxy delante, es la del proxy. Twilio la usa para calcular la firma de sus webhooks.

## Editar

**Editar** abre el mismo formulario con los valores actuales. Reglas:

- Las **credenciales no se muestran**. El campo aparece vacío con la pista del valor actual; **si lo dejas vacío se conserva**;
  si escribes un valor nuevo, lo reemplaza.
- El **tipo y el identificador no cambian**.
- Si el proveedor es el **activo**, no se permite dejarlo incompleto (por ejemplo, borrando el Account SID): el sistema lo
  rechaza porque está atendiendo llamadas. Los cambios válidos surten efecto de inmediato.

## Probar conexión

**Probar conexión** comprueba que las credenciales sirven, sin afectar a ninguna llamada: Twilio consulta la cuenta y
Telnyx lista números con la API key. Responde «aceptó las credenciales», «rechazó…» o «no se pudo conectar». Conviene hacerlo
**antes de activar**. Si falta algo obligatorio, lo dice.

## Activar (cambiar de proveedor)

### Antes

1. Que el proveedor nuevo esté **completo** y haya pasado **Probar conexión**.
2. **Teléfono de cada agente** cargado (pantalla Agentes). Con un proveedor real es a lo que se conecta la llamada cuando un
   agente gana. El diálogo de activación avisa cuántos faltan.
3. **Sin llamadas en curso.** Elegir un momento de poco tráfico y avisar a los agentes.

> **Por qué importa el punto 3.** Una llamada que empezó con el proveedor anterior no se puede conectar ni cortar con el
> nuevo, y su aviso de fin de llamada ya no se acepta. Esas llamadas quedarían colgadas hasta que un agente pulse *Terminar*.

### Pasos

1. En la tarjeta del proveedor, **Activar**.
2. El diálogo muestra: qué proveedor deja de atender, **llamadas en curso** (si hay, hay que marcar «Entiendo, cambiar de
   todos modos»), **agentes sin teléfono** y las **URLs de webhooks** a configurar.
3. **Activar ahora**. El cambio es inmediato: la siguiente llamada ya entra por el nuevo proveedor.
4. **Apuntar los números** al proveedor nuevo: en su panel, configurar las URLs que muestra la tarjeta.

   | Proveedor | Dónde | URL |
   |---|---|---|
   | Twilio | *Voice webhook* del número | `…/api/webhooks/<identificador>/voice` |
   | Twilio | *Status callback* | `…/api/webhooks/<identificador>/status` |
   | Telnyx | URL de webhook de la aplicación de Call Control | `…/api/webhooks/<identificador>/voice` (recibe todos los eventos) |

   Hacerlo **justo después del paso 3**: entre ambos pasos, las llamadas que entren por el proveedor anterior se rechazan
   (404) y las del nuevo todavía no llegan. Es una ventana de minutos; por eso conviene un horario de poco tráfico.

### Qué comprueba el sistema por ti

| Situación | Resultado |
|---|---|
| El proveedor está incompleto | No se puede activar: dice qué falta |
| Hay llamadas en curso | Pide confirmación explícita (`CALLS_IN_PROGRESS`) |
| Dos administradores activan a la vez | Queda un solo activo (lo garantiza la base de datos) |
| El proveedor ya es el activo | No hace nada |

### Después

Una **llamada de prueba de punta a punta**: un agente con teléfono cargado entra a su consola, se llama al número publicado,
el agente acepta y la llamada se conecta a su teléfono; al terminar queda *Completada*. En el detalle de la llamada **no debe
haber** un evento *Falló el proveedor telefónico*. Durante la primera media hora, vigilar en Monitoreo la **tasa de respuesta**,
el **p95 de asignación** y el **aviso a agentes**.

## Volver atrás

Es el mismo procedimiento al revés y no pierde datos: **Activar** el proveedor anterior (o **Simulado**) y volver a apuntar
los números. Mismas precauciones sobre las llamadas en curso. Si hubo que revertir con llamadas activas: las ya conectadas
siguen su curso en el teléfono, pero el sistema no recibirá su aviso de fin y el agente debe pulsar *Terminar*; las que estaban
sonando o en cola vencen solas.

## Eliminar

**Eliminar** borra la configuración y las credenciales de un proveedor **inactivo**. No se puede eliminar el activo ni el
Simulado. Su identificador queda libre para volver a usarse.

## Si algo falla

- **El proveedor responde con error al conectar o colgar**: no se deshace nada del negocio (quién ganó, cómo terminó). Queda un
  evento *Falló el proveedor telefónico* en esa llamada con la operación y el motivo.
- **Un agente sin teléfono gana una llamada**: se registra el error y la asignación se mantiene; hay que cargarle el teléfono.
- **Webhooks rechazados (403)**: firma inválida; revisar el secreto/clave y la URL pública del proveedor. **404**: el
  identificador no existe o ese proveedor no es el activo.
- **«No se pudo descifrar»** en una tarjeta: se cambió `SECRETS_KEY`; hay que volver a escribir las credenciales (Editar).

## Seguridad de las credenciales

- Se guardan **cifradas** en la base de datos (AES-256-GCM, llave `SECRETS_KEY`; si no se define, se deriva de `JWT_SECRET`).
- La API **nunca las devuelve**: solo dice si están puestas y los últimos 4 caracteres.
- El historial registra qué campos cambiaron, no sus valores.
- Solo el administrador accede a esta gestión; los agentes reciben 403.
- Cambiar `SECRETS_KEY` deja ilegibles las credenciales ya guardadas: hay que reescribirlas.

## Arranque inicial desde variables de entorno

Las variables `TELEPHONY_PROVIDER`, `PUBLIC_BASE_URL`, `TWILIO_*` y `TELNYX_*` **solo se leen la primera vez** que arranca el
sistema con la base de datos vacía: sirven para dejar creado y activo un proveedor real sin pasar por la pantalla (por ejemplo
en un despliegue automatizado). Si no se definen, arranca con **Simulado**. Después ya no mandan: manda lo que hay en el
administrador.

## Probar el procedimiento sin contratar nada

1. Crear un proveedor Twilio con datos de mentira y, en opciones avanzadas, otra «URL base de la API» (o una inalcanzable).
2. **Probar conexión** (verás el camino de error) y **Activar**.
3. Simular el webhook firmado: `node backend/scripts/simulate-twilio.mjs voice +13055550001` (usa `PROVIDER_SLUG`,
   `PUBLIC_BASE_URL` y `TWILIO_AUTH_TOKEN` iguales a los del proveedor). Para Telnyx: `simulate-telnyx.mjs keygen`, pegar la
   clave pública en el proveedor y firmar con `simulate-telnyx.mjs voice`.
4. Volver a activar **Simulado**.

Desde la terminal también: `make provider-check` muestra el proveedor activo, qué le falta y las llamadas en curso. Las pruebas
automáticas (`make test`) cubren todo el flujo contra una API falsa que imita los endpoints documentados de Twilio y Telnyx.

## Preguntas frecuentes

**¿Hay que reiniciar algo?** No. El backend, el frontend y la base de datos siguen corriendo.

**¿Funciona con varias instancias del backend?** Sí: el cambio se comunica a las demás por Redis (y, en el peor caso, cada una
lo ve en menos de 5 segundos).

**¿Puedo usar dos proveedores a la vez?** No hoy: solo uno está activo. Habría que guardar el proveedor de cada llamada.

**¿Y las llamadas históricas?** Se quedan igual: el identificador del proveedor (`providerCallId`) es un texto opaco.

**¿Cómo sumo un tipo nuevo (por ejemplo, Vonage)?** Ver [Cómo incorporar un tipo nuevo](INTEGRACION_PROVEEDORES.md#cómo-incorporar-un-tipo-de-proveedor-nuevo).
