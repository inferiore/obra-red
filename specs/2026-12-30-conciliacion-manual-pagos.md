# Spec: Conciliación manual de pagos en `pendiente_reconciliacion_manual`

**Status:** implemented
**Date:** 2026-12-30
**Area:** both

Se apoya en tres specs ya implementados, sin rediseñarlos:
- `specs/2026-12-22-monitoreo-pagos-sin-confirmar.md`: página `/admin/pagos` (`src/pages/AdminPagos.tsx`),
  `GET /pagos/admin/por-resolver`, `PATCH /pagos/:id/resolver-manual`, campos de auditoría
  `resueltoManualmentePor`/`resueltoManualmenteEn`/`resolucionManual`/`conflictoWebhook` y
  `NotificacionesService.notificarAdmins`.
- `specs/2026-12-22-cancelacion-solicitud.md`: deja esta conciliación como follow-up explícito en
  sus Non-Goals; aporta `eventoWebhookTrasCancelacion`, los datos de cancelación en `Solicitud` y la
  oferta `abandonada` con su motivo.
- `specs/2026-12-22-aumento-valor-cobrado.md`: desglose `monto` = `montoBase` + `tarifaServicio` en
  `Pago`; en disputas el admin decide caso a caso si se devuelve la tarifa (Decision 8).

## Problem / Context

Varios flujos dejan un `Pago` en `pendiente_reconciliacion_manual` ("hubo, o pudo haber, un
movimiento de dinero que requiere acción humana"):

| Origen | Dónde ocurre hoy | Estado del pago antes |
|---|---|---|
| Disputa resuelta `mitad` (cualquier método) | `SolicitudesService.resolverPagoDeDisputa` | `retenido` |
| Disputa resuelta a favor del `cliente` con Botón de pagos | `SolicitudesService.resolverPagoDeDisputa` | `retenido` |
| Cancelación de una solicitud con pago en curso o retenido | `PagosService.moverAConciliacionPorCancelacion` | `pendiente` / `sin_confirmar` / `retenido` |
| Abandono del trabajador en `ejecucion` | mismo método, desde `SolicitudesService` | `retenido` |
| Webhook tardío sobre solicitud cancelada o con soft delete | `PagosService.manejarWebhookSolicitudCancelada` (llena `eventoWebhookTrasCancelacion`) | `pendiente` / `sin_confirmar` (o ya en conciliación) |
| Webhook que contradice una resolución manual | `PagosService.manejarWebhookTrasResolucionManual` (llena `conflictoWebhook`) | `retenido` / `rechazado` |
| `OfertasService.aceptar` falla después de un cobro aprobado | `PagosService.aplicarResultado` (fallback) | `pendiente` / `sin_confirmar` |

Un admin concilia ese dinero a mano: devuelve al cliente desde el panel de Bold y/o le paga al
trabajador por fuera de la app. La cuenta Bold es de persona natural y solo funciona "Botón de
pagos", que no tiene API de reembolso, así que **toda devolución es manual** y la app solo puede
registrarla.

Hoy la app no tiene ni listado ni acción para estos pagos:
- `/admin/pagos` solo lista `sin_confirmar` y `pendiente` candidatos (`listarPorResolver`).
  `pendiente_reconciliacion_manual` está en `ESTADOS_TERMINALES` y no aparece en ningún lado.
- El pago se queda en `pendiente_reconciliacion_manual` para siempre. No hay forma de saber cuáles
  ya se conciliaron, por cuánto, a quién ni quién lo hizo.
- El `Pago` no guarda **por qué** llegó a ese estado. Parte se puede deducir en lectura
  (`Solicitud.resolucionDisputa`, datos de cancelación, oferta `abandonada`,
  `eventoWebhookTrasCancelacion`, `conflictoWebhook`), pero el fallo de `aceptar` no deja rastro y
  no se sabe en qué estado estaba el pago antes (lo que dice si Bold confirmó el cobro).
- Cliente y trabajador reciben "el equipo revisará tu pago" y nunca se enteran del resultado.

Hechos del código que condicionan el diseño:
- En la app, `liberado` y `reembolsado` hoy significan desenlaces de flujos automáticos:
  `liberado` lo pone `liberarPagoPorFinalizacion` (cambio interno, el dinero queda en la cuenta de
  ObraRed y el pago al trabajador ocurre fuera de la app) y `reembolsado` lo pone
  `PagosService.reembolsar` (llamada real a Bold, solo API Pagos en Línea).
- `liberarPagoPorFinalizacion` y `resolverPagoDeDisputa` cambian el estado del pago **más reciente**
  de la solicitud con `marcarEstado`, sin mirar en qué estado está.
- Cliente y trabajador no leen el estado del `Pago` en sus vistas (`Perfil.tsx` lo deriva del estado
  de la solicitud), así que un estado nuevo afecta poco al frontend no-admin.
- Una solicitud puede tener varios `Pago` (abandono → pago nuevo); el pago viejo es el que queda en
  conciliación.

## Goals

### Listado "Por conciliar"

- Un admin ve en `/admin/pagos` una sección "Por conciliar" con **todos** los `Pago` en
  `pendiente_reconciliacion_manual`, del más viejo al más nuevo, incluidos los de solicitudes
  `cancelado` o con soft delete.
- Cada fila muestra lo necesario para conciliar contra el panel de Bold sin abrir otra pantalla:
  - identificación: `id`, `metodo`, `ordenId`, `boldReferenceId`, `createdAt`, link a
    `/admin/solicitudes/:id` (si la solicitud no tiene soft delete);
  - partes: `clienteUsername`, `trabajadorUsername` (de la oferta del pago);
  - montos: `monto`, `montoBase`, `tarifaServicio`;
  - **origen** (por qué llegó aquí), con su contexto: resolución de la disputa; quién canceló, rol,
    motivo y detalle; motivo y detalle del abandono; evento de webhook tardío
    (`SALE_APPROVED`/`SALE_REJECTED`); conflicto de webhook con la resolución manual previa;
  - **¿Bold confirmó el cobro?**: sí / no / desconocido, derivado del estado previo del pago y de los
    eventos registrados. Ej.: cancelación de un pago `pendiente` sin webhook posterior = desconocido
    (el admin debe mirar en Bold).

### Registrar conciliación

- Desde esa fila, el admin registra la conciliación con una de dos formas:
  - **Hubo cobro**: reparte el `monto` total cobrado en tres partes, enteros en COP y ≥ 0:
    `montoDevueltoCliente`, `montoPagadoTrabajador` y `montoRetenidoObraRed`. **Deben sumar
    exactamente `pago.monto`**. Con eso se cubren todos los casos pedidos: devolución total al
    cliente, devolución parcial, liberación total o parcial al trabajador y reparto con tarifa
    retenida.
  - **No hubo cobro** (Bold nunca cobró): los tres montos quedan en 0.
- Una **nota** es obligatoria siempre. Una **referencia** (id del reembolso en Bold, de la
  transferencia al trabajador, etc.; texto libre) es obligatoria cuando algún monto que sale
  (`montoDevueltoCliente` o `montoPagadoTrabajador`) es > 0.
- El resultado se clasifica (para mostrar y filtrar) a partir de los montos: `sin_cobro`,
  `reembolso_total` (todo al cliente), `liberado_total` (`montoBase` al trabajador, `tarifaServicio`
  a ObraRed, nada al cliente) o `repartido` (cualquier otra combinación).
- La UI pide confirmación mostrando el resumen antes de enviar.
- Queda registrado quién concilió, cuándo, los montos, la nota y la referencia.
- El pago pasa al nuevo estado terminal **`conciliado`** (ver Proposed Approach). Desaparece de
  "Por conciliar".
- Solo se puede conciliar un pago que está en `pendiente_reconciliacion_manual`. Cualquier otro
  estado responde `409` sin efectos. Dos admins que concilian a la vez: gana uno solo y el otro
  recibe `409`.
- Montos que no suman, negativos o no enteros, o falta de nota o referencia → `400` sin efectos.
- Solo el rol `admin` puede listar y conciliar. Cualquier otro rol recibe `403`.

### Notificaciones (in-app, vía `NotificacionesService`)

- Al conciliar, el **cliente** de la solicitud recibe el resultado con **su** monto. Ej.: "El equipo
  de ObraRed concilió tu pago: te devolvimos $X a tu medio de pago." o, con `sin_cobro`,
  "Confirmamos que no se hizo ningún cobro por esta solicitud."
- El **trabajador** de la oferta del pago recibe su resultado con **su** monto ("Se te pagaron $Y
  por esta solicitud" / "No corresponde pago por esta solicitud") **solo si el pago llegó a estar
  `retenido`** (es decir, `estadoAntesConciliacion = 'retenido'`, o el pago pasó por `retenido` antes
  de un conflicto). En `sin_cobro` se notifica solo al cliente.
- Ninguno de los dos ve el monto del otro ni la nota interna del admin.
- Copys tentativos; el tono final se ajusta en implementación sin cambiar el significado.

### Integridad con los demás flujos

- Un pago `conciliado` no lo modifica ningún otro flujo: ni `liberarPagoPorFinalizacion`, ni
  `resolverPagoDeDisputa`, ni `moverAConciliacionPorCancelacion`, ni un webhook. La excepción está
  en la regla de webhooks de abajo.
- Finalizar un trabajo (`liberarPagoPorFinalizacion`) y resolver una disputa
  (`resolverPagoDeDisputa`) **tampoco tocan un pago en `pendiente_reconciliacion_manual`**: se queda
  en conciliación hasta que un admin lo registre. Así ningún pago sale de la lista "Por conciliar"
  sin revisión (p. ej. el conflicto "manual aprobado + `SALE_REJECTED`", donde la solicitud sigue en
  `ejecucion` y antes terminaba en `liberado` al finalizar).
- Webhook que llega sobre un pago `conciliado`:
  - si es coherente con lo registrado, se ignora (200 a Bold);
  - si **contradice** lo registrado (se registró `sin_cobro` y llega `SALE_APPROVED`: Bold sí
    cobró), el pago **vuelve a `pendiente_reconciliacion_manual`** para conciliarlo de nuevo, se
    registra el evento en `conflictoWebhook`, se loggea como error con los datos de la conciliación
    anterior y se avisa a todos los admins. Los campos de la conciliación anterior se conservan
    hasta que se registre la nueva, que los reemplaza. Se responde 200 a Bold. El aviso se manda una
    sola vez por pago.

## Non-Goals / Out of Scope

- Ejecutar reembolsos o pagos al trabajador desde la app. La app **solo registra** lo que el admin
  hizo en Bold o por transferencia. Ninguna llamada nueva a Bold.
- Pagos al trabajador como funcionalidad (cuentas bancarias, dispersión). `montoPagadoTrabajador`
  es solo registro.
- Cambiar qué flujos llevan un pago a `pendiente_reconciliacion_manual`, o
  `resolverPagoDeDisputa` (sigue llamando a `reembolsar()` en disputa `cliente` con API Pagos en
  Línea).
- Editar, revertir o "re-abrir" a mano una conciliación ya registrada (corregir un error se hace en
  base de datos en v1).
- Una pestaña "Conciliados", historial o búsqueda de pagos conciliados, filtros, exportar o
  paginación. El resultado de una conciliación se ve en el detalle admin de la solicitud.
- Backfill de `origenConciliacion` para los pagos que ya están en `pendiente_reconciliacion_manual`:
  su contexto se deduce al leer.
- Llevar contabilidad de comisiones de Bold, IVA o facturación. Lo que ObraRed absorba va en
  `montoRetenidoObraRed` o en la nota.
- Reglas de reparto impuestas por el backend según el origen. La UI solo sugiere montos iniciales
  editables (ver Frontend Impact); el backend valida únicamente la suma y los campos.
- Un resultado "otro": los tres montos, "No hubo cobro" y la nota obligatoria cubren todos los
  casos.
- Arreglar la solicitud asociada cuando el pago no tenía cobro real (p. ej. conflicto "manual
  aprobado + `SALE_REJECTED`" deja la solicitud en `ejecucion` sin dinero). Conciliar cierra el
  pago; si la solicitud debe cancelarse, el admin usa `/cancelar`.
- Mostrar el resultado de la conciliación en vistas de cliente/trabajador más allá de la
  notificación.
- Email, push u otros canales.

## Proposed Approach

**Nuevo estado `conciliado`** en `PagoEstado`, terminal (en `ESTADOS_TERMINALES`). Significa "un
humano cerró a mano el destino del dinero; el detalle está en los campos de conciliación". No se
reutilizan `reembolsado`/`liberado` porque hoy significan desenlaces automáticos (llamada real a
Bold / liberación al finalizar), no cubren repartos ni `sin_cobro`, y mezclarlos borraría la
diferencia entre lo que hizo el sistema y lo que registró un humano. Como cliente y trabajador no
leen el estado del `Pago`, el impacto fuera del panel admin es mínimo.

**Origen persistido.** Campo nuevo `origenConciliacion` en `Pago`, que se llena en cada punto que
hoy pasa un pago a `pendiente_reconciliacion_manual`: `disputa_mitad`, `disputa_cliente`,
`cancelacion`, `abandono`, `webhook_tras_cancelacion`, `conflicto_webhook` y `fallo_aceptar`. Junto
a él va `estadoAntesConciliacion` (el estado del que venía), que es lo que permite derivar "¿Bold
confirmó el cobro?". Si un pago ya en conciliación recibe otro evento (p. ej. cancelación y después
webhook tardío), se conserva el primer origen; los demás quedan visibles por los campos que ya
existen (`eventoWebhookTrasCancelacion`, `conflictoWebhook`). Las filas existentes quedan con origen
`null` y el listado muestra el contexto que pueda derivar en lectura (o "desconocido").

**Campos de conciliación en `Pago`** (nullable, migración nueva): `conciliadoPor`,
`conciliadoEn`, `resultadoConciliacion` (`sin_cobro | reembolso_total | liberado_total |
repartido`), `montoDevueltoCliente`, `montoPagadoTrabajador`, `montoRetenidoObraRed`,
`referenciaConciliacion` y `notaConciliacion`.

**Atomicidad.** La conciliación es un UPDATE condicional `estado = 'pendiente_reconciliacion_manual'
→ 'conciliado'` (mismo patrón de reclamo que `aplicarResultado`); si no afecta una fila, `409`.
Notificaciones después del cambio, sin que un fallo al notificar tumbe la operación.

**Guardas en flujos existentes.** `liberarPagoPorFinalizacion` y `resolverPagoDeDisputa` no
sobrescriben un pago en `pendiente_reconciliacion_manual` ni en `conciliado`.
`manejarWebhookSolicitudCancelada` y el chequeo de terminales tratan `conciliado` como desenlace
cerrado, con la excepción de `SALE_APPROVED` sobre un `sin_cobro`, que lo reabre (Goals).

**Contrato frontend ↔ backend:**
- `GET /pagos/admin/por-conciliar` (`JwtAuthGuard` + `RolesGuard` + `@Roles('admin')`, declarado
  antes de las rutas con `:id`). Lista ordenada por `createdAt` ascendente con: `id`, `metodo`,
  `estado`, `monto`, `montoBase`, `tarifaServicio`, `ordenId`, `boldReferenceId`, `ofertaId`,
  `solicitudId`, `solicitudEliminada: boolean`, `clienteUsername`, `trabajadorUsername`, `createdAt`,
  `updatedAt`, `origenConciliacion`, `estadoAntesConciliacion`, `cobroConfirmado: 'si' | 'no' |
  'desconocido'` y un objeto `contexto` con lo que aplique: `resolucionDisputa`; `canceladaPor`,
  `canceladaRol`, `motivoCancelacion`, `motivoCancelacionDetalle`; `motivoAbandono`,
  `motivoAbandonoDetalle`; `eventoWebhookTrasCancelacion`; `conflictoWebhook`, `resolucionManual`,
  `resueltoManualmentePor`. Lee solicitudes con `withDeleted`. Sin paginación (volumen bajo).
- `PATCH /pagos/:id/conciliar` (mismos guards). Body:
  `{ huboCobro: boolean, montoDevueltoCliente, montoPagadoTrabajador, montoRetenidoObraRed,
  referencia?, nota }` (nombres finales los fija Plan Mode). El admin sale de `req.user`. Responde
  el `Pago` actualizado. `404` si no existe, `409` si no está en `pendiente_reconciliacion_manual`,
  `400` por validación.
- `GET /pagos/admin/por-solicitud/:solicitudId` gana los campos de conciliación, para que
  `AdminSolicitudDetail` muestre el resultado si el pago más reciente está `conciliado`.
- Tipos de notificación nuevos (tentativos): `pago_conciliado` (cliente y trabajador).

## Backend Impact

- `server/src/pagos/pago.entity.ts`: `'conciliado'` en `PagoEstado`; columnas
  `origenConciliacion`, `estadoAntesConciliacion` y los campos de conciliación → **migración** nueva
  en `server/src/database/migrations/`.
- `server/src/pagos/pagos.service.ts`:
  - `conciliado` en `ESTADOS_TERMINALES`;
  - registrar origen y estado previo en `moverAConciliacionPorCancelacion` (distinguiendo
    cancelación de abandono, o recibiendo el origen como parámetro), en el fallback de
    `aplicarResultado` (`fallo_aceptar`), en `manejarWebhookSolicitudCancelada` y en
    `manejarWebhookTrasResolucionManual`;
  - `listarPorConciliar()` y `conciliar(pagoId, dto, adminUsername)` con validaciones, reclamo
    atómico y notificaciones;
  - manejo de webhooks sobre pagos `conciliado` (coherente → ignorar; `SALE_APPROVED` sobre
    `sin_cobro` → volver a `pendiente_reconciliacion_manual` + `conflictoWebhook` + aviso a admins);
  - notificar al trabajador solo si el pago llegó a `retenido`;
  - `desgloseAdminPorSolicitud` con los campos de conciliación.
- `server/src/pagos/pagos.controller.ts` + DTO nuevo (`dto/conciliar-pago.dto.ts`, con
  `class-validator`): las dos rutas admin.
- `server/src/solicitudes/solicitudes.service.ts`: `resolverPagoDeDisputa` pasa el origen
  (`disputa_mitad`/`disputa_cliente`) al mover a conciliación; el abandono pasa `abandono`;
  `liberarPagoPorFinalizacion` y `resolverPagoDeDisputa` no tocan un pago en
  `pendiente_reconciliacion_manual` ni `conciliado`.
- Notificaciones: tipo `pago_conciliado`.
- Tests: `pagos.service.spec.ts` (suma exacta, `sin_cobro`, referencia obligatoria, `409` por estado
  y por carrera, origen registrado en cada flujo, webhook sobre `conciliado` coherente/contradictorio,
  guardas en finalizar/disputa) y e2e de los endpoints (`403` no-admin).

## Frontend Impact

- `src/store/pagosStore.ts`: `"conciliado"` en `PagoEstado`; tipo `PagoPorConciliar`; acciones
  `fetchPorConciliar()` y `conciliar(id, datos)`; campos de conciliación en `PagoDeSolicitudAdmin`.
- `src/pages/AdminPagos.tsx`: dos pestañas (`src/components/ui/tabs`), "Sin confirmar" (lo actual) y
  "Por conciliar" (con contador). El título de la página pasa a algo como "Pagos". Cada fila de
  "Por conciliar" muestra origen + contexto, "¿Bold cobró?", partes y desglose de montos, y un botón
  "Registrar conciliación".
- Diálogo nuevo (p. ej. `src/components/ConciliarPagoDialog.tsx`): selector "Hubo cobro / No hubo
  cobro"; los tres montos con atajos ("Todo al cliente", "Precio al trabajador + tarifa a
  ObraRed"); suma en vivo contra el total y botón deshabilitado si no cuadra; nota (siempre) y
  referencia (obligatoria solo si sale dinero); paso de confirmación con el resumen.
  **Valores iniciales sugeridos según el origen**, siempre editables y solo en la UI:
  `disputa_mitad` → 50/50 del `montoBase` entre cliente y trabajador, `tarifaServicio` a ObraRed;
  `disputa_cliente`, `cancelacion` y `abandono` → todo al cliente; `webhook_tras_cancelacion` con
  `SALE_REJECTED` → "No hubo cobro"; sin origen o cualquier otro caso → sin sugerencia. Tras conciliar: toast, refetch y la fila desaparece.
- `src/pages/AdminSolicitudDetail.tsx`: en el bloque "Pago", si el pago está `conciliado`, mostrar
  el resultado (montos, quién, cuándo, referencia y nota).
- `src/pages/Dashboard.tsx` (rama admin): el acceso existente a `/admin/pagos` sigue sirviendo.
  Opcional: el contador de "por conciliar".
- Notificaciones `pago_conciliado`: se renderizan con el componente existente y siguen el patrón de
  click de `specs/2026-09-26-notificaciones-click.md`.
- Tests: `AdminPagos` (pestañas, listado) y el diálogo (validación de suma y de campos
  obligatorios).

## Open Questions

Ninguna. Todas las preguntas quedaron resueltas con el usuario (se aceptaron las nueve
recomendaciones; las decisiones están reflejadas en Goals, Non-Goals, Proposed Approach y Frontend
Impact).

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
