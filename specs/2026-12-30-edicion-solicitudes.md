# Spec: Autorización y reglas de edición de solicitudes (`PATCH /solicitudes/:id`)

**Status:** implemented
**Date:** 2026-12-30
**Area:** both
**Priority:** high

Relacionado con:
- `specs/2026-12-22-cancelacion-solicitud.md` (implemented): aporta la guarda "solicitud
  `cancelado` → 409, solo lectura", que se conserva.
- `specs/2026-12-22-eliminar-tomar-trabajo.md`: eliminó `PATCH /solicitudes/:id/estado` y lo
  reemplazó por `/publicar` y `/aprobar` justamente para que las transiciones de `estado` tengan
  dueño y precondiciones. `PATCH /solicitudes/:id` es hoy una puerta trasera a ese mismo problema.

## Problem / Context

Hallazgo de seguridad verificado en el código:

1. **Sin control de dueño ni de rol.** `SolicitudesController.actualizar`
   (`server/src/solicitudes/solicitudes.controller.ts`, `@Patch(':id/')`) solo tiene el
   `JwtAuthGuard` de clase: no hay `RolesGuard`, no se pasa `req.user` al service.
   `SolicitudesService.actualizar(id, dto)` hace `findOne` → guarda `cancelado` → `repo.merge` →
   `save`. Cualquier usuario logueado (cliente ajeno, trabajador, admin) puede reescribir `tipo`,
   `descripcion`, `presupuesto` y `ubicacion` de cualquier solicitud.

2. **`estado` se puede forzar desde cualquier estado.** `UpdateSolicitudDto.estado` tiene
   `@IsIn(['borrador', 'publicado'])` **sin `@IsOptional()`**, así que es obligatorio y siempre se
   aplica. Como el service no valida el estado de origen, cualquiera puede llevar una solicitud en
   `ejecucion`/`revision`/`corrigiendo`/`disputa`/`finalizado` de vuelta a `publicado` o
   `borrador`, saltándose `/publicar` (que sí exige dueño + `borrador`), el flujo de pagos
   retenidos, disputas y la conciliación de cancelación. Las ofertas `aceptada`/`rechazada` y el
   `trabajadorAsignado` quedan inconsistentes con el nuevo estado.

3. **`id` en el body se mezcla sobre la entidad.** `UpdateSolicitudDto` declara `id: string`
   (`@IsString()`, obligatorio) y el `ValidationPipe` (`whitelist: true`, en
   `server/src/bootstrap.ts`) lo deja pasar. `repo.merge(solicitud, dto)` sobrescribe
   `solicitud.id` con el del body, así que `PATCH /solicitudes/A` con `{ id: "B", ... }` copia
   todos los campos de A (incluido `clienteUsername`, `trabajadorAsignado`, `estado`) sobre la fila
   B — o inserta un duplicado si B no existe — y además evade la guarda de `cancelado`, que se
   evaluó sobre A.

4. **DTO de reemplazo total.** `tipo`, `descripcion`, `presupuesto`, `ubicacion` son obligatorios
   (no hay `@IsOptional()`), así que el endpoint funciona como PUT, no como PATCH parcial.

**Uso actual en el frontend:**
- Único llamador: `useSolicitudesStore.actualizar` (`src/store/solicitudesStore.ts`), invocado solo
  desde `src/components/SolicitudForm.tsx` cuando recibe `solicitud` (modo edición). Envía siempre
  `{ id, tipo, descripcion, presupuesto, ubicacion, estado }`.
- `SolicitudForm` en modo edición se abre únicamente desde `src/pages/Dashboard.tsx`, botón
  secundario **"Actualizar"**, visible solo con `isCliente && s.estado === "borrador"`. Desde ahí
  el cliente puede "Guardar borrador" (PATCH con `estado: 'borrador'`) o "Publicar solicitud"
  (PATCH con `estado: 'publicado'` — publica por este endpoint, no por `/publicar`).
- No hay UI de edición para admin ni para trabajador.
- **Bug relacionado:** `Dashboard` guarda la solicitud en edición en el estado `solicitud` y nunca
  lo limpia; tras editar un borrador, "Nueva solicitud" (y el botón del estado vacío) abre el
  formulario precargado con la solicitud anterior y llama `actualizar` en vez de `crear`, pudiendo
  sobrescribir el borrador. El título del diálogo además dice siempre "Nueva solicitud".

## Decisiones (resueltas con el usuario)

**Matriz de edición (opción B):**

| Estado de la solicitud | Cliente dueño | Admin | Cliente ajeno / trabajador |
|---|---|---|---|
| `borrador` | sí | sí | 403 |
| `publicado` sin ofertas | sí | sí | 403 |
| `publicado` con ofertas | 409 | 409 | 403 |
| `ejecucion`, `revision`, `corrigiendo`, `disputa`, `finalizado` | 409 | 409 | 403 |
| `cancelado` | 409 (ya existe) | 409 (ya existe) | 403 |

- "Con ofertas" = la solicitud tiene al menos una oferta (misma regla que `eliminar`, vía
  `OfertasService.contarPorSolicitud`). Para editar una solicitud con ofertas el camino es
  `/cancelar` y volver a publicar.
- `estado` e `id` salen del DTO; publicar ocurre solo vía `PATCH /solicitudes/:id/publicar`.
- PATCH parcial: solo `tipo`, `descripcion`, `presupuesto`, `ubicacion`, todos opcionales.
- Si edita un admin, se notifica al cliente dueño.
- El bug del estado viejo en `Dashboard` entra en esta spec.
- La pantalla de edición para admin queda fuera (spec posterior si se necesita).

## Goals

- Un usuario no autorizado según la matriz (cliente ajeno, trabajador) recibe **403** de
  `PATCH /solicitudes/:id` y la solicitud no cambia.
- Una solicitud en estado no editable, o `publicado` con al menos una oferta, recibe **409** y no
  cambia — también cuando quien edita es admin.
- El cliente dueño y el admin pueden editar una solicitud en `borrador` o en `publicado` sin ofertas.
- `PATCH /solicitudes/:id` **no puede cambiar `estado`**: una solicitud editada conserva su estado.
- `PATCH /solicitudes/:id` **no puede cambiar `id`, `clienteUsername`, `trabajadorAsignado` ni
  ningún campo fuera de `tipo`/`descripcion`/`presupuesto`/`ubicacion`**: un body con `{ id: "B" }`
  sobre `/solicitudes/A` nunca toca la fila B ni crea filas nuevas.
- Enviar solo un subconjunto de campos modifica solo esos campos; las validaciones de contenido se
  mantienen (`tipo` en la lista, `presupuesto` entero ≥ 1, strings).
- Cuando un admin edita una solicitud, el cliente dueño recibe una notificación in-app.
  Cuando edita el propio cliente, no se notifica a nadie.
- El cliente dueño puede editar su borrador y publicarlo desde `Dashboard`; la publicación
  pasa por `/publicar`.
- El cliente ve "Actualizar" en sus solicitudes `borrador` y `publicado` sin ofertas, y no la ve
  en ningún otro caso.
- Tras editar una solicitud, "Nueva solicitud" abre un formulario vacío y crea una solicitud nueva;
  el título del diálogo distingue creación de edición.
- Tests en `solicitudes.service.spec.ts` cubren: cliente ajeno → 403, trabajador → 403, dueño y
  admin → OK en `borrador`/`publicado` sin ofertas, `publicado` con ofertas → 409 (dueño y admin),
  estados `ejecucion`+ → 409, `estado`/`id` en el body sin efecto, notificación solo cuando edita
  admin.

## Non-Goals / Out of Scope

- UI de edición para admin (`AdminSolicitudDetail` o vista admin de `Dashboard`): el backend lo
  permite, la pantalla queda para una spec posterior.
- Editar solicitudes con ofertas o invalidar/rechazar ofertas al editar.
- Editar fotos de la solicitud (siguen por `POST /files` / `adjuntarFotos`).
- Historial/auditoría de cambios de una solicitud.
- Editar solicitudes en `ejecucion` o posteriores, o renegociar precio con el trabajador asignado
  (ver `2026-12-22-aumento-valor-cobrado.md`).
- Endurecer otros endpoints sin control de dueño vistos de paso (p. ej. `GET /solicitudes/:id`).
  Posible spec aparte.
- Cambios a `/publicar`, `/cancelar`, `DELETE` o al flujo de ofertas.

## Proposed Approach

- **Autorización en el service**, igual que `eliminar`/`publicar`: el controller pasa `req.user` y
  `SolicitudesService.actualizar` aplica la matriz (rol/dueño → 403; estado o ofertas → 409).
- **DTO acotado**: `UpdateSolicitudDto` con solo `tipo`, `descripcion`, `presupuesto`,
  `ubicacion`, todos opcionales. Sin `id` (viene de la ruta) ni `estado`. El service asigna esos
  campos explícitamente en lugar de `repo.merge` del DTO entero, para que un campo extra nunca
  llegue a la entidad aunque el DTO cambie en el futuro.
- **Contrato**: `PATCH /solicitudes/:id`, body `{ tipo?, descripcion?, presupuesto?, ubicacion? }`
  → 200 con la `Solicitud` actualizada; 403 no autorizado; 404 no existe; 409 estado no editable o
  con ofertas.
- **Publicar desde el formulario de edición**: el frontend llama `actualizar` y luego
  `publicar(id)` (endpoint existente) en vez de mandar `estado: 'publicado'`.
- **Notificación**: si `user.role === 'admin'`, aviso al `clienteUsername` con el helper
  `notificar` existente del service.

## Backend Impact

- `server/src/solicitudes/dto/update-solicitud.dto.ts`: quitar `id` y `estado`; los cuatro campos de
  contenido opcionales.
- `server/src/solicitudes/solicitudes.controller.ts`: `actualizar` recibe `@Req() req` y lo pasa al
  service; `RolesGuard` + `@Roles('cliente', 'admin')` para cortar al trabajador antes, como en
  otros endpoints. Revisar de paso la ruta `':id/'` con barra final.
- `server/src/solicitudes/solicitudes.service.ts` (`actualizar`): matriz de autorización y estados,
  conteo de ofertas (`OfertasService.contarPorSolicitud`), asignación explícita de campos,
  notificación al dueño cuando edita admin.
- `server/src/solicitudes/solicitudes.service.spec.ts`: ampliar el `describe('actualizar')`
  existente.
- Sin cambios de entidad ni migración.

## Frontend Impact

- `src/store/solicitudesStore.ts`: `actualizar` deja de enviar `id` y `estado` en el body (`id`
  solo para la URL; payload con los cuatro campos).
- `src/components/SolicitudForm.tsx`: en modo edición, "Publicar solicitud" = `actualizar` +
  `publicar`; si la solicitud ya está `publicado`, la acción es solo guardar cambios (no hay vuelta
  a borrador). Toasts comprensibles para 403/409 (p. ej. "Esta solicitud ya recibió ofertas y no se
  puede editar").
- `src/pages/Dashboard.tsx`: "Actualizar" visible para el cliente en `borrador` y en `publicado`
  con `s.ofertas.length === 0` (ya embebido en `GET /solicitudes`); limpiar el estado `solicitud`
  al abrir "Nueva solicitud" / cerrar el diálogo; título del diálogo según crear vs. editar.

## Open Questions

Ninguna.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
