# Spec: Monitoreo, alertas y resolución manual de pagos sin confirmar

**Status:** implemented
**Date:** 2026-12-22
**Area:** both

## Problem / Context

El estado de un `Pago` (`server/src/pagos/pago.entity.ts`) solo sale de `pendiente` cuando llega un
webhook de Bold (`PagosService.procesarWebhook`), que solo trae dos desenlaces: `SALE_APPROVED`
(→ `retenido`, o `pendiente_reconciliacion_manual` si `OfertasService.aceptar` falla) o
`SALE_REJECTED` (→ `rechazado`). Si el webhook nunca llega (Bold no lo envía, falla de red, el
servidor estaba caído durante los reintentos de Bold, la firma no valida por una llave mal
configurada, etc.), el `Pago` queda en `pendiente` para siempre:

- Nadie se entera: no hay job, alerta ni notificación — solo se nota revisando la base o el panel
  de Bold a mano.
- El cliente, si cerró el diálogo, no recibe ninguna señal. Si lo dejó abierto, `usePagoPolling`
  solo muestra un aviso de "está tardando" a los 60 s (`TARDANDO_MS`) y sigue esperando
  indefinidamente.
- El caso grave: Bold **sí cobró** pero el webhook se perdió. El cliente pagó, la oferta sigue
  `pendiente`, la solicitud no pasó a `ejecucion` y el trabajador no sabe nada.
- Aunque un admin lo detecte mirando el panel de Bold, hoy no tiene ninguna acción en la app para
  corregirlo: no existe ningún endpoint ni vista de admin sobre pagos.

Ambos métodos de pago tienen el problema (`metodo: 'api_pagos_en_linea' | 'boton'`, el segundo
detrás de `FEATURE_BOTON_PAGOS`), pero no con la misma forma:

- **API Pagos en Línea**: el `Pago` se crea en `crearIntento` (sin `boldReferenceId`) y solo recibe
  `boldReferenceId` cuando `ejecutarPago` envía la tarjeta a Bold. Un `pendiente` **sin**
  `boldReferenceId` es un intento abandonado, no un webhook perdido. Un `pendiente` **con**
  `boldReferenceId` sí es sospechoso.
- **Botón de pagos**: el `Pago` se crea en `crearPagoBoton` con solo `ordenId`; el
  `boldReferenceId` se conoce recién cuando llega el webhook. Un `pendiente` de botón es
  indistinguible entre "abrió el botón y nunca pagó" y "pagó y el webhook se perdió".

Además, hoy no existe ningún canal hacia admins: `NotificacionesService` notifica a usuarios
concretos; ni siquiera las disputas notifican a un admin (`SolicitudesService.notificarDisputa`
solo avisa a cliente y trabajador). El rol `admin` existe y ya tiene vistas propias
(`/admin/solicitudes`, `AdminSolicitudes.tsx`, enlazada desde la rama admin de `Dashboard.tsx`).

Ruido esperado: un cliente puede crear varios `Pago` `pendiente` para la misma oferta (reintentos,
cerrar y volver a abrir el diálogo) — `validarOfertaParaPago` hoy no bloquea por pagos previos.

## Goals

### Detección automática

- Un `Pago` que lleva más de **10 minutos** en `pendiente` y que es **candidato** pasa
  automáticamente al nuevo estado **`sin_confirmar`**, en a lo sumo ~10 minutos + un intervalo del
  job desde su creación. Mismo umbral para ambos métodos.
- **Reglas de candidato** (un `Pago` `pendiente` con más de 10 minutos es candidato solo si):
  - `api_pagos_en_linea`: tiene `boldReferenceId`. Los que no lo tienen se ignoran (abandonados).
  - `boton`: es el `Pago` `pendiente` **más reciente** de su oferta. Los anteriores se ignoran.
  - En ambos métodos: si otro `Pago` de la misma oferta ya quedó `retenido`, los `pendiente`
    anteriores de esa oferta se ignoran — **salvo** los que tengan `boldReferenceId`, que siguen
    siendo candidatos por el riesgo de doble cobro.
- El detector **nunca** decide el desenlace del cobro: no pasa pagos a `retenido`/`rechazado` ni
  consulta a Bold. Solo marca `sin_confirmar` y notifica.
- El job se enciende/apaga con `MONITOREO_PAGOS_ACTIVO` en el `.env`; ausente o distinto de
  `'true'` → el job no hace nada.

### Notificaciones (todas in-app vía `NotificacionesService`)

Al pasar un `Pago` a `sin_confirmar` se emite **una sola** ronda de notificaciones (el cambio de
estado es lo que evita repetir en la siguiente corrida):

- **Todos los usuarios con rol `admin`**: "Un pago lleva más de 10 minutos sin confirmación de
  Bold. Revísalo en Pagos sin confirmar." — con link a la vista admin de pagos.
- **Cliente** de la solicitud: "Estamos verificando tu pago con la pasarela. No lo reintentes para
  evitar un doble cobro; te avisaremos cuando se confirme."
- **Trabajador** dueño de la oferta (confirmado por el usuario): "El pago del cliente para tu
  oferta está en verificación; te avisaremos cuando se confirme."
- Cuando el pago se resuelve después (por webhook tardío o por un admin), cliente y trabajador
  reciben las notificaciones que ese desenlace ya produce hoy (ver "Lógica compartida" abajo).

Copys tentativos; el tono final puede ajustarse en implementación sin cambiar el significado.

### Bloqueo de reintentos

- Mientras exista un `Pago` en `sin_confirmar` para una oferta, el cliente **no puede crear un
  `Pago` nuevo** para esa oferta, con ninguno de los dos métodos (`crearIntento` y
  `crearPagoBoton`, vía `validarOfertaParaPago`). El error es un `409` con un mensaje claro, p. ej.
  "Ya hay un pago en verificación para esta oferta. Espera a que lo confirmemos antes de
  intentarlo de nuevo." — y el frontend lo muestra tal cual.

### Resolución manual por admin

- Un admin ve un listado de pagos por resolver (`sin_confirmar` + `pendiente` candidatos con más
  de 10 minutos — ver criterio abajo) con los datos necesarios para conciliar contra el panel de
  Bold: `id`, `metodo`, `ordenId`, `boldReferenceId`, `monto`, `estado`, `ofertaId`,
  `solicitudId`, cliente (`clienteUsername`), trabajador (`trabajadorUsername` de la oferta),
  `createdAt` y antigüedad.
- Desde ese listado un admin puede resolver un pago como **aprobado** o **rechazado**, con
  confirmación previa en la UI.
- La resolución manual produce **exactamente** el mismo efecto que el webhook equivalente:
  - aprobado → misma ruta que `SALE_APPROVED`: `OfertasService.aceptar(pago.ofertaId)` (con su
    transacción: oferta `aceptada`, hermanas `rechazada`, solicitud a `ejecucion` +
    `trabajadorAsignado`, y sus notificaciones) y `Pago` → `retenido` + notificación
    `pago_aprobado` al cliente. Si `aceptar` falla (oferta expirada, ya no existe, etc.) →
    `pendiente_reconciliacion_manual`, igual que hoy en el webhook.
  - rechazado → misma ruta que `SALE_REJECTED`: `Pago` → `rechazado` + notificación
    `pago_rechazado` al cliente.
  - No es una copia: webhook y resolución manual llaman a la misma lógica compartida.
- Queda registrado **quién** resolvió, **cuándo** y **qué** eligió.
- Solo usuarios con rol `admin` pueden listar y resolver; cualquier otro rol recibe `403`.

### Webhooks tardíos

- Sobre un `Pago` en `sin_confirmar` (sin resolución manual): el webhook lo resuelve igual que si
  estuviera en `pendiente`.
- Sobre un `Pago` ya resuelto manualmente: ver "Webhook después de una resolución manual" en
  Proposed Approach. En ningún caso un webhook deshace silenciosamente lo que hizo un admin, ni se
  ignora silenciosamente un webhook que lo contradice.

### Ruido aceptado (documentado)

- Bold puede seguir reintentando el webhook después de 10 minutos, así que habrá pagos que pasen a
  `sin_confirmar`, generen notificaciones y se resuelvan solos poco después con el webhook real.
  El usuario acepta ese ruido a cambio de un umbral corto.

## Non-Goals / Out of Scope

- Consultar a Bold (`BoldPaymentProvider.consultarEstado`) desde el detector o desde la vista
  admin, ni para resolver ni como dato informativo. El admin concilia mirando el panel de Bold.
- Canales externos (email, SMS, Slack, etc.) o alertas solo-log.
- Reintentar automáticamente el cobro o crear un nuevo `Pago` en nombre del cliente.
- Reembolsar desde la vista admin. Si el admin marca rechazado un pago que Bold sí cobró (o resuelve
  un conflicto), la devolución del dinero sigue siendo manual en el panel de Bold, igual que hoy en
  disputas.
- Resolver desde la vista admin pagos en otros estados (`retenido`, `rechazado`, `liberado`,
  `reembolsado`, `pendiente_reconciliacion_manual`), ni revertir una resolución manual ya hecha.
- Revertir automáticamente la aceptación de una oferta / la solicitud en `ejecucion` cuando un
  webhook contradice una resolución manual aprobada.
- Un panel general de pagos (historial completo, búsqueda, filtros por fecha/cliente, exportar).
  La vista solo muestra los pagos por resolver.
- Limpiar/borrar o cambiar de estado los `pendiente` abandonados — se ignoran.
- Monitorear otros fallos de Bold (reembolsos fallidos, errores de `crearIntento`, etc.).

## Proposed Approach

**Detección:** job periódico dentro del mismo proceso Nest, con `@nestjs/schedule` (hoy no hay
scheduler), cada 5–10 minutos (valor exacto lo fija Plan Mode). Si `MONITOREO_PAGOS_ACTIVO` es
`'true'`, busca `Pago` `pendiente` con `createdAt` de más de 10 minutos, aplica las reglas de
candidato y por cada candidato lo pasa a `sin_confirmar` y emite las notificaciones.

**Interruptor `MONITOREO_PAGOS_ACTIVO`:** se lee vía `ConfigService` en cada corrida (no al cargar
el módulo — mismo cuidado que `FEATURE_BOTON_PAGOS` y el gotcha de `JWT_SECRET` en `CLAUDE.md`).
**Default: apagado** (solo corre con `'true'` exacto), para que un deploy sin la variable no empiece
a mover pagos de estado ni a notificar a usuarios reales sin que alguien lo decida. El interruptor
solo controla el job: el listado y la resolución manual de admin funcionan siempre.

**Nuevo estado `sin_confirmar`:**
- Significa "pasó el umbral sin webhook; no sabemos si Bold cobró; requiere revisión". Distinto de
  `pendiente_reconciliacion_manual` ("sabemos que hubo un desenlace de dinero que requiere acción
  humana").
- **No** está en `ESTADOS_TERMINALES`, para que un webhook tardío todavía lo resuelva.
- No es `pendiente`, así que el detector no lo vuelve a levantar.

**Criterio del listado admin:** `sin_confirmar` **más** los `pendiente` con más de 10 minutos que
cumplan las mismas reglas de candidato del detector. Así la vista sirve aunque el job esté apagado,
sin mostrar la masa de intentos abandonados (API Pagos en Línea sin `boldReferenceId`, botones
viejos no más recientes).

**Resolución manual permitida sobre:** exactamente los pagos que cumplen el criterio del listado —
`sin_confirmar`, o `pendiente` con más de 10 minutos que cumpla las reglas de candidato del
detector. Cualquier otro pago (otro estado, `pendiente` reciente o no candidato) → `409` sin
ningún efecto.

**Lógica compartida webhook / manual:** la parte de `procesarWebhook` que hoy aplica `SALE_APPROVED`
y `SALE_REJECTED` (aceptar oferta con fallback a `pendiente_reconciliacion_manual`, cambio de
estado, notificación al cliente) se convierte en una única lógica que usan tanto el webhook como la
resolución manual. La resolución manual además registra los datos de auditoría.

**Auditoría — campos nuevos en `Pago`** (nullable, requieren migración):
- `resueltoManualmentePor: string | null` — username del admin.
- `resueltoManualmenteEn: Date | null`.
- `resolucionManual: 'aprobado' | 'rechazado' | null` — lo que eligió el admin (el `estado`
  resultante puede diferir, p. ej. `pendiente_reconciliacion_manual` si `aceptar` falló).
- `conflictoWebhook: string | null` — se llena si después llega un webhook que contradice la
  resolución (ver abajo), con el tipo de evento recibido (`SALE_APPROVED`/`SALE_REJECTED`).

**Webhook después de una resolución manual** (el `Pago` tiene `resueltoManualmentePor`):
- **Coincide** con lo que decidió el admin (manual aprobado + `SALE_APPROVED`, o manual rechazado +
  `SALE_REJECTED`): se ignora (idempotente). Si el webhook trae `payment_id` y el pago no tenía
  `boldReferenceId`, se guarda para trazabilidad.
- **Contradice** (manual aprobado + `SALE_REJECTED`: se aceptó la oferta sin cobro; o manual
  rechazado + `SALE_APPROVED`: Bold cobró y la oferta no se aceptó): el `Pago` pasa a
  `pendiente_reconciliacion_manual`, se registra `conflictoWebhook`, se loggea como error y se
  notifica a todos los admins. **No** se revierte ni se aplica nada automáticamente sobre
  oferta/solicitud — lo resuelve un humano (reembolso en Bold o seguimiento con el cliente).
- En ambos casos se responde `200` a Bold (como hoy con eventos ya procesados), para que no siga
  reintentando.
- Esto requiere que el chequeo de `ESTADOS_TERMINALES` en `procesarWebhook` distinga los pagos
  resueltos manualmente, en vez de ignorar cualquier terminal en bloque. Los pagos resueltos por
  webhook siguen con la idempotencia actual sin cambios.
- Concurrencia (admin resuelve justo cuando llega el webhook): la transición desde
  `pendiente`/`sin_confirmar` debe ser atómica, de modo que solo uno de los dos "gane" y el otro
  caiga en las reglas de arriba. El mecanismo lo define Plan Mode.

**Contrato frontend/backend:**
- `GET /pagos/admin/por-resolver` — `JwtAuthGuard` + `RolesGuard` + `@Roles('admin')`. Devuelve
  una lista ordenada por antigüedad (más viejo primero) de objetos con: `id`, `metodo`, `estado`,
  `monto`, `ordenId`, `boldReferenceId`, `ofertaId`, `solicitudId`, `clienteUsername`,
  `trabajadorUsername`, `createdAt`. Sin paginación en v1 (volumen esperado bajo).
- `PATCH /pagos/:id/resolver-manual` — mismos guards. Body `{ resultado: 'aprobado' | 'rechazado' }`.
  Responde el `Pago` actualizado. `404` si no existe, `409` sin efectos si no cumple el criterio
  del listado.
- `GET /pagos/:id/estado` (cliente) puede devolver `sin_confirmar`.
- `POST /pagos/intentos` y `POST /pagos/boton` pueden responder `409` con el mensaje de "ya hay un
  pago en verificación".

Tipos nuevos de notificación (nombres tentativos): `pago_sin_confirmar` (cliente y trabajador),
`pago_sin_confirmar_admin` y `pago_conflicto_webhook_admin` (admins).

## Backend Impact

- `server/src/pagos/pago.entity.ts`: `'sin_confirmar'` en `PagoEstado`; columnas
  `resueltoManualmentePor`, `resueltoManualmenteEn`, `resolucionManual`, `conflictoWebhook` →
  **migración** nueva en `server/src/database/migrations/`.
- `server/src/pagos/pagos.service.ts`:
  - detector (reglas de candidato, marcar `sin_confirmar`, notificar);
  - extraer la aplicación de aprobado/rechazado de `procesarWebhook` a lógica compartida;
  - `procesarWebhook`: aceptar `sin_confirmar` igual que `pendiente`; nuevo manejo de pagos
    resueltos manualmente (coincide → ignorar; contradice → `pendiente_reconciliacion_manual` +
    alerta admin);
  - listado admin y resolución manual con auditoría;
  - `validarOfertaParaPago`: `409` si existe un `Pago` `sin_confirmar` para la oferta (aplica a
    `crearIntento` y `crearPagoBoton`).
  - `ejecutarPago` sigue exigiendo `pendiente` (no cambia).
- `server/src/pagos/pagos.controller.ts`: `GET /pagos/admin/por-resolver` y
  `PATCH /pagos/:id/resolver-manual`, con `RolesGuard` + `@Roles('admin')` (mismo patrón que
  `PATCH /solicitudes/:id/resolver-disputa`). El admin se toma de `req.user`, no del body.
- `server/src/notificaciones/`: capacidad de notificar a "todos los usuarios con rol `admin`"
  (hoy no existe) — consultando `User` por `role: 'admin'`.
- `server/package.json` + `server/src/app.module.ts` (o `pagos.module.ts`): `@nestjs/schedule` y
  `ScheduleModule`.
- Configuración: `MONITOREO_PAGOS_ACTIVO` (`true`/`false`, default apagado), leída vía
  `ConfigService` en tiempo de ejecución. Agregarla a `server/.env.production.example` con un
  comentario sobre el default.
- **CI/CD** (`.github/workflows/deploy.yml`): mismo patrón que `FEATURE_BOTON_PAGOS` —
  `MONITOREO_PAGOS_ACTIVO: ${{ vars.MONITOREO_PAGOS_ACTIVO }}` como **GitHub Variable** (no
  Secret), sincronizada a `server/.env.production` en el servidor por el mismo bloque SSH, que solo
  escribe la línea si el valor no viene vacío (no pisa un valor puesto a mano).
- Tests: unit de `PagosService` (reglas de candidato, bloqueo, resolución manual, webhook
  coincide/contradice) y e2e de los endpoints admin (incluido `403` para no-admin).

## Frontend Impact

- `src/store/pagosStore.ts`: `"sin_confirmar"` en `PagoEstado`; acciones para el listado admin y
  la resolución manual (`apiFetch` con token).
- `src/hooks/usePagoPolling.ts`: reconocer `sin_confirmar` para que `PagoFlowDialog.tsx` y
  `BotonPagoBoldDialog.tsx` muestren "Estamos verificando tu pago; no lo reintentes". Si el
  polling sigue corriendo para captar una resolución posterior o se detiene lo define Plan Mode.
- `PagoFlowDialog.tsx` / `BotonPagoBoldDialog.tsx`: mostrar el mensaje del `409` "ya hay un pago en
  verificación" cuando el cliente intenta pagar una oferta bloqueada.
- **Vista admin nueva**: ruta `/admin/pagos` (página nueva, p. ej. `src/pages/AdminPagos.tsx`),
  envuelta en `<ProtectedRoute allow={["admin"]}>` como `/admin/solicitudes` en `src/App.tsx`.
  Tabla con los campos del contrato (antigüedad legible, monto en COP, link a
  `/admin/solicitudes/:id`), y botones "Marcar aprobado" / "Marcar rechazado" con diálogo de
  confirmación que explique la consecuencia (aprobado acepta la oferta y pasa la solicitud a
  ejecución; rechazado no). Tras resolver, refetch de la lista y toast con el estado resultante
  (incluido el caso `pendiente_reconciliacion_manual`).
- `src/pages/Dashboard.tsx` (rama admin): agregar acceso a "Pagos sin confirmar" junto al botón
  actual "Ir al panel de solicitudes".
- Notificaciones: los tipos nuevos se renderizan con el componente existente; las de admin enlazan
  a `/admin/pagos`.

## Open Questions

- Ninguna. Todas las preguntas fueron resueltas por el usuario antes de aprobar.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
