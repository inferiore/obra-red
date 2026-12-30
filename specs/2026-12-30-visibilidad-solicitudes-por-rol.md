# Spec: Visibilidad de solicitudes y ofertas por rol en el backend

**Status:** implemented
**Priority:** high
**Date:** 2026-12-30
**Area:** both

## Problem / Context

Hoy el backend entrega datos de solicitudes ajenas a cualquier usuario autenticado, y la separación
por rol solo existe en el navegador. Verificado en el código (2026-12-30):

- **`GET /solicitudes`** (`SolicitudesController.findAll` → `SolicitudesService.findAll`,
  `server/src/solicitudes/solicitudes.service.ts`) hace `repo.find()` sin `where`: devuelve **todas**
  las solicitudes de todos los clientes, en cualquier estado (incluidos `borrador` que el cliente no
  ha publicado), con `clienteUsername`, `clienteNombre`, `descripcion`, `presupuesto`, `ubicacion`
  (el formulario `SolicitudForm.tsx` pide "la dirección exacta del servicio"), `trabajadorAsignado`,
  `correcciones` y los datos de cancelación. El único filtro por usuario que existe es el del spec de
  cancelación: un trabajador no asignado no ve solicitudes `cancelado`.
- Cada solicitud trae **`ofertas` embebidas** (`OfertasService.findBySolicitudIds`) con
  `precio`, `totalCliente`, `mensaje`, `trabajadorUsername`, `nombre`, `calificacion`, etc. de
  **todos** los trabajadores. Un trabajador ve los precios de sus competidores; un cliente ve las
  ofertas que otros clientes recibieron. Solo las ofertas `abandonada` y `abandonoPrevio` están
  restringidas (admin + cliente dueño).
- **`GET /solicitudes/:id`** (`SolicitudesController.findOne` → `SolicitudesService.findOne(id)`)
  no recibe al usuario en absoluto: cualquier usuario autenticado lee la fila completa de cualquier
  solicitud, **incluyendo `codigoVerificacion`** (el código anti-suplantación del spec
  `2026-10-24-codigo-verificacion-servicio.md`, que tiene su propio endpoint protegido
  `GET /solicitudes/:id/codigo-verificacion` solo para cliente dueño y trabajador asignado),
  `evidenciaNota` y `resolucionDisputa`. Es decir, el control del endpoint dedicado se salta leyendo
  el detalle.
- **`GET /ofertas?solicitudId=`** (`OfertasController.findBySolicitud` →
  `OfertasService.findBySolicitud`) devuelve todas las ofertas de cualquier solicitud a cualquier
  usuario autenticado (mismo filtro parcial de `abandonada`).
- El frontend hace el filtrado por rol en el cliente: `Dashboard.tsx` (`baseList`: cliente →
  `porUsuario(username)`; trabajador → `publicado` sin oferta pendiente propia + asignadas no
  `borrador`; admin → todo), `Perfil.tsx` (trabajador → `trabajadorAsignado === username`). Ese
  filtrado es solo de presentación: la respuesta HTTP completa está en las devtools del navegador.

Este spec es el follow-up explícito que dejó `specs/2026-12-23-proteger-endpoint-files.md`
(Non-Goals) y debe respetar lo ya implementado en `2026-12-22-eliminar-tomar-trabajo.md` (soft
delete: las solicitudes con `deletedAt` ya devuelven 404 / no aparecen) y
`2026-12-22-cancelacion-solicitud.md` (visibilidad de `abandonada` y `abandonoPrevio`). El hallazgo
de escritura relacionado (`PATCH /solicitudes/:id` sin control de dueño) lo cubre
`specs/2026-12-30-edicion-solicitudes.md`.

## Goals

### 1. Qué solicitudes ve cada rol

| Rol | Puede ver la solicitud si… |
|---|---|
| `admin` | siempre (incluidos `borrador`) |
| `cliente` | `clienteUsername === user.username` (todas las suyas, en cualquier estado) |
| `trabajador` | `estado === 'publicado'`, **o** `trabajadorAsignado === user.username` (cualquier estado), **o** existe al menos una `Oferta` suya en esa solicitud (cualquier estado de oferta y de solicitud — historial de solo lectura) |

- "Tiene una oferta" se evalúa sobre las filas `Oferta` reales de ese trabajador, sin importar el
  estado de la oferta (`pendiente`, `rechazada`, `aceptada`, `abandonada`) ni si ya expiró.
- Esto reemplaza la regla del spec de cancelación "un trabajador no asignado no ve `cancelado`": un
  trabajador que ofertó en una solicitud que luego quedó `cancelado` la ve en su historial (con
  datos recortados, ver §3). Las solicitudes con soft delete siguen sin aparecer para nadie.
- `GET /solicitudes` devuelve exactamente las solicitudes que el usuario puede ver; ninguna otra.
  Ningún trabajador recibe `borrador` ajenos ni solicitudes no `publicado` donde no esté asignado ni
  haya ofertado; ningún cliente recibe solicitudes de otros clientes.
- `GET /solicitudes/:id`: misma regla; si no puede verla → **404** (indistinguible de "no existe" /
  soft delete).

### 2. Ofertas

- En `GET /solicitudes` (embebidas) y en `GET /ofertas?solicitudId=`:
  - admin y cliente dueño: todas las ofertas visibles (comportamiento actual, incluidas las reglas
    de `abandonada`/`abandonoPrevio`).
  - trabajador: **solo sus propias ofertas** (`trabajadorUsername === user.username`); nunca ve
    precio, mensaje, identidad ni cantidad de ofertas de otros trabajadores. Siguen aplicando las
    reglas existentes de `enriquecerLista` (expiradas fuera; `abandonada` solo para privilegiados),
    así que en el historial puede verse una solicitud sin su oferta embebida si esta expiró o fue
    `abandonada` — aceptado.
- `GET /ofertas?solicitudId=` sin permiso de ver la solicitud (cliente no dueño, trabajador que no
  puede verla) → **404**.

### 3. Datos del cliente recortados para trabajadores no asignados

Cuando quien lee es un **trabajador que no es el `trabajadorAsignado`** de esa solicitud (es decir,
la ve por estar `publicado` o por historial de ofertas), tanto en `GET /solicitudes` como en
`GET /solicitudes/:id`:

- **`ubicacion`** se devuelve recortada con esta regla (función pura, única fuente de verdad en el
  backend):
  1. Se separa el texto por comas y se toma el **último segmento** no vacío, sin espacios
     sobrantes (p. ej. `"Calle 45 #12-34, Chapinero, Bogotá"` → `"Bogotá"`).
  2. **Fallback** — se devuelve el texto fijo `"Ubicación disponible al ser asignado"` si:
     el texto no tiene comas; o el último segmento queda vacío; o el último segmento contiene
     algún dígito (probablemente es parte de la dirección: número de casa, apto, código).
  - No se usa "las últimas N palabras" como fallback: en texto libre sin comas suelen ser el número
    de la casa o del apartamento.
- **`clienteNombre`** se devuelve solo con el **primer nombre** (primer token separado por espacios
  del valor recortado; si queda vacío, `"Cliente"`).
- `clienteUsername` no se recorta (es el identificador público que ya usa el resto de la API).
- El trabajador asignado, el cliente dueño y el admin reciben `ubicacion` y `clienteNombre`
  completos. Al asignarse (pago aprobado → `ejecucion`), el trabajador pasa a ver los datos
  completos en la siguiente lectura.
- **Limitación documentada:** `ubicacion` es texto libre, así que el recorte es heurístico — un
  cliente que escribe `"Bogotá, Calle 45 #12-34"` o pone el barrio antes de la dirección hará que
  el recorte muestre el fallback o una parte poco útil, y uno que escribe la dirección sin dígitos
  después de la última coma podría filtrar parte de ella. Se acepta para v1; la solución de fondo es
  el follow-up de un campo de zona estructurado (ver Non-Goals).
- Tests de la función de recorte con al menos: dirección con varias comas, sin comas, último
  segmento con dígitos, último segmento vacío (`"Calle 1 #2-3,"`), espacios sobrantes, nombre de
  una sola palabra, nombre compuesto, nombre vacío/espacios.

### 4. Otros criterios

- `GET /solicitudes/:id` **nunca** incluye `codigoVerificacion`, para ningún rol (el código sigue
  saliendo solo de `GET /solicitudes/:id/codigo-verificacion`).
- La regla de visibilidad, el filtro de ofertas y el recorte viven cada uno en un solo lugar del
  backend y los usan `findAll`, el detalle y `GET /ofertas`.
- Tests de servicio cubren la matriz rol × relación (dueño / no dueño / asignado / no asignado /
  con oferta / sin oferta) × estado relevante, para los tres endpoints, incluyendo: ofertas ajenas
  ausentes, `codigoVerificacion` ausente, datos recortados vs. completos según relación.
- Las vistas actuales siguen funcionando (ver "Compatibilidad con el frontend").

## Non-Goals / Out of Scope

- **Campo de zona estructurado** (barrio/ciudad como campo propio en `SolicitudForm` + columna
  nueva) para reemplazar el recorte heurístico de `ubicacion` — follow-up en un spec aparte.
- Recortar otros campos (`descripcion`, fotos de `solicitud` vía `/files`): el cliente controla lo
  que escribe/sube; las fotos siguen la política ya aprobada en el spec de `/files`.
- Mostrar al trabajador un conteo de ofertas de la competencia.
- Paginación o búsqueda server-side de `GET /solicitudes`.
- Proteger los binarios de `/uploads` (riesgo residual ya aceptado en el spec de `/files`).
- Otros endpoints (`/mensajes`, `/files`, `/pagos`, `/calificaciones`, `/notificaciones`): ya tienen
  su propio control o quedan para otro análisis.
- `PATCH /solicitudes/:id` sin control de dueño: cubierto por `specs/2026-12-30-edicion-solicitudes.md`.
- Una sección/pestaña nueva tipo "Mis ofertas" con diseño propio: el historial se muestra en la
  lista existente del Dashboard (ver Frontend Impact).

## Proposed Approach

- **Regla centralizada de visibilidad** en `server/src/solicitudes/` (predicado "puede ver" + su
  equivalente como condición de consulta para el listado). El listado filtra en la consulta, no
  trayendo todo y filtrando en memoria. Para el trabajador, "tiene oferta" se resuelve contra la
  tabla de ofertas en la misma consulta o con una consulta previa de ids (Plan Mode decide).
- **Proyección por lector**: un paso común que, según la relación del lector con la solicitud,
  recorta `ubicacion`/`clienteNombre` (trabajador no asignado) y elimina `codigoVerificacion`
  (siempre). Lo usan el listado y el detalle.
- **`GET /solicitudes/:id`**: el controller pasa `req.user`; una lectura nueva/adaptada aplica la
  regla (404) y la proyección. El `findOne(id)` interno que usan las acciones (`publicar`,
  `aprobar`, `cancelar`, `subirEvidencias`, etc.) no cambia.
- **Ofertas**: `findBySolicitudIds` recibe el contexto del lector para limitar a las propias en
  solicitudes no privilegiadas; `findBySolicitud(solicitudId, lector)` añade la regla de
  visibilidad (404) y el mismo filtro.

### Compatibilidad con el frontend

Revisado contra el código actual:

- `Dashboard.tsx` cliente: `porUsuario(username)` → mismo resultado; el contador "N ofertas"
  (`ofertasCount`) solo existe para el cliente sobre sus solicitudes → sigue recibiendo todas.
- `Dashboard.tsx` trabajador: `misOfertasSolicitudIds` / `tieneOfertaPendiente`
  (`src/lib/ofertas.ts`) solo miran las ofertas propias → funcionan con "solo propias". Las
  acciones de las tarjetas ya dependen de `trabajadorAsignado === username`, así que las
  solicitudes de historial quedan naturalmente de solo lectura.
- `Perfil.tsx` trabajador: `trabajadorAsignado === username` → sin cambio.
- `SolicitudDetailDialog.tsx`: muestra `ubicacion` y `clienteNombre` tal como llegan → para el
  trabajador no asignado mostrará el texto recortado/fallback sin cambios de código;
  `IntentosAbandonados` ya llega vacío para no privilegiados.
- `AdminSolicitudes.tsx` / `AdminSolicitudDetail.tsx`, `OfertasDialog.tsx` (cliente dueño): sin cambio.
- `NotificacionesMenu.tsx` → `fetchOne`: los tipos que recibe cada rol apuntan a solicitudes que
  puede ver; ya maneja 404 ("Esta solicitud ya no está disponible").
- `ChatSolicitudDialog.tsx`: el chat ya está limitado a cliente dueño + trabajador asignado.
- `EvidenciasUploadDialog.tsx` / `RevisionTrabajoDialog.tsx` → `fetchOne`: los usan cliente dueño y
  trabajador asignado (datos completos). Ningún componente lee `solicitud.codigoVerificacion`.

## Backend Impact

- `server/src/solicitudes/solicitudes.service.ts`: `findAll(user)` filtra por rol en la consulta
  (incluye "tiene oferta" para trabajador) y aplica la proyección; lectura de detalle con usuario
  (404 + proyección); helpers de visibilidad y de recorte (en este archivo o en archivos nuevos en
  `server/src/solicitudes/`, p. ej. una utilidad pura de recorte con su propio spec de tests).
- `server/src/solicitudes/solicitudes.controller.ts`: `GET /:id` pasa `req.user`.
- `server/src/ofertas/ofertas.service.ts`: `findBySolicitud` valida visibilidad (404) y filtra
  "solo propias" para trabajadores; `findBySolicitudIds` recibe el contexto del lector.
- Tests: `solicitudes.service.spec.ts`, `ofertas.service.spec.ts` y tests de la utilidad de recorte
  (casos de §3).
- Sin cambios de entidad ni migración.

## Frontend Impact

- `src/pages/Dashboard.tsx` (vista trabajador, `baseList`): pasar a "todo lo que devuelve el backend,
  excepto las `publicado` donde ya tiene oferta pendiente" — conserva el comportamiento actual de
  ocultar las `publicado` ya ofertadas y añade el historial (solicitudes no `publicado` donde ofertó
  sin ser asignado), que se muestran con su estado real y sin acciones. El backend ya hace el
  filtrado de seguridad; este cambio es solo de presentación.
- Sin cambios en stores ni en otros componentes.

## Open Questions

Ninguna. Resueltas con el usuario (2026-12-30): el trabajador solo ve su propia oferta; dirección y
nombre recortados en el backend para trabajadores no asignados (último segmento tras la última coma
con fallback fijo; primer nombre), con campo de zona estructurado como follow-up; el trabajador
conserva historial de solo lectura de solicitudes donde ofertó; 404 sin permiso; admin ve
borradores; el detalle nunca devuelve `codigoVerificacion`; el `PATCH` sin dueño va en
`specs/2026-12-30-edicion-solicitudes.md`.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
