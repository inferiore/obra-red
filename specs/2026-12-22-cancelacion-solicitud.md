# Spec: Cancelación de solicitud (cliente, trabajador asignado y admin) con conciliación manual y notificaciones

**Status:** implemented
**Date:** 2026-12-22
**Area:** both

Depende de dos specs ya aprobados, que esta spec usa sin rediseñarlos:
- `specs/2026-12-22-eliminar-tomar-trabajo.md`. Aporta el soft delete de `Solicitud`
  (`@DeleteDateColumn() deletedAt`) y elimina `PATCH /solicitudes/:id/estado` (lo reemplazan
  `/publicar` y `/aprobar`).
- `specs/2026-12-22-monitoreo-pagos-sin-confirmar.md`. Aporta el estado de Pago `sin_confirmar`, la
  capacidad de notificar a todos los admins, la lógica compartida webhook/resolución manual y la
  página admin `/admin/pagos`.

## Problem / Context

Hoy la única forma de "cancelar" una solicitud es `SolicitudesService.eliminar`
(`DELETE /solicitudes/:id`, ver `specs/2026-10-19-eliminar-solicitud-publicada.md`, `implemented`):

- Es un **borrado físico** de la fila (`repo.remove`) junto con sus ofertas
  (`ofertasService.eliminarPorSolicitud`).
- Solo puede hacerlo el cliente dueño, y solo si no hay `trabajadorAsignado` ni oferta `aceptada`.
- No notifica a nadie: los trabajadores con ofertas `pendiente` ven que la solicitud desaparece sin
  ningún aviso.
- Ignora los pagos en curso. Si el cliente borra una solicitud con un checkout de Bold abierto
  (`Pago` `pendiente`), un `SALE_APPROVED` que llegue después hace fallar `OfertasService.aceptar`
  y el pago queda en `pendiente_reconciliacion_manual` sin que ningún admin se entere.

Cuando el webhook `SALE_APPROVED` ya movió la solicitud a `ejecucion` y el `Pago` a `retenido`, **no
existe ninguna salida**: el cliente no puede cancelar, el trabajador no puede abandonar y el admin
no tiene ninguna acción. El diagrama Mermaid del flujo (orden → finalización) modela una rama de
cancelación con conciliación después del pago que no existe en el código.

Hechos del código y de los specs aprobados que condicionan este diseño:
- `SolicitudEstado`: `borrador | publicado | ejecucion | revision | corrigiendo | disputa |
  finalizado`. No existe `cancelado`.
- `OfertaEstado`: `pendiente | aceptada | rechazada`. `OfertasService.crear` solo impide ofertar si
  el trabajador tiene otra oferta `pendiente` vigente, así que alguien con una oferta `rechazada`
  puede volver a ofertar.
- `PagoEstado` hoy: `pendiente | aprobado | rechazado | retenido | liberado | reembolsado |
  pendiente_reconciliacion_manual`. El spec de monitoreo añade `sin_confirmar`.
  `pendiente_reconciliacion_manual` está en `ESTADOS_TERMINALES` de `pagos.service.ts`, así que hoy
  `procesarWebhook` ignora en silencio cualquier webhook que llegue sobre un pago en ese estado.
- `PagosService.findBySolicitud` devuelve el `Pago` más reciente de la solicitud (`createdAt DESC`),
  que es el que usan `liberarPagoPorFinalizacion` y `resolverPagoDeDisputa`.
- Con el soft delete, `findOne` y `find` excluyen las filas con `deletedAt`: una solicitud con soft
  delete devuelve 404 en todos los endpoints y desaparece de `GET /solicitudes`.
- La solicitud en `ejecucion` sin `Pago` (el antiguo "Tomar trabajo") deja de ser posible por el spec
  de eliminar Tomar trabajo, que además aplica soft delete a las filas que quedaron de ese flujo.
- Las notificaciones de `SolicitudesService` pasan por su helper privado `notificar`, que nunca deja
  que un fallo al notificar tumbe la operación principal. Se mantiene ese patrón.

## Goals

### 1. Matriz de cancelación (quién, en qué estado, con qué resultado)

"Pago confirmado" significa que la solicitud tiene un `Pago` `retenido`, es decir, Bold cobró y la
oferta se aceptó. "Pago en curso" significa un `Pago` `pendiente` o `sin_confirmar`.

| Estado actual | ¿Tiene ofertas? | Pago | Quién puede | Resultado en la solicitud | Ofertas | Pago |
|---|---|---|---|---|---|---|
| `borrador` | no (no puede tenerlas) | ninguno | cliente dueño, admin | **borrado físico**, igual que hoy | — | — |
| `publicado` | **no** | ninguno | cliente dueño, admin | **borrado físico**, igual que hoy | — | — |
| `publicado` | **sí** (al menos una, de cualquier estado) | ninguno, o `rechazado`/`pendiente_reconciliacion_manual` previos | cliente dueño, admin | **soft delete** (`deletedAt`) + datos de cancelación | `pendiente` → `rechazada` | sin cambios |
| `publicado` | sí | **en curso** (`pendiente`/`sin_confirmar`) | cliente dueño, admin | **soft delete** + datos de cancelación | `pendiente` → `rechazada` | → `pendiente_reconciliacion_manual` (ver §4) |
| `ejecucion` | sí (una `aceptada`) | `retenido` | cliente dueño, admin | estado **`cancelado`** visible | la `aceptada` se queda `aceptada` (historial) | → `pendiente_reconciliacion_manual` |
| `ejecucion` | sí | `retenido` | **trabajador asignado** (abandono) | **vuelve a `publicado`** (ver §2) | la `aceptada` → **`abandonada`** | → `pendiente_reconciliacion_manual` |
| `revision`, `corrigiendo` | sí | `retenido` | **solo admin** | `cancelado` | sin cambios | → `pendiente_reconciliacion_manual` |
| `revision`/`corrigiendo` sin `Pago` (filas viejas que ya pasaron de `ejecucion`) | — | ninguno | solo admin | `cancelado` | sin cambios | — |
| `disputa` | — | — | **nadie**: el admin primero usa `resolver-disputa` | `409` | — | — |
| `finalizado`, `cancelado` | — | — | nadie | `409` | — | — |

Reglas que se derivan de la matriz:
- El cliente puede cancelar **solo hasta `ejecucion`**, incluida. En `revision`/`corrigiendo` sus
  únicas opciones son aprobar, pedir corrección o abrir disputa. En `disputa` no puede cancelar.
- En `ejecucion` el cliente puede cancelar **en cualquier momento**, sin límite por hitos (ya haya
  código de verificación usado, evidencias subidas o el tiempo que sea).
- El trabajador asignado puede abandonar **solo en `ejecucion`**. En `corrigiendo`, `revision` y
  `disputa` no puede.
- El admin puede cancelar cualquier solicitud que no esté `finalizado`, `cancelado` ni `disputa`. Una
  `disputa` se cierra con `resolver-disputa`, y `/cancelar` responde `409` en ese estado. En los
  estados sin trabajador (`borrador`/`publicado`) aplica la misma matriz que al cliente.
- El cliente tiene **un solo botón "Cancelar"**. Por dentro, `/cancelar` hace el borrado físico si la
  solicitud no tiene ofertas (igual que hoy, sin notificar a nadie, tampoco a los admins) y soft
  delete si tiene ofertas.
- Ninguna cancelación llama a `reembolsar()` para ningún método de pago. Todo dinero cobrado o
  posiblemente cobrado termina en `pendiente_reconciliacion_manual`, y un admin lo concilia a mano
  desde el panel de Bold. Es el admin quien decide, fuera de la app, si el trabajador recibe algo.
- Una solicitud `cancelado` es de solo lectura. No acepta ofertas, pagos, evidencias, corrección,
  disputa, `aprobar` ni `publicar`, y su chat queda **de solo lectura**: se ve el historial, pero no
  se pueden enviar mensajes nuevos. Cliente, trabajador asignado y admin la
  siguen viendo, con quién la canceló, cuándo y el motivo.
- Una solicitud con soft delete desaparece para todos, igual que define el spec de eliminar Tomar
  trabajo. Los datos de cancelación quedan en la fila para auditoría en base de datos, pero no hay
  vista que los muestre (ver Non-Goals).

### 2. Abandono por el trabajador asignado

- El trabajador asignado puede abandonar una solicitud **solo en `ejecucion`**. La solicitud **vuelve
  a `publicado`** para que otro trabajador la tome:
  - `trabajadorAsignado` → `null`.
  - `codigoVerificacion` → `null`. El nuevo se genera cuando se acepte la próxima oferta, porque
    `OfertasService.aceptar` ya lo genera hoy.
  - `correcciones` y `correccionesCount` se reinician. En `ejecucion` normalmente ya están en cero,
    pero se reinician por seguridad.
- **Las evidencias del trabajador que abandonó se conservan como prueba para la conciliación**:
  `evidenciaNota` y los archivos en `files` que hoy se asocian por `object`/`objectId` a la
  solicitud. Ni el nuevo trabajador ni el flujo normal de la solicitud las ven. Pasan a quedar
  vinculadas al intento abandonado (la oferta `abandonada`) en vez de a la solicitud. Las pueden
  consultar **el admin** (detalle admin) **y el cliente dueño** (en su vista de la solicitud, como
  "intento anterior abandonado"). Ni el nuevo trabajador ni ningún otro trabajador las ven. La
  solicitud vuelve a `publicado` sin evidencias propias. Plan Mode decide el mecanismo de
  re-vinculación.
- La oferta que estaba `aceptada` pasa a un nuevo `OfertaEstado` **`abandonada`**, no a `rechazada`,
  para no confundir "el cliente no la eligió" con "el trabajador la abandonó después de que le
  pagaran". Guarda motivo, detalle y fecha del abandono.
- Las demás ofertas que se rechazaron al aceptar siguen `rechazada`. Sus trabajadores pueden volver a
  ofertar porque la solicitud vuelve a `publicado` (`OfertasService.crear` solo bloquea por una
  `pendiente`).
- El trabajador que abandonó **sí puede volver a ofertar** en esa misma solicitud, con las reglas
  normales de `OfertasService.crear`. Si el cliente lo vuelve a elegir, es un intento nuevo, con un
  `Pago` nuevo.
- **Marca de abandono previo.** Cuando ese trabajador vuelve a ofertar, el cliente ve en esa oferta
  la marca **"Este trabajador abandonó esta solicitud antes"**:
  - Se deriva en lectura, no se guarda. Una oferta lleva la marca si existe en la misma solicitud otra
    oferta del mismo `trabajadorUsername` en estado `abandonada`.
  - El backend la calcula dentro de la misma consulta por solicitud que ya hacen
    `OfertasService.findBySolicitud` / `findBySolicitudIds`, sin consultas extra por oferta.
  - Se expone como un booleano en la oferta enriquecida (nombre tentativo `abandonoPrevio`), al lado
    de `nombre`/`calificacion`/`verificado`.
  - Se muestra al cliente en **`OfertasDialog`**, en la tarjeta de esa oferta. El trabajador no ve la
    marca sobre su propia oferta.
  - No afecta `calcularScore`/`ordenarPorMejor`, que no cambian.
- **El cliente vuelve a pagar.** Al aceptar una nueva oferta se crea un **`Pago` nuevo** por el flujo
  normal (API Pagos en Línea o Botón). El `Pago` anterior queda en `pendiente_reconciliacion_manual`
  y un admin lo reembolsa o reparte a mano. Como `findBySolicitud` devuelve el pago más reciente,
  `liberarPagoPorFinalizacion` y la resolución de disputas operan sobre el nuevo pago y no tocan el
  viejo.

### 3. Motivo obligatorio

Toda cancelación o abandono exige un motivo de una **lista cerrada por rol** más `otro`. Con `otro`,
el texto libre es obligatorio. Con los demás motivos se permite un detalle opcional. Si el motivo no
corresponde al rol, o falta el texto de `otro`, la respuesta es `400`.

| Rol | Código | Texto mostrado |
|---|---|---|
| cliente | `ya_no_necesito` | Ya no necesito el servicio |
| cliente | `resolvi_por_otro_medio` | Lo resolví por otro medio |
| cliente | `ofertas_no_convencen` | Las ofertas no me convencen (precio/plazo) |
| cliente | `trabajador_no_se_presento` | El trabajador no se presentó o no responde |
| cliente | `problema_con_trabajador` | Tuve un problema con el trabajador |
| cliente | `otro` | Otro (texto libre) |
| trabajador | `sin_disponibilidad` | No tengo disponibilidad para hacerlo |
| trabajador | `trabajo_distinto` | El trabajo es distinto a lo descrito |
| trabajador | `cliente_no_responde` | El cliente no responde o no da acceso al lugar |
| trabajador | `motivo_personal` | Motivo personal o de salud |
| trabajador | `otro` | Otro (texto libre) |
| admin | `duplicada_o_prueba` | Solicitud duplicada o de prueba |
| admin | `incumple_terminos` | Fraude o incumplimiento de términos |
| admin | `pedido_por_soporte` | A pedido del cliente o del trabajador vía soporte |
| admin | `problema_de_pago` | Problema con el pago |
| admin | `otro` | Otro (texto libre) |

El motivo (el texto mostrado, más el detalle si lo hay) **aparece en el texto de las
notificaciones**.

Como el cliente usa un solo botón "Cancelar", también se pide motivo cuando el resultado es borrado
físico (sin ofertas). Ese motivo se valida pero no se guarda, porque la fila desaparece, y no
genera ninguna notificación.

### 4. Pagos en curso y webhooks tardíos

- Se **permite** cancelar con un `Pago` `pendiente` o `sin_confirmar`. Al cancelar, ese pago pasa a
  `pendiente_reconciliacion_manual`. Como sale de `pendiente`/`sin_confirmar`, el detector del spec
  de monitoreo deja de tomarlo y deja de aparecer en el listado "por resolver" de `/admin/pagos`.
- Un webhook (`SALE_APPROVED` o `SALE_REJECTED`) que llegue después para un pago cuya solicitud está
  `cancelado` o con soft delete **nunca reactiva nada**: no llama a `OfertasService.aceptar` ni
  cambia la solicitud ni las ofertas. En cambio:
  - deja el pago en `pendiente_reconciliacion_manual`;
  - guarda `boldReferenceId` si llega y no estaba, y registra el evento recibido (`SALE_APPROVED` o
    `SALE_REJECTED`) para que el admin sepa si Bold cobró;
  - avisa a **todos los admins**. Para `SALE_APPROVED`: "Bold cobró un pago de una solicitud
    cancelada: hay que reembolsar a mano". Para `SALE_REJECTED`: "No hubo cobro, se puede cerrar
    sin reembolso".
  - Responde `200` a Bold.
- Esto implica que el chequeo de `ESTADOS_TERMINALES` en `procesarWebhook` deje pasar estos pagos en
  vez de ignorarlos en bloque. Es el mismo tipo de excepción que el spec de monitoreo ya introduce
  para los pagos resueltos a mano, y se implementa dentro de la misma lógica compartida
  webhook/manual, no en paralelo.
- Una carrera entre la cancelación y la resolución del pago (el webhook o el admin resuelven justo al
  cancelar) se trata igual que la del spec de monitoreo: la transición del pago es atómica y gana
  una sola. Si gana la aprobación del pago antes de que se confirme la cancelación, la solicitud ya
  está en `ejecucion` con `retenido`, y la cancelación se evalúa contra ese estado nuevo según la
  matriz. El mecanismo lo decide Plan Mode.

### 5. Notificaciones (in-app, vía `NotificacionesService`)

Todas incluyen el motivo. Quien ejecuta la acción no recibe su propia notificación.

| Evento | Destinatarios |
|---|---|
| Cancelación con borrado físico (sin ofertas) | nadie, igual que hoy |
| Cancelación (soft delete o `cancelado`) | trabajador asignado (si lo hay); cada trabajador cuya oferta `pendiente` pasó a `rechazada`; cliente (si canceló un admin); **todos los admins** |
| Abandono del trabajador | cliente ("el trabajador abandonó; tu solicitud volvió a publicarse y tu pago queda en revisión del equipo"); **todos los admins** |
| Cualquier cancelación o abandono que deje un pago en `pendiente_reconciliacion_manual` | el mensaje al cliente aclara que el dinero lo revisa el equipo de ObraRed a mano (sin reembolso automático) |
| Webhook tardío sobre una solicitud cancelada | todos los admins (§4) |

Tipos nuevos (nombres tentativos): `solicitud_cancelada`, `oferta_rechazada_por_cancelacion`,
`solicitud_abandonada`, `solicitud_cancelada_admin` y `pago_solicitud_cancelada_admin`. Para
notificar a los admins se reutiliza la capacidad "notificar a todos los `admin`" del spec de
monitoreo. Las notificaciones que apuntan a una solicitud con soft delete llevan a un 404, igual que
acepta el spec de eliminar Tomar trabajo para sus filas.

## Non-Goals / Out of Scope

- **Reembolso automático** para cualquier método. Ninguna cancelación llama a `reembolsar()`, ni
  siquiera con API Pagos en Línea. `resolverPagoDeDisputa` no cambia.
- **Ampliar `/admin/pagos` para conciliar `pendiente_reconciliacion_manual`**, es decir, una acción
  para marcar un pago como reembolsado o liquidado a mano. Queda como follow-up. Hoy esa página solo
  lista y resuelve `sin_confirmar`/`pendiente`. Mientras tanto el admin se entera por notificación y
  concilia en el panel de Bold.
- Reembolsos parciales, penalidades o compensaciones automáticas al trabajador. Lo decide el admin
  fuera de la app.
- Una vista admin de solicitudes con soft delete o canceladas por soft delete (ya es Non-Goal en el
  spec de eliminar Tomar trabajo).
- "Des-cancelar" o restaurar una solicitud cancelada.
- Que la contraparte tenga que aprobar la cancelación. Es unilateral e inmediata.
- Efectos en reputación o calificación por cancelar o abandonar.
- Email o push. Solo notificaciones in-app.
- Cambiar cuándo existe un borrado físico: `borrador` y `publicado` sin ofertas siguen usando el
  `DELETE` actual tal cual.
- Cancelar una solicitud en `disputa`. La disputa se cierra solo con `resolver-disputa`.
- Mostrar las evidencias del trabajador que abandonó al nuevo trabajador, o reutilizarlas en el nuevo
  intento.

## Proposed Approach

**Endpoints:**
- `PATCH /solicitudes/:id/cancelar`. `JwtAuthGuard`; rol e identidad vienen de `req.user`. Body
  `{ motivo, detalle? }`. Lo pueden usar el cliente dueño y el admin. Según la matriz, aplica soft
  delete o borrado físico (respuesta `204`) o pasa a `cancelado` (respuesta `200` con la
  `Solicitud`). Sin ofertas (`borrador`, o `publicado` sin ofertas), hace por dentro el mismo borrado
  físico que `DELETE`. Errores: `403` si no tiene permiso para ese estado/rol, `404` si no existe o ya
  tiene soft delete, `409` si está `finalizado`, `cancelado` o `disputa`, y `400` si el motivo no es
  válido.
- `PATCH /solicitudes/:id/abandonar`. `JwtAuthGuard` + `RolesGuard` `@Roles('trabajador')` + chequeo
  de que sea el `trabajadorAsignado`. Body `{ motivo, detalle? }`. Responde `409` si el estado no es
  `ejecucion`, y `200` con la `Solicitud` ya en `publicado`.
- `DELETE /solicitudes/:id`: se mantiene solo para `borrador` o `publicado` sin ofertas. El admin
  también puede usarlo. Responde `409` si la solicitud tiene ofertas (cambio respecto de hoy, que las
  borra junto con la fila): con ofertas, el camino es `/cancelar`. El frontend del cliente deja de
  usarlo directamente porque pasa por el botón único "Cancelar".

**Atomicidad:** el cambio de solicitud, ofertas y pago de cada cancelación o abandono ocurre en una
sola transacción. Es el mismo criterio que la aceptación de oferta. Las notificaciones van después
del commit. No hay llamadas a Bold en este flujo.

**Modelo:**
- `SolicitudEstado` gana `cancelado`.
- `Solicitud` gana columnas nullable: `canceladaPor`, `canceladaRol`
  (`cliente | trabajador | admin`), `canceladaAt`, `motivoCancelacion` (código) y
  `motivoCancelacionDetalle`. Se llenan tanto en soft delete como en `cancelado`.
- `OfertaEstado` gana `abandonada`. `Oferta` gana `motivoAbandono`, `motivoAbandonoDetalle`,
  `abandonadaAt` y la `evidenciaNota` conservada del intento abandonado. Los archivos de evidencia se
  re-vinculan a esa oferta. Plan Mode decide si con un nuevo valor de `object` en `files` o de otra
  forma.
- `Pago` necesita poder registrar el evento de un webhook tardío sobre una solicitud cancelada. Plan
  Mode decide si reutiliza `conflictoWebhook` del spec de monitoreo o añade un campo propio.
- Las listas de motivos viven en un solo lugar compartido por backend (validación) y frontend
  (labels). La forma la decide Plan Mode.

**Contrato frontend ↔ backend:**
- `Solicitud` gana `estado: 'cancelado'` y los campos `canceladaPor?`, `canceladaRol?`,
  `canceladaAt?`, `motivoCancelacion?` y `motivoCancelacionDetalle?`.
- `Oferta` gana `estado: 'abandonada'` y sus campos de abandono.
- `PATCH /:id/cancelar` puede responder `204` (borrado físico o soft delete: el frontend la quita de
  la lista) o `200` (`cancelado`: el frontend la reemplaza).
- El detalle de una solicitud expone las ofertas `abandonada` con sus evidencias conservadas al admin
  y al cliente dueño. Las respuestas que ve cualquier trabajador no las incluyen.
- La oferta enriquecida gana `abandonoPrevio: boolean` (nombre tentativo), derivado como se describe
  en §2.

## Backend Impact

- `server/src/solicitudes/solicitud.entity.ts`: `cancelado` en `SolicitudEstado`; columnas de
  cancelación. La columna `deletedAt` ya la aporta el spec de eliminar Tomar trabajo.
- `server/src/ofertas/oferta.entity.ts`: `abandonada` en `OfertaEstado`; columnas de abandono.
- `server/src/pagos/pago.entity.ts`: el campo para el evento de un webhook tardío, si no se reutiliza
  `conflictoWebhook`.
- Una migración nueva en `server/src/database/migrations/`.
- `server/src/solicitudes/solicitudes.service.ts`: métodos de cancelación (incluida la delegación al
  borrado físico cuando no hay ofertas) y abandono (incluida la re-vinculación de evidencias) según la
  matriz. `eliminar` gana permiso para admin y el `409` cuando hay ofertas. Guardas contra `cancelado` en
  `/evidencias`, `/evidencia-disputa`, `/solicitar-correccion`, `/abrir-disputa`, `/resolver-disputa`,
  `/publicar`, `/aprobar` y `actualizar`.
- `server/src/solicitudes/solicitudes.controller.ts`: `PATCH :id/cancelar` y `PATCH :id/abandonar`.
- `server/src/ofertas/ofertas.service.ts`: rechazar las `pendiente` y marcar `abandonada` (dentro de la
  transacción). `crear` no cambia: ya rechaza todo lo que no esté `publicado` (así que `cancelado`
  queda cubierto) y permite re-ofertar al trabajador que abandonó. `findBySolicitud` y
  `findBySolicitudIds` no exponen las `abandonada` a trabajadores, y el helper `enriquecer()` calcula
  `abandonoPrevio` a partir de las ofertas ya cargadas de la solicitud.
- `server/src/files/`: re-vincular las evidencias del intento abandonado y restringir su lectura al
  admin y al cliente dueño.
- `server/src/pagos/pagos.service.ts`: `validarOfertaParaPago` rechaza las solicitudes `cancelado`
  (las de soft delete ya dan 404). La lógica compartida webhook/manual del spec de monitoreo gana la
  rama "solicitud cancelada o con soft delete" (§4), y su chequeo de `ESTADOS_TERMINALES` deja pasar
  esos pagos.
- `server/src/mensajes/`: bloquear el envío de mensajes en solicitudes `cancelado` (`409`); la lectura
  sigue permitida.
- Notificaciones: tipos nuevos y uso del "notificar a todos los admins" del spec de monitoreo.
- Tests: `solicitudes.service.spec.ts` (cada fila de la matriz más el abandono), `ofertas.service.spec.ts`
  (`abandonada`, la re-oferta permitida y `abandonoPrevio`), `pagos.service.spec.ts` (webhook tardío sobre solicitud
  cancelada y con soft delete, para ambos eventos) y un e2e de cancelar con `retenido` y de
  abandonar → nueva oferta → nuevo `Pago`.

## Frontend Impact

- `src/types/solicitud.ts`: `cancelado` en `SolicitudEstado` y `ESTADO_LABELS`; campos de
  cancelación. `src/components/EstadoBadge.tsx`: estilo para `cancelado`. `src/lib/ofertas.ts`:
  `abandonada` en `OfertaEstado`.
- `src/store/solicitudesStore.ts`: acciones `cancelar(id, motivo, detalle)` y
  `abandonar(id, motivo, detalle)`. Si la respuesta es `204`, quita la solicitud de la lista; si es
  `200`, la reemplaza.
- Un diálogo de cancelación reutilizable con el selector de motivos del rol, el texto obligatorio
  para `otro` y un aviso del destino del dinero cuando hay pago ("lo revisa el equipo de ObraRed, no
  hay reembolso automático"). En el abandono, el aviso dice que la solicitud vuelve a publicarse.
- `src/pages/Dashboard.tsx`:
  - Cliente: un solo botón **"Cancelar"** en `borrador`, `publicado` y `ejecucion`, que llama a
    `/cancelar`. Reemplaza el "Eliminar" actual, y el backend decide entre borrado físico, soft delete
    o `cancelado`.
  - Trabajador asignado: "Abandonar trabajo" solo en `ejecucion`.
  - Las solicitudes `cancelado` se ven en solo lectura, con motivo y chat de solo lectura (sin caja
    de envío), y no aparecen en el feed de trabajadores disponibles.
  - Cliente: en la vista de su solicitud, una sección "Intento anterior abandonado" con el motivo
    del abandono y las evidencias conservadas.
- `src/components/OfertasDialog.tsx`: la marca "Este trabajador abandonó esta solicitud antes" en las
  ofertas con `abandonoPrevio`. `src/lib/ofertas.ts`: el campo en el tipo `Oferta`.
- `src/pages/AdminSolicitudes.tsx` / `AdminSolicitudDetail.tsx`: acción "Cancelar" para admin (oculta
  en `disputa`), datos de cancelación, estado del pago y los intentos abandonados con sus evidencias
  conservadas.
- Click en las nuevas notificaciones: navegan a la solicitud, siguiendo el patrón de
  `specs/2026-09-26-notificaciones-click.md`.
- Tests: `Dashboard.test.tsx`, `solicitudesStore.test.ts`, `AdminSolicitudDetail.test.tsx`,
  `OfertasDialog.test.tsx` (marca de abandono previo) y el diálogo nuevo.

## Open Questions

Ninguna. Todas las preguntas quedaron resueltas con el usuario.

## Decisiones tomadas sobre tensiones detectadas

- **Pago en curso → manual (aceptado).** Al cancelar, un pago `pendiente`/`sin_confirmar` pasa de
  inmediato a `pendiente_reconciliacion_manual`, y la lógica de webhook deja pasar los pagos de
  solicitudes canceladas para avisar a los admins si Bold cobró o no (§4). Se acepta el costo: muchos
  checkouts abandonados que nunca cobraron también caen en conciliación manual hasta que un admin
  confirme en Bold que no hubo cobro.
- **`DELETE` con ofertas (aceptado).** `DELETE` queda solo para `borrador` o `publicado` sin ofertas,
  también para el admin, y responde `409` si hay ofertas. Antes borraba la solicitud con sus ofertas
  `pendiente`; ahora ese caso es soft delete vía `/cancelar`.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
