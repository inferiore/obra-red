# Spec: Proteger el endpoint /files con autenticación y permisos por solicitud

**Status:** implemented
**Priority:** high
**Date:** 2026-12-23
**Area:** backend

## Problem / Context

`server/src/files/files.controller.ts` (`@Controller('files')`, registrado en
`server/src/uploads/upload.module.ts`) no tiene ningún guard:

- `GET /files?object=&objectId=` lista los archivos de cualquier solicitud, sin token.
- `POST /files` (multipart, `object`/`objectId` en el body) acepta subidas anónimas para cualquier
  `objectId`, exista o no la solicitud, con cualquier string como `object`.
- `DELETE /files` (body `{ ids }`) borra filas y binarios del disco sin token. Ningún flujo del
  frontend lo usa hoy.

Cualquiera puede ver evidencias de disputa ajenas, inyectar fotos falsas en una solicitud o en una
disputa, o borrar pruebas. Además, el spec aprobado `2026-12-22-cancelacion-solicitud.md` necesita
restringir quién ve las evidencias de un intento abandonado, lo cual no es posible mientras /files
esté abierto.

Tipos de `object` en uso hoy (en todos, `objectId` = id de la solicitud):

| `object` | Quién lo sube hoy | Quién lo lee hoy |
|---|---|---|
| `solicitud` | cliente, al crear (`SolicitudForm.tsx`) | `SolicitudDetailDialog.tsx` (trabajadores que evalúan ofertar, cliente) |
| `evidencia-antes` / `-durante` / `-despues` | trabajador asignado (`EvidenciasUploadDialog.tsx`) | cliente (`RevisionTrabajoDialog.tsx`), trabajador, admin (`EvidenciasReadOnly.tsx`) |
| `evidencia-disputa` | cliente o trabajador asignado (`EvidenciasUploadDialog.tsx`; `SolicitudesService.subirEvidenciaDisputa` ya valida que sea uno de los dos) | ambas partes y admin |
| `correccion` | cliente dueño (`RevisionTrabajoDialog.tsx`) | trabajador asignado (`EvidenciasUploadDialog.tsx`) |

**Cómo se sirven los binarios:** `server/src/bootstrap.ts` monta `express.static('./uploads')` en
`/uploads` (vía nginx: `/api/uploads/...`), sin autenticación. Los nombres los genera
`uploads/multer.config.ts` con `randomUUID()` + extensión (122 bits aleatorios, no adivinables),
`express.static` no lista directorios, y la única forma de descubrir un nombre es `GET /files` o la
respuesta de `POST /files`. El frontend los muestra con `<img src>`/`<video src>` vía
`resolveFileUrl`, que no puede mandar header `Authorization`.

**El frontend ya manda el token** en las dos llamadas (`adjuntarFotos` y `fetchArchivosPorObjeto` en
`src/store/solicitudesStore.ts` pasan `token: authToken()`), por eso `Area: backend`.

## Goals

- Toda llamada a `GET`/`POST`/`DELETE /files` sin JWT válido devuelve 401.
- `object` fuera de la lista conocida → 400. `objectId` que no corresponde a una solicitud → 404
  (incluye solicitudes con soft delete, que TypeORM excluye de las lecturas).
- **Listar** (`GET /files`):
  - `solicitud`: cliente dueño, trabajador asignado, admin; y cualquier `trabajador` mientras la
    solicitud está `publicado` (la necesita para ofertar).
  - `evidencia-antes`/`-durante`/`-despues`, `evidencia-disputa`, `correccion`: solo cliente dueño,
    trabajador asignado y admin.
  - Cualquier otro usuario → 403.
- **Subir** (`POST /files`):
  - `solicitud`, `correccion` → solo cliente dueño.
  - `evidencia-antes`/`-durante`/`-despues` → solo trabajador asignado.
  - `evidencia-disputa` → cliente dueño o trabajador asignado.
  - Admin no sube nada. Cualquier otro → 403, y el binario rechazado no queda huérfano en disco.
- **Borrar** (`DELETE /files`): solo admin (se conserva para moderación manual); cualquier otro → 403.
- La subida de fotos `solicitud` por el cliente dueño se permite en cualquier estado.
- Los flujos actuales del frontend (crear solicitud con fotos, subir evidencias, pedir corrección,
  evidencia de disputa, panel admin) siguen funcionando sin cambios.
- Las reglas viven en un solo lugar (una tabla de política por tipo de `object`), de modo que añadir
  un tipo nuevo sea agregar una entrada, no rediseñar.

## Non-Goals / Out of Scope

- Proteger el servicio de los binarios (`/uploads/*`): siguen siendo públicos por URL, con nombres
  UUID no adivinables (ver riesgo residual en Proposed Approach).
- Validar el `estado` de la solicitud en las subidas (p. ej. impedir `evidencia-antes` fuera de
  `ejecucion`): v1 solo valida identidad/rol. Los endpoints de solicitud que acompañan cada subida
  (`/evidencias`, `/evidencia-disputa`, `/solicitar-correccion`) ya validan estado.
- Registrar quién subió cada archivo (columna `uploadedBy`) — no hace falta con las reglas de arriba.
- El tipo nuevo de evidencias abandonadas del spec de cancelación (solo se deja preparado el diseño).
- **Follow-up explícito:** `GET /solicitudes` devuelve todas las solicitudes a cualquier usuario
  autenticado. Se resolverá en un spec aparte, después de implementar el de cancelación.

## Proposed Approach

- `FilesController` pasa a `@UseGuards(JwtAuthGuard)` a nivel de clase; el usuario sale de
  `req.user`, nunca del body.
- Una política declarativa en `server/src/files/` mapea cada `object` conocido a
  `{ puedeListar(user, solicitud), puedeSubir(user, solicitud) }`. `FilesService` (o un helper
  dedicado) carga la solicitud dueña por `objectId`, aplica la regla y lanza
  400/404/403 según corresponda. `object` desconocido = no está en la tabla = 400.
- En `POST /files`, multer escribe el archivo antes de que corra el controller; si la autorización
  falla, los binarios recién escritos se borran (o la verificación ocurre antes de aceptar el
  archivo — Plan Mode decide).
- `DELETE /files`: restringido a admin con `RolesGuard` + `@Roles('admin')`.
- **Binarios — v1 protege solo listado/subida/borrado.** Proteger `/uploads` requeriría URLs
  firmadas o descargar como blob con token en cada `<img>`/`<video>`, un cambio mucho mayor en el
  frontend. Riesgo residual aceptado: quien ya obtuvo una URL legítimamente (o la recibe de alguien
  que la tenía) puede seguir abriéndola indefinidamente, incluso después de perder acceso a la
  solicitud; no se puede enumerar ni adivinar URLs una vez cerrado `GET /files`.
- **Nota de extensibilidad (cancelación):** el spec de cancelación podrá añadir un tipo (p. ej.
  `evidencia-abandonada`, con `objectId` apuntando a la oferta `abandonada` o a la solicitud) como una
  entrada más en la tabla: listar = cliente dueño + admin; subir = nadie vía HTTP (la re-vinculación
  es server-side). Por eso la política resuelve "la solicitud dueña" por tipo, en vez de asumir
  siempre que `objectId` es un id de solicitud.

## Backend Impact

- `server/src/files/files.controller.ts`: guards, `req.user` pasado al servicio, `DELETE` solo admin.
- `server/src/files/files.service.ts` (+ archivo nuevo de política en `server/src/files/`): validación
  de `object`, carga de la solicitud, reglas de listar/subir, limpieza de binarios rechazados.
- `server/src/uploads/upload.module.ts`: importar lo necesario para leer `Solicitud`
  (`TypeOrmModule.forFeature([Solicitud])` o `SolicitudesModule`) y los guards de `auth/`.
- Tests: `files.controller.spec.ts` / `files.service.spec.ts` se actualizan; casos por tipo × rol
  (401, 400, 404, 403, 200).
- Sin cambios de entidad ni migración.

## Open Questions

Ninguna. Resueltas en la aprobación (2026-12-23): `DELETE /files` solo admin; binarios en
`/uploads` sin proteger en v1 (riesgo residual documentado arriba); fotos `solicitud` visibles a
cualquier trabajador solo en `publicado`; sin validación de estado en subidas en v1; el cliente
dueño puede subir fotos `solicitud` en cualquier estado.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
