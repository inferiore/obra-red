# Spec: Pagos reales con Bold (reemplaza la maqueta de PagoFlowDialog)

**Status:** implemented
**Date:** 2026-12-02
**Area:** both

## Problem / Context

Hoy `PagoFlowDialog.tsx` es una maqueta pura: no hay proveedor de pagos real, solo un
`setTimeout` que simula "procesando" y luego "éxito". El momento en que de verdad se acepta una
oferta (`aceptarOferta` → `PATCH /ofertas/:id/aceptar`, transacción que marca la oferta
`aceptada`, rechaza las hermanas, y pasa la solicitud a `ejecucion`) ocurre **después** de esa
animación falsa, sin que ningún pago real haya sucedido — el flujo de aceptación no depende hoy de
ningún cobro.

Se decidió integrar **Bold** (pasarela de pagos colombiana) para que el cobro sea real, con la
posibilidad de cambiar de proveedor más adelante sin reescribir todo el flujo de negocio (de ahí
el "contrato"/interfaz de proveedor de pagos que pide este spec).

**Hallazgo clave de la documentación de Bold** (investigación en `developers.bold.co`, ver
Open Questions para enlaces completos): **Bold no ofrece escrow/retención de fondos**. Es cobro
directo e inmediato — el dinero entra a la cuenta de ObraRed al aprobarse el pago
(`SALE_APPROVED`), sin ningún mecanismo de "retener hasta que el cliente aprueba el trabajo". Solo
existen `void` (anulación, mismo día antes de las 9pm, solo tarjeta) y `refund` (reembolso, en
cualquier momento después, solo tarjeta, con motivo tipado).

**Decisiones ya tomadas con el usuario** (no son preguntas abiertas):
- **Retención solo contable**: cuando el pago se aprueba, se marca internamente como "pagado,
  fondos retenidos" — el dinero ya está en la cuenta de ObraRed, Bold no lo retiene por nosotros.
  Cuando el cliente aprueba el trabajo, solo se actualiza el estado a "liberado" — **no hay ningún
  payout/transferencia automática al trabajador**, eso queda como proceso manual del equipo
  (transferencia bancaria, Nequi, etc.), fuera del alcance de este spec.
- **Producto de Bold: API Pagos en Línea** (checkout propio, no el Botón de pagos hospedado) —
  control total del formulario de pago dentro de la app, aceptando que esto implica: (a) nuestro
  backend recibe `card_number`/`cvc` directo para reenviarlos a Bold (aumenta nuestro alcance de
  responsabilidad de seguridad — la documentación pública de Bold no menciona PCI DSS
  explícitamente, pero el dato de tarjeta sí pasa por nuestro servidor) y (b) **las llaves de
  producción solo se habilitan tras un proceso de certificación con Bold** (hasta 8 días hábiles)
  — hasta completarlo, solo se puede operar en sandbox.

## Goals

- Reemplazar la maqueta de `PagoFlowDialog` por un cobro real vía la API Pagos en Línea de Bold
  (`payment-intent` → `payment`), en el mismo punto del flujo donde hoy se simula.
- La aceptación real de una oferta (`aceptarOferta`/transacción de `OfertasService.aceptar`) **se
  condiciona a que el pago se haya aprobado** — invierte el orden actual (hoy: acepta primero,
  "paga" después con una animación falsa).
- Webhook de Bold (`SALE_APPROVED`/`SALE_REJECTED`/`VOID_APPROVED`/`VOID_REJECTED`) verificado con
  firma HMAC-SHA256 sobre el body crudo en Base64, como fuente de verdad del estado del pago (no
  la respuesta síncrona del navegador, que la propia documentación de Bold advierte que puede no
  ser la definitiva).
- Nuevo registro de "pago" por solicitud (entidad nueva, no un campo suelto en `Solicitud`) que
  trackea: referencia de Bold (`payment_intent`/`reference_id`), monto, estado
  (`pendiente`/`aprobado`/`rechazado`/`retenido`/`liberado`/`reembolsado`/
  `pendiente_reconciliacion_manual`), y timestamps relevantes.
- La resolución de disputa con reparto de pago (ya implementada en
  `specs/2026-10-24-resolucion-disputa-pago.md`, hoy solo registra la decisión sin mover dinero)
  pasa a disparar acciones reales contra Bold — **confirmado que `POST /v1/payment/refund/v2` no
  acepta ningún monto, solo reembolsa el 100% del pago original** (el schema documentado solo
  tiene `transaction_id`/`reference_id`/`reason`/`reason_description`, sin campo de monto):
  - `trabajador` (100% al trabajador) → no se reembolsa nada, se marca "liberado" igual que una
    aprobación normal.
  - `cliente` (100% al cliente) → reembolso completo automático vía `/v1/payment/refund/v2`.
  - `mitad` (50/50) → **no se llama a Bold** (no hay forma de reembolsar solo la mitad) — el pago
    se marca `pendiente_reconciliacion_manual` y el equipo reparte el dinero por fuera de la app
    (igual que ya iba a pasar con el payout al trabajador en los otros dos casos).
- Un "contrato" (interfaz) de proveedor de pagos en el backend, para que Bold sea un adaptador
  reemplazable sin tocar la lógica de negocio (aceptar oferta, resolver disputa) si se cambia de
  proveedor más adelante.
- Operar en **sandbox** de Bold hasta completar la certificación de producción — este spec no
  implica que haya cobros reales de tarjetas de clientes reales desde el día uno.
- Cuando el webhook confirma un pago (aprobado o rechazado), se crea una notificación in-app para
  el cliente (mismo sistema ya usado por `oferta_aceptada`/`disputa_resuelta`) — cubre el caso de
  que haya cerrado la pestaña antes de que la UI se actualizara con el resultado.

## Non-Goals / Out of Scope

- Automatizar el pago/transferencia real al trabajador cuando se libera — queda manual, fuera de
  la app.
- Completar el proceso de certificación de Bold en sí (enviar el formulario de evidencias,
  esperar la revisión de hasta 8 días hábiles) — eso es un trámite operativo del equipo, no una
  tarea de código.
- Soportar métodos de pago distintos a tarjeta en esta primera versión (PSE, Nequi, Botón
  Bancolombia, QR) — la API de Bold los soporta, pero se empieza solo con tarjeta para acotar
  alcance; agregar los demás es una ampliación futura directa sobre el mismo contrato.
- Tokenización de tarjeta en frontend para evitar que el PAN pase por nuestro backend — ya se
  decidió explícitamente usar la API Pagos en Línea con checkout propio, que sí implica esto.
- Cambiar la UI/flujo de `ConfirmacionAcuerdoDialog` (el paso previo de "acordar" la oferta) —
  sigue igual, solo cambia lo que pasa después de confirmar.
- Reembolsos/anulaciones iniciados directamente por el cliente o trabajador sin pasar por el
  panel de admin (resolución de disputa) o por el flujo normal de aprobación — no hay un botón de
  "cancelar y reembolsarme" en self-service todavía.

## Proposed Approach

### Contrato de proveedor de pagos (backend)

Una interfaz (`PaymentProvider` o similar) con métodos del tipo `crearIntento(solicitud, monto)`,
`ejecutarPago(intentoId, datosTarjeta, deviceFingerprint)`, `consultarEstado(referenceId)`,
`reembolsar(referenceId, monto, motivo)`, y `verificarFirmaWebhook(rawBody, signature)`. Un
`BoldPaymentProvider` la implementa contra `https://api.online.payments.bold.co`; el resto del
código de negocio (aceptar oferta, resolver disputa) depende solo de la interfaz, nunca de Bold
directamente — así, cambiar de proveedor en el futuro implica escribir un nuevo adaptador, no
tocar la lógica de aceptación/disputa.

### Flujo de pago (reemplaza la maqueta)

1. Cliente confirma el acuerdo (`ConfirmacionAcuerdoDialog`, sin cambios) → se abre el formulario
   de pago real (reemplaza el `step: "pago"` de `PagoFlowDialog`) pidiendo los datos de tarjeta.
2. Backend crea un `payment-intent` en Bold (`POST /v1/payment-intent`) por el monto de la oferta,
   guardando el registro de "pago" en estado `pendiente` asociado a la solicitud.
3. Backend ejecuta el cobro (`POST /v1/payment`) con los datos de tarjeta + `device_fingerprint`
   (requerido para 3DS) — la respuesta inmediata no es la definitiva, solo dispara el intento.
4. El webhook de Bold (verificado por firma) es quien confirma `SALE_APPROVED`/`SALE_REJECTED` —
   **el propio handler del webhook dispara la transacción directamente** (confirmado: no hay
   estado intermedio recogido por otro proceso):
   - Aprobado → se marca el pago `retenido` (contablemente), se dispara `aceptarOferta` (la
     transacción real: oferta → aceptada, hermanas → rechazada, solicitud → ejecucion), y se crea
     una notificación in-app al cliente confirmando el pago (cubre el caso de pestaña cerrada).
   - Rechazado → se marca el pago `rechazado`, la oferta nunca se acepta, se notifica al cliente
     in-app del rechazo.
5. Mientras se espera la confirmación del webhook, el frontend debe reflejar un estado de "espera"
   razonable — definir en implementación un timeout/mecanismo de polling de respaldo (Bold expone
   `GET /v1/payment/{reference_id}` para consultar estado, útil como fallback si el webhook tarda).
6. Cuando el cliente aprueba el trabajo entregado (`actualizarEstado(..., 'finalizado')`, flujo ya
   existente): el pago pasa de `retenido` a `liberado` — solo cambio de estado interno, sin
   llamada a Bold.
7. Resolución de disputa (`resolverDisputa`, ya existente): `trabajador` → marca `liberado` sin
   llamar a Bold; `cliente` → reembolso 100% automático vía `reembolsar(...)`; `mitad` → marca
   `pendiente_reconciliacion_manual`, sin llamar a Bold (no soporta reembolso parcial).

### Webhook

Endpoint público nuevo (sin `JwtAuthGuard`, autenticado solo por la firma HMAC) que:
- Captura el body **crudo** antes de que cualquier parser JSON lo consuma (necesario para que el
  hash coincida — la propia documentación de Bold lo advierte para Nest.js específicamente).
- Verifica `x-bold-signature` con HMAC-SHA256 sobre el Base64 del body crudo, usando la llave
  secreta correspondiente.
- Responde `200` en menos de 2 segundos (Bold reintenta hasta 5 veces si no se responde a tiempo).
- Es idempotente por `payment_id` (Bold puede mandar el mismo evento más de una vez).

## Backend Impact

- **Nueva entidad `Pago`** (o nombre similar): `id`, `solicitudId`, `ofertaId`, `monto`,
  `estado` (`pendiente|aprobado|rechazado|retenido|liberado|reembolsado`), `boldPaymentIntentId`,
  `boldReferenceId`, timestamps. Requiere migración.
- **`PaymentProvider` (interfaz) + `BoldPaymentProvider` (implementación)** — nuevo
  módulo/servicio, ej. `server/src/pagos/`.
- **Nuevo controller/endpoint de webhook** (`POST /pagos/webhook` o similar), con el manejo de
  raw body descrito arriba.
- **`OfertasService.aceptar`** — ya no se llama directo desde el frontend al confirmar; pasa a
  depender de la confirmación de pago. El handler del webhook la invoca directamente al recibir
  `SALE_APPROVED` (confirmado: sin estado intermedio).
- **`SolicitudesService.resolverDisputa`** — se extiende para invocar `reembolsar(...)` del
  provider solo en la rama `cliente` (100%); la rama `mitad` solo marca
  `pendiente_reconciliacion_manual`, sin llamar al provider.
- **Notificaciones** — nuevo tipo (ej. `pago_aprobado`/`pago_rechazado`), creado desde el handler
  del webhook vía el servicio de notificaciones ya existente.
- **Variables de entorno nuevas**: `BOLD_IDENTITY_KEY`, `BOLD_SECRET_KEY` (el usuario las agrega
  directamente a `server/.env`/`server/.env.production`, ya gitignored — no se piden ni se pegan
  en chat ni en código).

## Frontend Impact

- `PagoFlowDialog.tsx` — reemplazar el `step: "pago"` (hoy un formulario decorativo) por un
  formulario real de tarjeta que llama al backend para crear el intento y ejecutar el pago; el
  `step: "procesando"` deja de ser un `setTimeout` fijo y pasa a esperar la confirmación real
  (ver mecanismo de espera/polling en Proposed Approach).
- `OfertasDialog.tsx` (`handlePagoCompletado`) — ya no llama `aceptarOferta` directamente; el
  backend es quien dispara esa transacción tras confirmar el pago.
- Nuevo estado de error visible si el pago es rechazado (hoy no existe ese camino en la maqueta).

## Open Questions

Ninguna — las 3 decisiones pendientes quedaron resueltas en chat (ver Goals/Proposed Approach):
reembolso de Bold confirmado como solo-100% (sin campo de monto en el schema), el webhook dispara
`aceptarOferta` directamente sin estado intermedio, y se agrega notificación in-app al confirmarse
el pago.

- Rutas de la documentación de Bold revisadas, por si hace falta volver a ellas:
  `/pagos-en-linea/llaves-de-integracion`, `/webhook`,
  `/pagos-en-linea/api-de-pagos-en-linea/integracion`,
  `/pagos-en-linea/api-de-pagos-en-linea/esquema-de-datos`,
  `/pagos-en-linea/api-de-pagos-en-linea/activacion`. No revisadas aún, con posible detalle
  adicional: `/pagos-en-linea/boton-de-pagos/ambiente-pruebas`,
  `/pagos-en-linea/boton-de-pagos/consulta-de-transacciones`,
  `/pagos-en-linea/boton-de-pagos/dudas-integracion`.

---
Una vez resueltas las preguntas abiertas y aprobado: actualizar `Status: approved`, luego iniciar
una sesión de Plan Mode referenciando este archivo. Delegar la implementación vía
`senior-nest-developer` / `senior-react-developer`.
