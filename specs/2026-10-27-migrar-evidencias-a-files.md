# Spec: Migrar evidencias (fotos/antes/durante/después/disputa) a almacenamiento en disco

**Status:** implemented

**Nota post-implementación**: no hizo falta correr el script de backfill — producción solo tenía
datos demo (9 solicitudes del único cliente, todas de prueba), que se eliminaron directamente
junto con sus ofertas/notificaciones/calificaciones/archivos asociados en vez de migrarlos. De
paso se encontró y corrigió que `docker-compose.yml` no tenía un volumen persistente para
`/app/uploads` — los archivos subidos se perdían en cada deploy (confirmado: los 6 archivos que
ya existían en la base aparecían huérfanos en disco). Se agregó el volumen `uploads-data`.
**Date:** 2026-10-27
**Area:** both

## Problem / Context

Se detectó en producción que `GET /solicitudes/:id` puede devolver payloads de **más de 30 MB**
para una sola solicitud (confirmado con DevTools: `Content-Length: 33218073`), causando que
peticiones no relacionadas (listado de solicitudes, notificaciones, conversaciones) también se
vuelvan lentas — por contención de lectura en SQLite mientras se procesa ese registro gigante
(mitigado parcialmente activando WAL mode, pero la causa de fondo sigue sin resolver).

**Causa raíz**: las fotos de evidencia del trabajador (`evidenciaAntes`, `evidenciaDurante`,
`evidenciaDespues`) y las fotos de disputa (`evidenciaDisputa`) se siguen subiendo como **base64
embebido directamente en columnas de la tabla `solicitudes`** — `EvidenciasUploadDialog.tsx`
convierte cada foto con `FileReader.readAsDataURL()` antes de mandarla en el body JSON. Es el mismo
patrón que ya causó el problema de payloads pesados que se corrigió para el *listado* de
solicitudes (excluir `fotos` de `GET /solicitudes`, commit `6622e16`), pero nunca se corrigió en el
*detalle* (`GET /solicitudes/:id`).

El proyecto ya resolvió este mismo problema para un caso más nuevo: las fotos/video adjuntos al
solicitar una corrección (spec `2026-10-24-evidencia-correccion.md`) usan el endpoint `POST /files`
ya existente (multipart, disco, sin bucket externo — ver `server/src/files/`), guardando solo la
ruta relativa. Este spec extiende ese mismo patrón a todo lo que todavía no lo usa, y **elimina por
completo el almacenamiento en base64** — no solo para evidencias nuevas, sino también
retroactivamente para los datos ya existentes.

**Bug adicional encontrado de paso**: `SolicitudesService.subirEvidenciaDisputa`
(`server/src/solicitudes/solicitudes.service.ts:259-264`) acumula fotos de disputa sin ningún
límite (`[...anteriores, ...nuevas]`, para siempre). Migrar a `/files` resuelve esto de forma
natural (cada archivo es una fila independiente en la tabla `files`, no un array que crece dentro
de una columna).

## Decisiones ya tomadas (resuelto en chat, no son preguntas abiertas)

- **Alcance incluye `fotos`** (fotos adjuntas al crear la solicitud), no solo evidencias de
  trabajo/disputa — podría tener datos legacy en base64 de antes de que existiera `/files`, así
  que se audita e incluye en el mismo backfill.
- **Se eliminan las columnas `simple-json` actuales** (`fotos`, `evidenciaAntes`,
  `evidenciaDurante`, `evidenciaDespues`, `evidenciaDisputa`) de la entidad `Solicitud` — se
  depende enteramente de la tabla `files` (consultada por `object`/`objectId`), no de columnas que
  guarden ni contenido ni rutas. Esto es más invasivo (todo lector actual de estos campos debe
  migrar a consultar `/files`) pero es la opción arquitectónicamente más limpia, y es la elegida.
- **El backfill es un script manual**, separado del ciclo normal de deploy/migraciones — se corre
  una vez a mano contra producción, no como parte del arranque automático del contenedor.
- **Las solicitudes de prueba acumuladas durante las últimas sesiones de desarrollo se borran**,
  no se migran — no tiene sentido invertir en migrar datos descartables. El backfill solo debe
  correr sobre lo que quede después de esa limpieza.

## Goals

- Los flujos de subida de evidencia de progreso (`antes`/`durante`/`despues`) y de evidencia de
  disputa dejan de convertir fotos a base64 y en su lugar las suben vía `POST /files` (multipart,
  reusando `adjuntarFotos` ya existente en `solicitudesStore`), con un `object` distintivo por tipo
  (ej. `"evidencia-antes"`, `"evidencia-durante"`, `"evidencia-despues"`, `"evidencia-disputa"`,
  manteniendo `"solicitud"` para las fotos de creación que ya usan este patrón).
- Se elimina de la entidad `Solicitud` toda columna que hoy guarda contenido o rutas de estas
  evidencias — se consultan on-demand vía `GET /files?object=&objectId=` desde el frontend, mismo
  patrón ya usado por `fetchArchivosCorreccion`.
- `GET /solicitudes/:id` (y cualquier otro endpoint que devuelva una `Solicitud`) deja de incluir
  contenido de fotos en absoluto — el payload vuelve a un tamaño razonable sin importar cuántas
  fotos tenga la solicitud.
- Las fotos de disputa dejan de acumularse sin límite dentro de una columna.
- Todos los datos existentes en producción (que no sean descartables/de prueba) se migran a
  archivos en disco mediante un script de backfill manual — incluyendo `fotos` si se confirma que
  tiene casos legacy en base64.
- Las solicitudes de prueba de las últimas sesiones se eliminan antes de correr el backfill.

## Non-Goals / Out of Scope

- Mover a un proveedor de almacenamiento externo (bucket) — se mantiene disco local, consistente
  con la decisión ya tomada para correcciones.
- Cambiar el límite de 5 archivos por request de `POST /files`, ni sus validaciones de
  tipo/tamaño ya agregadas en el spec de evidencia de corrección.
- Agregar autorización por-objeto granular a `POST /files` más allá de lo que ya existe (JWT
  general, sin chequeo de "¿este usuario es parte de esta solicitud específica?") — ese gap ya
  existe hoy para el patrón de corrección y no se amplía ni se corrige acá; si se decide cerrarlo,
  es un spec aparte.

## Proposed Approach

Reemplazar, en los flujos de `evidenciaAntes`/`Durante`/`Despues`/`evidenciaDisputa`, el patrón
`FileReader.readAsDataURL()` + guardar base64, por el mismo patrón de dos pasos ya usado en
`RevisionTrabajoDialog.tsx` para fotos/video de corrección: 1) subir vía `adjuntarFotos(...)` a
`POST /files`, 2) confirmar la acción (transición de estado, nota de texto) contra el endpoint
correspondiente, que ya NO recibe contenido de fotos en el body — solo lo que sigue siendo texto
(ej. `nota`).

Para la lectura: generalizar el patrón de `fetchArchivosCorreccion` (`solicitudesStore.ts`) a un
método reusable que acepte cualquier `object` (ej. `fetchArchivosPorObjeto(objectId, object)`), y
usarlo desde cada componente que hoy lee `solicitud.fotos`/`evidenciaX` directamente del objeto.

Para los datos existentes: un script de backfill (uno-y-listo, no parte del arranque normal del
servidor) que recorra las solicitudes con contenido base64 en estos campos, decodifique cada
`data:` URL, la escriba a disco en `./uploads/` con el mismo mecanismo que usa `FilesService`, cree
la fila correspondiente en `files`, y una vez migrado todo, se pueda dropear la columna via
migración de schema.

## Backend Impact

- `server/src/solicitudes/solicitud.entity.ts` — eliminar las columnas `fotos`, `evidenciaAntes`,
  `evidenciaDurante`, `evidenciaDespues`, `evidenciaDisputa`. Migración de schema (patrón
  recrear-tabla ya usado en este proyecto).
- `server/src/solicitudes/dto/subir-evidencias.dto.ts` y
  `server/src/solicitudes/dto/subir-evidencia-disputa.dto.ts` — ya no reciben arrays de fotos;
  revisar qué les queda (`nota` para evidencias; `subir-evidencia-disputa` podría no necesitar
  body en absoluto si su único rol pasa a ser autorización, sin contenido que validar).
- `server/src/solicitudes/solicitudes.service.ts` (`subirEvidencias`, `subirEvidenciaDisputa`) —
  dejan de escribir contenido en columnas; mantienen su lógica de autorización/validación de
  estado tal cual (dueño/asignado, `estado` correcto) — ese chequeo sigue siendo necesario aunque
  el contenido ya haya sido subido por separado vía `/files`.
- `server/src/solicitudes/solicitudes.service.ts` (`findOne`/`findAll`) — ya no seleccionan estas
  columnas (porque dejan de existir).
- **Script de backfill** (nuevo, standalone, no integrado al flujo de deploy): recorrer
  solicitudes con contenido base64 pendiente, migrarlo a `files` + disco, y limpiar/dropear las
  columnas viejas al terminar.
- **Antes del backfill**: identificar y eliminar las solicitudes de prueba de sesiones recientes
  (confirmar con el usuario cuáles, o filtrar por un criterio razonable como usernames de prueba
  usados durante esta sesión de desarrollo).

## Frontend Impact

Archivos confirmados que leen estos campos hoy y necesitan migrar a consultar `/files`:

- `src/components/SolicitudDetailDialog.tsx` (líneas ~222-226, `solicitud.fotos`)
- `src/components/RevisionTrabajoDialog.tsx` (líneas ~98-100, `solicitud.evidenciaAntes/Durante/Despues`)
- `src/components/EvidenciasUploadDialog.tsx` — `handleFile`/`handleFileDisputa` (conversión a
  base64 a eliminar), `tieneEvidenciaPrevia` (líneas ~177-179, hoy lee longitud de los arrays —
  pasa a consultar `/files`), render de evidencia de disputa (líneas ~607-614)
- `src/components/EvidenciasReadOnly.tsx` (líneas ~14-17, ~46-49, ~69-84 — recibe estos campos
  como props, pasa a recibir las rutas ya resueltas desde el padre o a hacer su propio fetch)
- `src/pages/AdminSolicitudDetail.tsx` (líneas ~265-268, pasa estos campos a `EvidenciasReadOnly`)
- `src/store/solicitudesStore.ts` — tipos `EVIDENCIA_FIELD`-equivalentes y cualquier referencia a
  estos campos en las firmas de `subirEvidencias`/`subirEvidenciaDisputa`; agregar el método
  genérico de fetch por objeto.
- `src/types/solicitud.ts` — eliminar estos campos del tipo `Solicitud`.

## Verificación

1. `cd server && npm run migration:run` contra un ambiente de prueba — confirmar que la migración
   de schema corre sin error.
2. Correr el script de backfill contra una copia de la base de producción (nunca directo en
   producción sin probar antes) y verificar que el contenido migrado es idéntico al original
   (comparar bytes de una foto antes/después).
3. `cd server && npm run test` + `npm run test:e2e`, y `npm run test` (frontend) — confirmar que
   pasan los tests actualizados/nuevos.
4. Prueba manual completa del flujo de evidencia: trabajador sube evidencia antes/durante/después,
   cliente la revisa, se abre una disputa con evidencia adicional — confirmar que todo se ve y
   funciona igual que antes, pero `GET /solicitudes/:id` ya no incluye contenido pesado (confirmar
   con DevTools que el `Content-Length` baja de MB a KB).
5. Confirmar en producción (después de correr el backfill) que la solicitud que mostraba 33MB ya
   no lo hace.

---
Al implementar: iniciar una sesión de Plan Mode referenciando este archivo — dado el alcance
(elimina columnas, afecta 7+ archivos frontend, requiere backfill manual en producción), amerita
una investigación de Plan Mode completa antes de tocar código. Delegar la implementación vía
`senior-nest-developer` / `senior-react-developer`.
