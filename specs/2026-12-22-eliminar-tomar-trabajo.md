# Spec: Eliminar por completo el flujo "Tomar trabajo"

**Status:** implemented
**Date:** 2026-12-22
**Area:** both
**Priority:** high. This closes an open security hole in `PATCH /solicitudes/:id/estado` (see
Context), so it goes ahead of the other open specs.

## Problem / Context

The product decision is that **every job goes through oferta + pago**: a trabajador sends an oferta
via `SolicitudDetailDialog`, the cliente accepts and pays it in `OfertasDialog` /
`PagoFlowDialog` / `BotonPagoBoldDialog`, and only Bold's confirmed-payment webhook
(`PagosService.procesarWebhook` → `OfertasService.aceptar`) moves the solicitud to `ejecucion`
and sets `trabajadorAsignado`. No other way to reach `ejecucion` should exist.

**Why this is a priority.** `PATCH /solicitudes/:id/estado` is still an unguarded, generic estado
setter. `SolicitudesController.actualizarEstado` has only `JwtAuthGuard`, with no role check, no
owner check, and no check of the current estado. Its DTO
(`server/src/solicitudes/dto/update-estado.dto.ts`) accepts
`borrador | publicado | ejecucion | revision | corrigiendo | finalizado` plus an optional
`trabajadorUsername`, which is written straight into `trabajadorAsignado`. Today any logged-in
user can send a single request to:
- move any solicitud to `ejecucion` and assign any trabajador. This is the old "Tomar trabajo",
  just without a button. It also generates `codigoVerificacion` and sends the cliente a
  `solicitud_en_ejecucion` notification.
- move any solicitud to `finalizado`. That calls `liberarPagoPorFinalizacion`, which marks the
  `Pago` as `liberado`. For example, a trabajador can release payment on their own job.
- move solicitudes to `revision` / `corrigiendo` / `borrador`, bypassing the dedicated endpoints
  (`/evidencias`, `/solicitar-correccion`, `/abrir-disputa`) and their validations.

What the code looks like today (checked in the code, not taken from CLAUDE.md):

- **The "Tomar trabajo" button is already gone from the frontend.** It was a `tomar(id)` handler
  in `src/pages/Dashboard.tsx` calling `actualizarEstado(id, "ejecucion", username)`. Commit
  `432daa5` removed it. No "Tomar trabajo" string remains anywhere in `src/`.
- **`OfertasService.aceptar` has no public HTTP endpoint** (see the comment in
  `server/src/ofertas/ofertas.controller.ts`). It is only reachable from the payment webhook.
- **The frontend uses the generic endpoint for exactly two cliente transitions**, both through
  `useSolicitudesStore().actualizarEstado` (`src/store/solicitudesStore.ts`):
  - `borrador → publicado`: the "Publicar ahora" button on a cliente's borrador card
    (`Dashboard.tsx`, ~line 579).
  - `revision → finalizado`: `finalizar(s)` in `Dashboard.tsx` (~line 269), called when the
    cliente approves the work from `RevisionTrabajoDialog`.
  No frontend caller sends `trabajadorUsername`, and none uses `ejecucion`, `revision`,
  `corrigiendo` or `borrador`.
- Legitimate ways to reach `ejecucion` that must keep working: `OfertasService.aceptar` (from the
  payment webhook) and `SolicitudesService.resolverDisputa` (an admin resolves a disputa toward a
  corrección, which sends it back to `ejecucion`).
- **Leftover data.** Solicitudes that reached `ejecucion` through the old flow have a
  `trabajadorAsignado`, but no `Pago` and no `aceptada` oferta. Nobody paid for them, and they
  sit in both the cliente's and the trabajador's lists as active jobs.
- Docs are stale. Root `CLAUDE.md` and its copy `specs/CLAUDE.md` still say: "Two competing
  'trabajador takes a job' flows exist by design … intentionally not unified."

## Goals

- `PATCH /solicitudes/:id/estado` and `UpdateEstadoDto` no longer exist. Calling the old route
  returns 404.
- `PATCH /solicitudes/:id/publicar` moves a solicitud `borrador → publicado`.
- `PATCH /solicitudes/:id/aprobar` moves a solicitud `revision → finalizado`. It keeps today's side
  effects: the `Pago` is marked `liberado` (and only logs a warning if there is no `Pago`), and the
  trabajador gets the `solicitud_finalizada` notification.
- Both new endpoints:
  - can only be called by the cliente who owns the solicitud (`clienteUsername ===
    req.user.username`). Anyone else, including trabajadores and admins, gets 403.
  - return 409 with no side effects if the current estado is not the expected source estado (no
    estado change, no notification, no `Pago` change).
  - take no request body. Any `estado` / `trabajadorUsername` sent is ignored.
- The only ways to reach `ejecucion` or set `trabajadorAsignado` are the payment webhook
  (`OfertasService.aceptar`) and admin `resolver-disputa`.
- The cliente's "Publicar ahora" and approve-work actions in the Dashboard work exactly as before
  for the user.
- `Solicitud` supports soft delete. Soft-deleted solicitudes never appear in any API response
  (lists, detail, chat conversations, ofertas/pago/calificación/mensaje creation), and any request
  that targets one by id behaves as if it doesn't exist (404).
- The release that ships this soft-deletes the leftover "Tomar trabajo" rows, using the criteria
  in "Data cleanup" below. No other solicitud is touched.
- The trabajador's Dashboard subtitle reads "Encuentra trabajos publicados por clientes y envía tu
  oferta." instead of "Encuentra y acepta trabajos publicados por clientes."
- Root `CLAUDE.md` and `specs/CLAUDE.md` no longer describe "Tomar trabajo" as an existing flow.
  They state that oferta + pago is the only way a trabajador gets assigned, and they mention the
  new `publicar` / `aprobar` endpoints and soft delete on `Solicitud`.

## Non-Goals / Out of Scope

- **`PATCH /solicitudes/:id` (edit solicitud) has no owner check.** This will be fixed separately,
  and the user will provide details. The user's initial view: "yo pienso que solo el admin"
  (meaning only an admin should be able to edit). It is noted here as a follow-up only, and this
  spec does not change that endpoint. Its DTO already limits `estado` to `borrador | publicado` and
  has no `trabajadorAsignado`, so it is not an `ejecucion` bypass.
- Any change to the oferta / pago flow itself (`OfertasService.aceptar`, `PagosService`,
  `OfertasDialog`, `PagoFlowDialog`, `BotonPagoBoldDialog`).
- Any change to `resolver-disputa`, `/evidencias`, `/solicitar-correccion`, `/abrir-disputa`.
- Cancelación de solicitudes, which `specs/2026-12-22-cancelacion-solicitud.md` covers (see the
  interaction note below).
- Making `DELETE /solicitudes/:id` (`eliminar`) a soft delete. It stays a hard delete. Soft delete
  in this spec is only used for the one-off cleanup.
- An admin UI to list or restore soft-deleted solicitudes.
- Leftover "Tomar trabajo" rows that have already moved past `ejecucion` (`revision`,
  `corrigiendo`, `disputa`, `finalizado`). The user scoped the cleanup to `ejecucion`.
- Filtering the notification list. Older notifications may point to a soft-deleted solicitud, and
  opening them just hits the normal 404.

## Proposed Approach

### Endpoints

Replace the generic setter with two action endpoints, in the same style as `/evidencias`,
`/solicitar-correccion` and `/abrir-disputa` that already exist in `SolicitudesController`:

| Route | Guard | Transition | Side effects |
|---|---|---|---|
| `PATCH /solicitudes/:id/publicar` | `JwtAuthGuard` + `RolesGuard` `@Roles('cliente')` + owner check | `borrador → publicado` | none |
| `PATCH /solicitudes/:id/aprobar` | same | `revision → finalizado` | `liberarPagoPorFinalizacion` + notify trabajador `solicitud_finalizada` |

Both return the updated `Solicitud`. Errors: 403 for a non-owner or non-cliente, 404 for a missing
or soft-deleted solicitud, 409 for the wrong current estado.

The `ejecucion` branch of today's `actualizarEstado` is dropped, not moved. `OfertasService.aceptar`
already generates `codigoVerificacion` and sends its own notifications.

### Soft delete

Add a TypeORM `@DeleteDateColumn() deletedAt?: Date` to `Solicitud`, nullable, with a schema
migration. Reasons for this mechanism:
- TypeORM automatically adds `deletedAt IS NULL` to every `Repository` / `EntityManager`
  `find*` / `findOne*` call and every entity `QueryBuilder` on `Solicitud`. Existing reads
  therefore exclude soft-deleted rows without changing each query, and new queries get the same
  behavior by default.
- It is reversible: clearing `deletedAt` restores the row.
- The `ON DELETE CASCADE` relations from `Oferta` and `Calificacion` don't fire on soft delete. The
  ofertas, mensajes and notificaciones of a soft-deleted solicitud stay in the database untouched,
  which keeps an audit trail.

Every place that reads `Solicitud` today uses the repository / entity manager. I checked: there is
no raw SQL on `solicitudes`. So all of these exclude soft-deleted rows automatically:

- `SolicitudesService.findAll` (`GET /solicitudes`). This is the only list endpoint. Cliente,
  trabajador and admin views all filter it client-side in `Dashboard.tsx`, so excluding rows here
  covers all three roles.
- `SolicitudesService.findOne` (`GET /solicitudes/:id`). Every action endpoint in
  `SolicitudesService` goes through it, including the new `publicar` / `aprobar`, plus
  `codigo-verificacion`, `evidencias`, `solicitar-correccion`, `abrir-disputa`,
  `resolver-disputa`, `actualizar` and `eliminar`.
- `OfertasService.crear` (`solicitudesRepo.findOne`) and `OfertasService.aceptar`
  (`manager.findOne(Solicitud)`).
- `PagosService` (4× `solicitudesRepo.findOne`: creating a pago and webhook handling).
- `CalificacionesService.crear` (`solicitudesRepo.findOne`).
- `MensajesService` (2× `findOne` for chat send/read, and `find` in `findConversaciones`, so
  chats of soft-deleted solicitudes disappear from the conversation list).

One gap the plan should cover: `GET /ofertas?solicitudId=X` (`OfertasService.findBySolicitud`)
queries `Oferta` by `solicitudId` without loading the `Solicitud`. For a soft-deleted id it would
still return that solicitud's ofertas. The frontend only calls it from `OfertasDialog` for a
solicitud already in the list, so in practice nothing reaches it. Making it 404 or return `[]`
for soft-deleted solicitudes is optional hardening, and the plan can decide.

### Data cleanup: soft-delete leftover "Tomar trabajo" rows

**Mechanism: a one-off TypeORM data migration**, in the same release as, and ordered after, the
migration that adds `deletedAt`. Reasons:
- Once the endpoint is gone, no new rows of this kind can appear, so a recurring job or cron would
  be dead code.
- `server/Dockerfile` runs `npm run migration:run` before `node dist/main.js` on container start.
  The cleanup therefore runs exactly once per database, automatically on deploy, at the same moment
  the bypass closes. It is versioned in git, and local/dev databases get it too.
- No new admin endpoint or script to maintain or secure.
- `down()` sets `deletedAt` back to `NULL` only for the rows `up()` touched. Because the migration
  is a one-off, the criteria can be re-evaluated in `down()`, or `up()` can stamp a fixed,
  recognizable `deletedAt` value. The plan decides which.

**Selection criteria.** All of the following must hold:
1. `estado = 'ejecucion'`
2. `deletedAt IS NULL`
3. No `Pago` row exists with that `solicitudId`, in any estado.
4. No `Oferta` with that `solicitudId` has `estado = 'aceptada'`. This matches the user's intent of
   rows "that arrived via the old Tomar trabajo" and not rows that came through an oferta. Confirmed
   at approval: rows in `ejecucion` that have an `aceptada` oferta but no `Pago` are kept.
5. `createdAt < now − 30 minutes`, evaluated when the migration runs.

**Which timestamp "30 minutes" uses: `Solicitud.createdAt`.** It is the only timestamp on
`Solicitud`. There is no `updatedAt`, and the time a solicitud entered `ejecucion` isn't stored.
The `solicitud_en_ejecucion` notification's `createdAt` would be a closer proxy, but notifications
are best-effort (a failure is swallowed), so a missing row could wrongly exclude a solicitud. The
30-minute margin is there so a solicitud a cliente created moments before the deploy isn't caught
while some in-flight request is still running. Given criteria 3 and 4, that scenario is already
unlikely.

**What happens to those rows:** only `deletedAt` is set. Their ofertas, mensajes and notificaciones
are not modified. The migration logs the number of affected rows, so whoever deploys can see how
many there were.

### Interaction with `specs/2026-12-22-cancelacion-solicitud.md` (draft)

That spec models cancelación as a visible, persisted estado `cancelado`, kept in history and shown
to both parties. Soft delete here is a different thing: an internal cleanup of rows that should
never have existed, hidden from everyone. The two don't conflict, and that spec doesn't need to be
redesigned. Points it should take into account:
- Its Open Question 9 ("solicitud en `ejecucion` sin `Pago`") is resolved by this spec. New ones
  can't be created, and the leftover `ejecucion` ones are soft-deleted. Only leftover rows that
  already moved past `ejecucion` remain (out of scope here).
- If it ends up turning `DELETE /solicitudes/:id` into a soft delete, it can reuse the `deletedAt`
  column added here instead of adding its own.
- Its guards (`ConflictException` for `cancelado`) don't need to account for soft-deleted
  solicitudes, because those already 404 through `findOne`.

### Frontend / backend contract

- `solicitudesStore`: `actualizarEstado` is replaced by `publicar(id)` → `PATCH
  /solicitudes/:id/publicar` and `aprobar(id)` → `PATCH /solicitudes/:id/aprobar`. Each one
  replaces the solicitud in `solicitudes` with the response, as today.
- `Solicitud` responses gain no visible field. `deletedAt` is never non-null in a response, and it
  is not added to the frontend `Solicitud` type.

## Backend Impact

- `server/src/solicitudes/solicitudes.controller.ts`: remove `@Patch(':id/estado')`, and add
  `@Patch(':id/publicar')` and `@Patch(':id/aprobar')` with `RolesGuard` / `@Roles('cliente')`,
  reading the user from `req.user`.
- `server/src/solicitudes/solicitudes.service.ts`: replace `actualizarEstado` with `publicar(id,
  username)` and `aprobar(id, username)`, each with an owner check and a source-estado check.
  `aprobar` keeps `liberarPagoPorFinalizacion` and the trabajador notification.
- `server/src/solicitudes/dto/update-estado.dto.ts`: deleted.
- `server/src/solicitudes/solicitud.entity.ts`: `@DeleteDateColumn() deletedAt`.
- `server/src/database/migrations/`: a schema migration (`deletedAt` column), then a data
  migration (the cleanup above).
- `server/src/ofertas/ofertas.service.ts`: optionally, `findBySolicitud` hardening for
  soft-deleted solicitudes (see above).
- `server/src/solicitudes/solicitudes.service.spec.ts`: the `describe('actualizarEstado')` block
  (including the `ejecucion` / `trabajadorUsername` cases) is replaced with tests for
  `publicar` / `aprobar`: happy path, non-owner 403, wrong estado 409 with no side effects, and
  `aprobar` releasing the pago / tolerating no pago.
- `server/test/solicitudes.e2e-spec.ts`:
  - The old route returns 404.
  - A trabajador token gets 403 on both new routes.
  - A soft-deleted solicitud is absent from `GET /solicitudes` and returns 404 on `GET
    /solicitudes/:id`.

## Frontend Impact

- `src/store/solicitudesStore.ts`: replace `actualizarEstado` (type and implementation) with
  `publicar(id)` / `aprobar(id)`.
- `src/pages/Dashboard.tsx`:
  - "Publicar ahora" (~line 579) calls `publicar(s.id)`.
  - `finalizar(s)` (~line 269) calls `aprobar(s.id)`.
  - The trabajador subtitle (~line 419) becomes "Encuentra trabajos publicados por clientes y
    envía tu oferta."
- Any test that mocks `actualizarEstado` on the store must be updated (the plan should grep for
  it).
- Docs: root `CLAUDE.md` and `specs/CLAUDE.md`:
  - Replace the "Two competing 'trabajador takes a job' flows" bullet with: oferta + pago is the
    only path, and the `/publicar` and `/aprobar` endpoints exist.
  - Mention soft delete (`deletedAt`) on `Solicitud`.
  - The "Accepting an oferta (`PATCH /ofertas/:id/aceptar`)" bullet is also stale (that endpoint
    no longer exists, and acceptance happens only via the payment webhook). Fix it in the same
    pass.

## Open Questions

None. Both were resolved at approval:

1. **Admin on `publicar` / `aprobar`:** resolved, only the cliente who owns the solicitud. Admin
   has no access (403).
2. **Cleanup criterion 4 ("no `aceptada` oferta"):** resolved, the criterion stays. Solicitudes in
   `ejecucion` that have an `aceptada` oferta but no `Pago` (accepted before Bold payments existed)
   are **kept**. Only rows that are `ejecucion` + no `Pago` + no `aceptada` oferta + `createdAt`
   older than 30 minutes are soft-deleted.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
