# 0003 · El motor no conoce al proveedor: puerto y adaptadores

**Estado:** aceptada

## Contexto
Ecomfy debe poder cambiar o sumar proveedores (Twilio, Telnyx, otro) sin reconstruir el sistema.

## Decisión
Dos contratos propios:
- **Entrada**: `ProviderWebhookAdapter` verifica la firma del webhook, lo traduce a un evento de Ecomfy y responde lo que el proveedor espera. Entra por el mismo servicio que usa el simulador, así que idempotencia, cola y asignación única son idénticas para todos.
- **Salida**: el puerto `TelephonyProvider` con `answer`, `ring`, `cancelRing`, `bridge` y `hangup`.

Los proveedores son **datos** (tabla `telephony_providers`, credenciales cifradas con AES-256-GCM), no configuración de despliegue: activar uno cambia el proveedor en caliente.

Ecomfy controla el timbrado simultáneo (avisos por WebSocket) en lugar de delegarlo en un `<Dial>` múltiple del proveedor: la regla «el primero gana» vive en nuestra base y es auditable.

## Alternativas descartadas
- Llamar al SDK de Twilio desde el motor: acopla el negocio al proveedor.
- Varios proveedores activos a la vez: no hace falta para el MVP.

## Consecuencias
Sumar un proveedor es escribir su definición y su adaptador. Hoy Twilio y Telnyx están probados contra una API falsa, no contra cuentas reales.
