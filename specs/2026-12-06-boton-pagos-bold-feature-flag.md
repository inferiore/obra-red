# Spec: Bold "Botón de pagos" como método alternativo, detrás de un feature flag

**Status:** implemented
**Date:** 2026-12-06
**Area:** both

## Problem / Context

El flujo de pago real (`specs/2026-12-02-pagos-reales-bold.md`, `Status: implemented`) usa el
producto de Bold "API Pagos en Línea": `PagoFlowDialog.tsx` captura la tarjeta en un formulario
propio y llama `POST /pagos/intentos` → `POST /pagos/:id/ejecutar`, y el webhook
`POST /pagos/webhook` acepta la oferta (`OfertasService.aceptar`) al recibir `SALE_APPROVED`,
dejando el `Pago` en `retenido`.

En producción ese flujo devuelve 403: "API Pagos en Línea" requiere un formulario de activación
manual en el panel de Bold que nunca se completó en esta cuenta (la pestaña ni siquiera aparece en
"Llaves de integración"; solo aparecen "Botón de pagos" y "API datáfono"). Soporte de Bold confirmó
que el 403 es por usar una llave que no corresponde a ese producto — y, de hecho, las llaves que se
venían probando resultaron ser las de Botón de pagos. Mientras la activación se resuelve (puede
tardar), **ningún cliente puede pagar una oferta, y por tanto ninguna oferta se puede aceptar** —
desde que se eliminó `PATCH /ofertas/:id/aceptar`, la única vía de aceptación es el webhook de pago.

"Botón de pagos" es un producto autoservicio de Bold cuyas llaves (producción y pruebas, en
secciones separadas del panel) ya están activas en la cuenta. Se integra con un script embebible
(`boldPaymentButton.js`) y atributos `data-*`; la pantalla de captura de tarjeta es siempre de Bold
(no nuestra). Confirma con el mismo mecanismo de webhook (HMAC-SHA256 sobre el body crudo en
Base64, header `x-bold-signature`), pero **firmado con la llave secreta de Botón de pagos**. El
webhook de Botón de pagos en el panel de Bold ya apunta a la misma URL que usamos hoy
(`/api/pagos/webhook` en producción) — no hay que configurar nada nuevo del lado de Bold.

Diferencias relevantes frente al flujo actual:
- No hay `payment-intent` ni `ejecutar` del lado del servidor: el cobro lo hace Bold en su UI. El
  backend solo prepara los datos del botón, incluida `data-integrity-signature` =
  SHA256(`{order-id}{amount}{currency}{llave_secreta}`), que **debe** calcularse en backend.
- La única correlación de vuelta a nuestro `Pago` es el `order-id` que nosotros fijamos (llega en
  el webhook como `metadata.reference`); el `payment_id` de Bold no se conoce de antemano.
- No hay retención/escrow en Bold (liquidación directa al comercio) ni API documentada de
  reembolso/anulación.
- En sandbox el webhook **no** se dispara automáticamente; solo con "Probar el webhook" en el panel.

## Decisiones tomadas

1. **Flag = variable de entorno de build**, `VITE_FEATURE_BOTON_PAGOS`. Cambiarlo requiere
   rebuild + redeploy. Sin UI de admin ni config en BD.
2. **Reemplazo, no coexistencia.** Con el flag activo, Botón de pagos sustituye por completo al
   formulario de tarjeta de API Pagos en Línea; el cliente no elige. El backend tiene su propio flag
   espejo y rechaza `POST /pagos/boton` cuando está apagado (ocultarlo en el frontend no basta).
3. **Disputa ganada por el cliente en un pago por Botón** → `Pago.estado =
   'pendiente_reconciliacion_manual'`; el reembolso real se hace a mano desde el panel de Bold.
4. **Checkout embebido**: `data-render-mode="embedded"` (modal/iframe de Bold sobre el sitio), sin
   redirección completa.
5. **Retención solo lógica**: para pagos por Botón, la "retención" existe solo en nuestro
   `Pago.estado` (`retenido` → `liberado`); Bold ya liquidó el dinero a la cuenta de ObraRed. El
   copy de la UI no debe prometer "escrow" ni "fondos asegurados/retenidos" en este flujo.
6. **Sin fallback de consulta** (`payment-voucher`): el webhook sigue siendo la única fuente de
   verdad, igual que hoy.
7. **Llaves**: se configuran vía env vars (nombres abajo). Los valores nunca se escriben en el
   spec, el repo ni ningún archivo versionado; el usuario los carga directamente en el entorno.

## Goals

- Con el flag activo (frontend y backend), un cliente puede pagar una oferta mediante Bold Botón de
  pagos en modo embebido desde el mismo punto de entrada de hoy (aceptar el acuerdo en
  `OfertasDialog` → pantalla de pago), sin salir del sitio.
- Con el flag activo, el formulario de tarjeta propio (API Pagos en Línea) no se muestra en ningún
  lado.
- Al aprobarse un pago por Botón, la oferta queda aceptada por la misma vía que hoy (webhook →
  `OfertasService.aceptar` en una transacción), con la solicitud en `ejecucion` y el `Pago` en
  `retenido` (o `pendiente_reconciliacion_manual` si `aceptar` falla, igual que hoy).
- Con el flag apagado, el comportamiento es idéntico al actual, y `POST /pagos/boton` responde
  error (no crea `Pago`).
- Cada `Pago` registra por qué producto de Bold se originó (`metodo`), y ese dato determina con qué
  llave se verifica su webhook y qué pasa en una disputa.
- `POST /pagos/webhook` acepta notificaciones firmadas con la llave secreta de API Pagos en Línea o
  con la de Botón de pagos, responde 401 si no valida con ninguna, y sigue siendo idempotente.
- La llave secreta de Botón de pagos y el cálculo de la firma de integridad nunca llegan al
  frontend; el frontend solo recibe la llave pública (`data-api-key`) y la firma ya calculada.
- El monto cobrado es el monto de la oferta según el backend; el frontend no puede alterarlo (la
  firma de integridad lo amarra).
- El frontend refleja el resultado (aprobado → éxito; rechazado → error con opción de reintentar)
  haciendo polling a nuestro `GET /pagos/:id/estado`, no a Bold.
- En `resolverDisputa`, rama `cliente`, un pago con `metodo: 'boton'` queda en
  `pendiente_reconciliacion_manual` y **no** se intenta `reembolsar` contra Bold; los pagos de API
  Pagos en Línea siguen reembolsándose como hoy.
- El copy del flujo de Botón de pagos (pantallas de pago/éxito y el toast posterior en
  `OfertasDialog`) describe honestamente lo que pasa: Bold procesa el cobro y ObraRed no libera el
  pago al trabajador hasta que el cliente apruebe el trabajo — sin las palabras "escrow",
  "fondos retenidos" ni "monto asegurado".

## Non-Goals / Out of Scope

- Activar "API Pagos en Línea" en Bold (trámite fuera del código).
- Eliminar o refactorizar el flujo de API Pagos en Línea — se conserva tal cual para cuando el
  flag se apague.
- Coexistencia de ambos métodos / que el cliente elija.
- Un sistema genérico de feature flags (UI de admin, flags en BD, por usuario, A/B).
- Escrow real en Bold, reembolsos automáticos para pagos por Botón, u otra pasarela.
- Fallback de consulta vía `GET https://payments.api.bold.co/v2/payment-voucher/<order-id>`.
- Modo redirección completa / `data-redirection-url` como flujo principal.
- Configuración del webhook en el panel de Bold (ya apunta a la URL correcta).
- "API datáfono" u otros productos de Bold.
- Reintroducir `PATCH /ofertas/:id/aceptar` o cualquier vía de aceptación que no sea el webhook.
- Cambiar el copy del flujo de API Pagos en Línea (solo se ajusta el del flujo de Botón).

## Proposed Approach

### Feature flag

- **Frontend**: `VITE_FEATURE_BOTON_PAGOS` (`'true'` = activo), leído en build. Se lee en un solo
  lugar y se usa para decidir qué pantalla de pago abre `OfertasDialog`.
- **Backend**: flag espejo (propuesta: `FEATURE_BOTON_PAGOS`), leído vía `ConfigService`. Con el
  flag apagado, `POST /pagos/boton` rechaza la petición. Ambos flags se cambian juntos al
  desplegar; si quedan desincronizados, el resultado es un error visible al pagar, no un cobro
  inconsistente.

### Contrato frontend ↔ backend (nuevo)

- **`POST /pagos/boton`** (JWT, rol `cliente`, dueño de la solicitud), body `{ ofertaId }`. Valida
  igual que `crearIntento` hoy (oferta pendiente, solicitud del cliente, sin pago activo), crea un
  `Pago` (`estado: pendiente`, `metodo: 'boton'`) y responde los datos para renderizar el botón:
  `{ pagoId, apiKey, orderId, amount, currency: 'COP', integritySignature, description }`.
  `orderId` es un identificador nuestro que permite encontrar el `Pago` desde el webhook.
- **`GET /pagos/:id/estado`**: sin cambios.
- **`POST /pagos/webhook`**: mismo endpoint y misma URL; ver Backend Impact.

### Flujo

Cliente acepta el acuerdo → frontend llama `POST /pagos/boton` → renderiza el botón de Bold en modo
embebido con esos datos → el cliente paga en el modal de Bold → Bold envía webhook firmado con la
llave de Botón de pagos → el backend verifica, localiza el `Pago` por `orderId`, guarda el
`payment_id` de Bold en `boldReferenceId` y, en `SALE_APPROVED`, ejecuta la misma lógica que hoy
(`aceptar` → `retenido`, o `pendiente_reconciliacion_manual` si falla) → el frontend, que está
haciendo polling a `GET /pagos/:id/estado`, muestra éxito o error.

## Backend Impact

- **`server/src/pagos/pago.entity.ts`**: nueva columna `metodo` (`'api_pagos_en_linea' | 'boton'`,
  default `'api_pagos_en_linea'` para filas existentes) y donde guardar el `orderId` de Botón de
  pagos (columna nueva o reutilizar una existente: lo decide Plan Mode). Requiere migración en
  `server/src/database/migrations/`.
- **Adaptador de Botón de pagos** junto a `bold-payment.provider.ts`: calcula la firma de
  integridad y verifica la firma del webhook con su propia llave. Si cabe en `PaymentProvider`
  (`payment-provider.interface.ts`) o necesita una interfaz propia lo decide Plan Mode.
- **Config**: nuevas env vars `BOLD_BOTON_IDENTITY_KEY` y `BOLD_BOTON_SECRET_KEY` (más
  `FEATURE_BOTON_PAGOS`), leídas vía `ConfigService` en el momento de usarlas, nunca a nivel de
  módulo (mismo gotcha que `JWT_SECRET`). `BOLD_IDENTITY_KEY`/`BOLD_SECRET_KEY` siguen siendo las
  de API Pagos en Línea. `.github/workflows/deploy.yml` hoy sincroniza solo `BOLD_IDENTITY_KEY`/
  `BOLD_SECRET_KEY` desde GitHub secrets hacia el `.env` del servidor; las nuevas variables deben
  entrar por el mismo mecanismo (los valores los carga el usuario como secrets, nunca en el repo).
- **`pagos.controller.ts` / `pagos.service.ts`**: nuevo `POST /pagos/boton`, que se rechaza si el
  flag está apagado. `procesarWebhook` verifica la firma contra ambas llaves y localiza el `Pago`
  también por `metadata.reference` (= `orderId`), porque hoy solo busca por
  `boldReferenceId = payment_id`, que para Botón no se conoce de antemano. La idempotencia y la
  lógica de `SALE_APPROVED`/`SALE_REJECTED` no cambian.
- **`server/src/solicitudes/solicitudes.service.ts` → `resolverDisputa`**: rama `cliente` con
  `pago.metodo === 'boton'` → `pendiente_reconciliacion_manual` en vez de
  `pagosService.reembolsar`. Las ramas `mitad` y `trabajador` no cambian.

## Frontend Impact

- **Flag**: `VITE_FEATURE_BOTON_PAGOS` leído en un solo lugar (p. ej. una constante en `src/lib/`).
  Como se incrusta en build, hay que pasarlo en el build de producción igual que `VITE_API_URL`
  hoy (`ARG`/`ENV` en `Dockerfile` + build args en `.github/workflows/deploy.yml`).
- **`src/components/OfertasDialog.tsx`**: abre la pantalla de Botón de pagos o `PagoFlowDialog`
  según el flag. El toast de `handlePagoCompletado` (hoy "Pago asegurado en escrow") usa copy
  honesto cuando el pago fue por Botón.
- **Nuevo componente** (p. ej. `src/components/BotonPagoBoldDialog.tsx`, o una rama dentro de
  `PagoFlowDialog`: lo decide Plan Mode): llama `POST /pagos/boton`, carga
  `https://checkout.bold.co/library/boldPaymentButton.js`, renderiza el botón con los `data-*`
  recibidos y `data-render-mode="embedded"`, y hace polling a `GET /pagos/:id/estado` hasta
  `retenido`/`rechazado`. Pantallas de éxito/error equivalentes a las actuales, sin "Fondos
  retenidos en escrow" / "Monto asegurado" (que hoy aparecen en `PagoFlowDialog`).
- **Tests**: los tests existentes de `PagoFlowDialog` deben seguir pasando con el flag apagado.

## Testing notes

- En sandbox el webhook no se dispara solo: la verificación de punta a punta del flujo de Botón
  requiere usar "Probar el webhook" en el panel de Bold. La lógica de firma, la correlación por
  `orderId` y la rama de disputa se cubren con tests unitarios usando firmas simuladas.
- Tarjetas de prueba de Botón: `4111111111111111` / `5100010000000015` (aprobadas),
  `4970110000000062` / `5204730000008404` (rechazadas).

## Open Questions

- Ninguna. Resuelto: el flag espejo del backend se llama `FEATURE_BOTON_PAGOS`, y en cada
  despliegue se cambian juntos `VITE_FEATURE_BOTON_PAGOS` (frontend) y `FEATURE_BOTON_PAGOS`
  (backend).

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
