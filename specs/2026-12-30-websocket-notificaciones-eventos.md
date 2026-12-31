# Spec: WebSocket para notificaciones y eventos en tiempo real

**Status:** implemented
**Date:** 2026-12-30
**Area:** both

## Problem / Context

Hoy nada llega al navegador por push: el frontend solo se entera de un cambio cuando vuelve a
pedirlo. Inventario verificado en el código (2026-12-30):

| Dónde | Mecanismo actual | Intervalo |
|---|---|---|
| Notificaciones (`src/store/notificacionesStore.ts`, `src/components/NotificacionesMenu.tsx`) | **Sin polling**: `fetchAll()` una sola vez al montar `NotificacionesMenu` (solo existe en `Dashboard.tsx` y `Perfil.tsx`) | — (solo al navegar/recargar) |
| Estado del pago tras checkout (`src/hooks/usePagoPolling.ts`, usado por `PagoFlowDialog.tsx` y `BotonPagoBoldDialog.tsx`) | `setInterval` a `GET /pagos/:id/estado` mientras `step === "procesando"`; aviso "tardando" a los 60 s; sigue en `sin_confirmar` | 3,5 s |
| Chat (`src/components/ChatSolicitudDialog.tsx` → `mensajesStore.fetchBySolicitud`) | `setInterval` mientras el diálogo está abierto | 4 s |
| Dashboard (`src/pages/Dashboard.tsx`) | `solicitudesStore.fetchAll()` al montar y tras `onAceptar` | — |
| `AdminPagos.tsx`, `AdminSolicitudes.tsx`, `AdminSolicitudDetail.tsx` | fetch al montar (y tras acciones propias) | — |
| Backend `server/src/pagos/monitoreo-pagos.job.ts` | `@Cron(EVERY_5_MINUTES)` → `marcarPagosSinConfirmar` | 5 min (no cambia) |

Consecuencias: el badge de notificaciones no cambia hasta recargar o cambiar de página (un cliente
con el Dashboard abierto no ve llegar una `nueva_oferta`); el Dashboard muestra estados viejos
(p. ej. el trabajador sube evidencias → `revision` y el cliente no lo ve); y dos polls
(chat 4 s, pago 3,5 s) generan tráfico constante.

**Emisión en el backend.** Toda notificación persistida pasa por
`NotificacionesService.crear` (`server/src/notificaciones/notificaciones.service.ts`), directo o vía
`notificarAdmins` (que itera admins y llama `crear`). Los helpers privados resilientes `notificar()`
de `SolicitudesService`, `OfertasService`, `PagosService` y `MensajesService` la envuelven en
try/catch. Tipos emitidos hoy: `nueva_oferta`, `oferta_aceptada`, `oferta_rechazada_por_cancelacion`,
`solicitud_en_ejecucion`, `solicitud_finalizada`, `solicitud_cancelada`, `solicitud_abandonada`,
`solicitud_en_disputa`, `disputa_resuelta`, `nuevo_mensaje`, `pago_aprobado`, `pago_rechazado`,
`pago_sin_confirmar`, y para admins `solicitud_cancelada_admin`, `solicitud_abandonada_admin`,
`pago_sin_confirmar_admin`, `pago_solicitud_cancelada_admin`, `pago_conflicto_webhook_admin`.
Todas se crean **después** de que la operación/transacción se confirmó.

Cambios de estado **sin** notificación hoy (relevantes para refrescar vistas): `publicar`
(`borrador → publicado`), `subirEvidencias` (`→ revision`), `solicitarCorreccion`
(`→ corrigiendo`, solo notifica si abre disputa), `PagosService.resolverManual` y otros cambios de
`Pago.estado` (`retenido`, `liberado`, `reembolsado`, `pendiente_reconciliacion_manual`).

**Auth.** JWT (`@nestjs/jwt` + `passport-jwt`, `server/src/auth/jwt.strategy.ts`), payload
`{ sub, username, role, name }`, expira en `JWT_EXPIRES_IN` (default `7d`), secreto
`JWT_SECRET`; `validate()` no consulta la BD. En el frontend el token vive en `authStore`
(`sessionStorage`, por pestaña); `logout()` solo limpia el store.

**Infra.** Un solo proceso backend (`docker-compose.yml`, servicio `backend`, puerto 3001
interno). `nginx.conf` (montado desde el repo, bloques :80 y :443) hace `proxy_pass
http://backend:3001/` en `location /api/` (quita el prefijo `/api`) con `proxy_http_version 1.1`
pero **sin** headers `Upgrade`/`Connection` ni timeouts largos: hoy un WebSocket no pasaría. El
frontend de prod se compila con `VITE_API_URL=/api`; en dev es `http://localhost:3001`.
`app.enableCors()` está abierto.

## Goals

1. **Conexión autenticada.** El frontend abre una única conexión en tiempo real por pestaña tras
   login y la cierra en logout. El backend rechaza el handshake sin JWT válido (mismo secreto y
   expiración que REST). Cada socket se une solo a la sala de su usuario (`user:<username>`) y,
   si `role === 'admin'`, a `rol:admin`. El cliente no puede unirse a salas ni enviar eventos que
   el servidor procese en v1 (canal solo servidor → cliente).
2. **Aislamiento.** Ningún usuario recibe un evento destinado a otro. Verificable con tests: un
   evento emitido a `user:A` no llega a un socket de `B`; un no-admin nunca está en `rol:admin`.
3. **`notificacion:nueva`.** Toda notificación persistida por `NotificacionesService.crear`
   (incluidas las de `notificarAdmins`) se emite al dueño en el mismo momento. Con el Dashboard o
   Perfil abiertos, el badge y la lista se actualizan sin recargar.
4. **`pago:estado`.** Cuando cambia `Pago.estado`, el cliente dueño del pago y `rol:admin` lo
   reciben; los diálogos de pago resuelven aprobado/rechazado/`sin_confirmar` por el evento, sin
   polling.
5. **`mensaje:nuevo`.** Un mensaje nuevo llega a las demás partes que pueden ver ese chat (cliente,
   trabajador asignado y, si aplica, admin mediando), y el `ChatSolicitudDialog` abierto lo
   muestra por el evento, sin polling.
6. **`solicitud:actualizada`.** Cuando una solicitud cambia de estado (o de ofertas), las partes
   involucradas reciben una señal y la vista afectada se refresca vía la API REST existente, sin
   reintroducir un loop N+1 de fetch por solicitud.
7. **Payloads mínimos que respetan la visibilidad.** Ningún evento trae datos que el destinatario
   no podría leer por REST según `specs/2026-12-30-visibilidad-solicitudes-por-rol.md` (approved).
   Regla: `notificacion:nueva` y `pago:estado` llevan datos propios del destinatario;
   `mensaje:nuevo` y `solicitud:actualizada` son **señales con ids** y el frontend relee por REST
   (que aplica la visibilidad).
8. **Se elimina el polling.** `usePagoPolling` y `ChatSolicitudDialog` dejan de usar
   `setInterval`; no queda ningún polling periódico en el frontend para notificaciones, pagos ni
   chat.
9. **Puesta al día en cada (re)conexión.** Como los eventos perdidos durante una desconexión no se
   reenvían, en cada `connect` (inicial y reconexión) el frontend relee: las notificaciones; el
   estado del pago si hay un diálogo de pago abierto esperando resolución; y los mensajes si hay un
   chat abierto. Los diálogos de pago y chat también hacen una lectura inicial al abrirse (como
   hoy).
10. **Aviso de "sin conexión en tiempo real".** Si el socket se desconecta y no logra reconectar
    (tras los reintentos automáticos), el usuario ve un aviso visible de "sin conexión en tiempo
    real" con opción de reintentar la conexión / recargar. Como mínimo se muestra dentro de un
    diálogo de pago en `procesando` y en el chat abierto.
11. **Funciona en producción** detrás de nginx sobre `https://136.119.162.65` (WSS por `/api/`) y
    en dev directo contra `localhost:3001`.
12. **Un fallo del canal en tiempo real nunca rompe la operación de negocio** que lo dispara (mismo
    criterio resiliente que `notificar()`): se loguea y sigue.

## Non-Goals / Out of Scope

- **Varias réplicas del backend / Redis adapter.** Las salas viven en memoria del único proceso.
  Si algún día hay más de una réplica (o se separa el cron), hará falta `@socket.io/redis-adapter`
  (o equivalente) y sticky sessions en nginx — se documenta, no se hace.
- Entrega garantizada / replay de eventos perdidos (outbox, ids de secuencia). La fuente de verdad
  sigue siendo la API REST; el socket solo acelera.
- Enviar mensajes de chat o ejecutar acciones **por** el socket (el envío sigue siendo
  `POST` REST). Indicadores de "escribiendo…", leído/no leído en tiempo real, presencia online.
- Push del navegador (Service Worker / Web Push), sonidos, toasts nuevos por cada evento — v1 solo
  actualiza badge, listas y diálogos abiertos.
- Evento de "solicitud publicada" a todos los trabajadores (`solicitud:publicada` / sala
  `rol:trabajador`): queda para v2; el trabajador ve las nuevas solicitudes al recargar/navegar.
- Polling de respaldo cuando el socket está caído (decisión explícita: se elimina; ver riesgo
  residual en Proposed Approach §5).
- Notificaciones en páginas admin que hoy no tienen `NotificacionesMenu` (`/admin/*`).
- Nuevos tipos de notificación persistida (p. ej. avisar al cliente cuando el trabajador sube
  evidencias). `solicitud:actualizada` refresca la vista, pero no crea filas en `notificaciones`.
- Revalidar el usuario contra la BD en cada evento (usuario borrado o con rol cambiado sigue con su
  JWT hasta que expira — mismo comportamiento que REST hoy).
- Email: lo cubre `specs/2026-12-30-notificaciones-email-resend.md` (ver nota de coordinación).

## Proposed Approach

**1. Librería — recomendación: socket.io** (`@nestjs/websockets` + `@nestjs/platform-socket.io`
en `server/`, `socket.io-client` en el frontend), en lugar de `ws` nativo. Motivos: salas por
usuario/rol nativas (con `ws` habría que mantener un `Map<username, Set<socket>>` a mano),
reconexión automática con backoff en el cliente, heartbeat incluido, `handshake.auth` para mandar
el token sin ponerlo en la URL, y camino directo a un Redis adapter si algún día hay réplicas.
Costo: ~protocolo propio (no es WS "pelado") y una dependencia más en cada lado; aceptable. Nest
11 soporta ambos paquetes oficialmente.

**2. Backend — módulo nuevo `server/src/realtime/`.**

- `RealtimeGateway` (`@WebSocketGateway`, server → cliente): en `handleConnection` lee
  `socket.handshake.auth.token`, lo verifica con `JwtService` (mismo secreto/expiración que
  `JwtStrategy`; reusar la config de `AuthModule` para no divergir — ver la nota del
  `JWT_SECRET` en CLAUDE.md), y si falla desconecta con error `unauthorized`. Si es válido guarda
  el payload en `socket.data.user` y une el socket a `user:<username>` y, si es admin, a
  `rol:admin`. No registra `@SubscribeMessage` en v1. Opcional (Plan Mode): desconectar al llegar
  el `exp` del token.
- `RealtimeService` (exportado): la única API para emitir — algo como
  `aUsuario(username, evento, payload)`, `aUsuarios(usernames[], …)`, `aAdmins(…)`. Cada emisión
  envuelta en try/catch + `logger.error` (nunca propaga). No depende de ningún otro servicio de
  dominio (evita ciclos de DI).

**3. Puntos de emisión.**

- **Notificaciones — mismo punto que el email.** `NotificacionesService.crear`, después de
  persistir, emite `notificacion:nueva` al `userUsername` con la `Notificacion` guardada (la misma
  forma que devuelve `GET /notificaciones`). Es el mismo lugar donde el spec de email engancha su
  despacho no bloqueante: `crear` queda como el único punto de salida de notificaciones hacia los
  canales (persistida → WebSocket → email), cada canal independiente y con su propio try/catch.
  Ningún caller cambia; `notificarAdmins` lo hereda gratis.
- **Eventos de estado** (no todos tienen notificación asociada, por eso no se derivan de ella): se
  emiten desde el servicio que hace el cambio, después del commit, vía `RealtimeService`:
  - `pago:estado` — en cada cambio de `Pago.estado` en `PagosService` (`aplicarResultado` del
    webhook, `marcarPagosSinConfirmar`, `resolverManual`, `reembolsar`, `marcarEstado`, movimientos
    por cancelación/disputa). Idealmente un único helper privado de `PagosService` por el que pasen
    todos. Destinatarios: el cliente dueño del pago y `rol:admin`.
  - `mensaje:nuevo` — en `MensajesService.crear`, a las mismas partes que hoy reciben
    `nuevo_mensaje` **más** las que tienen el chat abierto (cliente, trabajador asignado; admins si
    la solicitud está en disputa, coherente con `2026-10-24-chat-visible-admin-disputa.md`), sin el
    autor.
  - `solicitud:actualizada` — en las transiciones de `SolicitudesService` (`publicar`, `aprobar`,
    `subirEvidencias`, `solicitarCorreccion`, `abrirDisputa`, `resolverDisputa`, `cancelar`,
    `abandonar`, edición) y de `OfertasService` (`crear` oferta, `aceptar`, rechazos). Destinatarios:
    cliente dueño, trabajador asignado, trabajadores con oferta en esa solicitud y `rol:admin`.

**4. Contrato de eventos (servidor → cliente), v1:**

| Evento | Payload | Destinatarios |
|---|---|---|
| `notificacion:nueva` | `Notificacion` completa (`id, tipo, mensaje, solicitudId, object, objectId, leido, createdAt`) | `user:<dueño>` |
| `pago:estado` | `{ pagoId, solicitudId, estado }` | `user:<cliente del pago>` + `rol:admin` |
| `mensaje:nuevo` | `{ solicitudId, mensajeId }` | partes del chat menos el autor |
| `solicitud:actualizada` | `{ solicitudId, estado }` | partes de la solicitud + admins |

Nombres en formato `dominio:accion`; payloads sin nombres, ubicación, precios ni contenido de
mensajes (excepto la notificación, que ya es del destinatario). Un `estado` en
`solicitud:actualizada` no filtra nada: un destinatario siempre puede leer el estado de una
solicitud de la que es parte.

**5. Frontend — un único cliente de socket.**

- Nuevo store/módulo (p. ej. `src/store/realtimeStore.ts` o `src/lib/realtime.ts`, decisión de
  Plan Mode) que se suscribe a `authStore`: conecta cuando hay `token`, desconecta en `logout()` y
  reconecta si cambia el token. Expone `conectado: boolean`.
- URL: derivada de `BASE_URL` de `src/lib/apiClient.ts` — en prod mismo origen con
  `path: "/api/socket.io"` (nginx quita `/api` → el backend ve `/socket.io`); en dev
  `http://localhost:3001` con el path por defecto. Token en `auth: { token }`, no en query string
  (evita que quede en logs de nginx).
- Despacho a los stores existentes, sin lógica nueva en componentes:
  - `notificacion:nueva` → `notificacionesStore` agrega al inicio (dedupe por `id`) y recalcula
    `noLeidas`.
  - `pago:estado` → el hook de pago (sucesor de `usePagoPolling`) reacciona igual que hoy a una
    respuesta de `GET /pagos/:id/estado` (aprobado/`retenido` → éxito, `rechazado` → error,
    `sin_confirmar` → aviso), para el `pagoId` activo.
  - `mensaje:nuevo` → si ese chat está abierto/cargado, `mensajesStore.fetchBySolicitud(id)`.
  - `solicitud:actualizada` → refresca la solicitud afectada en `solicitudesStore` (una sola
    lectura, con debounce/coalescing si llegan varias seguidas); nunca un loop por la lista. En
    admin, las páginas `/admin/*` abiertas se refrescan con las señales de `rol:admin`
    (`solicitud:actualizada`, `pago:estado`).
- **Sin polling.** Se eliminan los `setInterval` de `usePagoPolling` (3,5 s) y
  `ChatSolicitudDialog` (4 s). Se conserva una lectura única al abrir el diálogo (pago en
  `procesando` → `GET /pagos/:id/estado`; chat → `fetchBySolicitud`) y el aviso de "tardando" a
  los 60 s del flujo de pago (ahora por temporizador, no por ticks de poll).
- **Refetch en cada `connect`** (inicial y reconexión): `notificacionesStore.fetchAll()`; si hay
  un diálogo de pago esperando resolución, una lectura de `GET /pagos/:id/estado`; si hay un chat
  abierto, `fetchBySolicitud` de ese chat. Mecanismo concreto (suscripción al `conectado` del
  store, registro de "vistas activas", etc.) lo decide Plan Mode.
- **Aviso de "sin conexión en tiempo real".** Cuando socket.io agota los reintentos automáticos
  (o se recibe `connect_error` de auth), el store expone ese estado y la UI muestra un aviso con
  "Reintentar" (fuerza una nueva conexión + refetch) y "Recargar". Mínimo en el diálogo de pago en
  `procesando` y en el chat abierto; si además va global (p. ej. en el header), lo decide Plan Mode.
- **Riesgo residual (aceptado).** Sin polling, si el socket se cae y no logra reconectar, el
  cliente **no ve la confirmación del pago** (ni mensajes nuevos, ni cambios de estado) hasta que
  reintente o recargue. El pago en sí no se afecta: el webhook de Bold sigue siendo la fuente de
  verdad y el backend procesa igual; solo la pantalla queda desactualizada. El aviso anterior es la
  mitigación; si en la práctica genera soporte, reconsiderar un poll de respaldo solo para pagos.

**6. Infra.**

- `nginx.conf`, ambos bloques (:80 y :443): headers de upgrade para el WebSocket (`Upgrade
  $http_upgrade`, `Connection` vía `map $http_upgrade $connection_upgrade`) y
  `proxy_read_timeout`/`proxy_send_timeout` holgados (> intervalo de ping de socket.io, p. ej.
  algunos minutos). Puede ser un `location /api/socket.io/` dedicado o extender `/api/`; decisión
  de Plan Mode. Como `nginx.conf` se monta desde el repo, aplicar el cambio es un reload del
  contenedor `frontend`, sin rebuild de imagen (verificar que el deploy actualice el archivo en la
  VM).
- `docker-compose.yml`: sin cambios (un solo `backend`). Documentar en el propio compose/nginx que
  escalar a réplicas requiere Redis adapter + sticky sessions.
- CORS del gateway alineado con `app.enableCors()` (en prod es mismo origen).

**Nota de coordinación — email (`specs/2026-12-30-notificaciones-email-resend.md`).** Ambos specs
enganchan en `NotificacionesService.crear` después de persistir, cada canal fire-and-forget e
independiente. Este spec no depende de que el de email esté implementado ni al revés; quien se
implemente segundo solo agrega su llamada junto a la del primero. Si en el futuro crecen los
canales, se puede extraer un `NotificacionDispatcher`, pero no es necesario para v1.

## Backend Impact

- Nuevas dependencias: `@nestjs/websockets`, `@nestjs/platform-socket.io` (y `socket.io`
  transitivo).
- Nuevo `server/src/realtime/` (`realtime.module.ts`, `realtime.gateway.ts`,
  `realtime.service.ts`), importado en `AppModule`; necesita `JwtService` de `AuthModule`
  (exportarlo si hoy no lo está).
- `NotificacionesService` (+ `notificaciones.module.ts`): inyecta `RealtimeService`, emite en
  `crear`.
- `PagosService`: emisión de `pago:estado` en cada cambio de estado (idealmente vía un helper).
- `MensajesService.crear`: emite `mensaje:nuevo`.
- `SolicitudesService` y `OfertasService`: emiten `solicitud:actualizada` tras cada transición
  (después del commit de `DataSource.transaction` en `aceptar`/`cancelar`/`abandonar`).
- Sin cambios de entidades ni migraciones. Sin cambios en endpoints REST.
- Tests: handshake rechaza sin token / token inválido / expirado; acepta válido y une a
  `user:<username>` (+ `rol:admin` solo para admin); cada servicio emite el evento correcto a los
  destinatarios correctos y a nadie más; un fallo de emisión no rompe la operación.
- `main.ts`/`bootstrap.ts`: socket.io usa el adapter por defecto sobre el mismo HTTP server del
  puerto 3001; no se necesita puerto nuevo.

## Frontend Impact

- Nueva dependencia `socket.io-client`.
- Nuevo cliente/store de tiempo real ligado a `authStore` (conexión/desconexión/reconexión,
  `conectado`).
- `notificacionesStore`: acción para insertar una notificación entrante (dedupe por `id`).
- `src/hooks/usePagoPolling.ts` (probablemente renombrado): sin `setInterval`; lectura inicial +
  `pago:estado` del `pagoId` activo + lectura en reconexión; temporizador de "tardando" a 60 s.
  `PagoFlowDialog.tsx` / `BotonPagoBoldDialog.tsx`: agregan el aviso de "sin conexión en tiempo
  real"; sus tests de "polling" (`PagoFlowDialog.test.tsx`, `BotonPagoBoldDialog.test.tsx`) se
  reescriben para resolver por evento.
- `ChatSolicitudDialog.tsx`: sin `setInterval`; lectura al abrir, refetch por `mensaje:nuevo` y en
  reconexión; aviso de "sin conexión". `ChatSolicitudDialog.test.tsx` ("hace polling…") se
  reescribe.
- Páginas `/admin/*` (`AdminPagos`, `AdminSolicitudes`, `AdminSolicitudDetail`): refresco por las
  señales de `rol:admin`.
- `solicitudesStore` (+ `Dashboard.tsx`, `Perfil.tsx`, páginas admin si aplica): refresco de la
  solicitud afectada por `solicitud:actualizada`.
- `nginx.conf` (raíz) — upgrade + timeouts (ver §6).
- Tests con socket mockeado: despacho de cada evento al store correcto, conexión solo con token,
  desconexión en logout, refetch en reconexión (notificaciones, pago abierto, chat abierto), aviso
  de "sin conexión" cuando se agotan los reintentos, y ausencia de `setInterval` en pago y chat.

## Open Questions

Ninguna abierta. Decisiones resueltas con el usuario (2026-12-30):

- Eventos v1: los cuatro (`notificacion:nueva`, `pago:estado`, `mensaje:nuevo`,
  `solicitud:actualizada`).
- Polling: **se elimina** en pago y chat; mitigación = refetch en (re)conexión + aviso de "sin
  conexión en tiempo real" con reintentar/recargar; riesgo residual documentado en §5.
- Admin: recibe señales globales `solicitud:actualizada` y `pago:estado` vía `rol:admin`, además de
  sus `notificacion:nueva`.
- socket.io; JWT en `handshake.auth.token` verificado en el handshake (mismo secreto/expiración que
  REST), desconexión al vencer `exp`, sin reintento en bucle ante `unauthorized`; una conexión por
  pestaña.
- `mensaje:nuevo` y `solicitud:actualizada` son señales con ids (relectura por REST).
- Sin `solicitud:publicada` en v1.
- Ajustes de nginx (upgrade + timeouts en ambos bloques) incluidos.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
