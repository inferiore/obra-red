# Spec: Notificaciones por correo electrónico (Resend detrás de una capa `EmailProvider`)

**Status:** implemented
**Date:** 2026-12-30
**Area:** both (backend principal; frontend mínimo en `Perfil.tsx`: preferencia de correo y badge de email)

## Problem / Context

Hoy todas las notificaciones son solo in-app: `NotificacionesService.crear` / `notificarAdmins`
(`server/src/notificaciones/notificaciones.service.ts`) persisten una fila `Notificacion`
(`userUsername`, `tipo`, `mensaje`, `solicitudId`, `object`, `objectId`, `leido`) y el usuario solo
se entera si abre la app y mira la campana. Para eventos que pasan cuando el usuario no está
conectado (un trabajador ofertó, el webhook de Bold aprobó el pago, el trabajador abandonó, se abrió
una disputa, un pago quedó sin confirmar) eso significa que el usuario se entera tarde o nunca.

El spec original de notificaciones (`specs/2026-09-10-sistema-notificaciones.md`) prometía "una
abstracción de canal (interno / SMS / Email / Push)", pero **no se construyó**: no existe ningún
concepto de canal en `server/src` — `NotificacionesService` solo escribe en la tabla. Tampoco existe
ningún envío de correo en el backend.

El usuario quiere usar **Resend** para enviar correos, pero **detrás de una capa propia** ("hoy
Resend, mañana quizás otro"), igual que ya se hizo con pagos: el código de negocio depende de
`PaymentProvider` / token `PAYMENT_PROVIDER` (`server/src/pagos/payment-provider.interface.ts`) y
la única implementación concreta es `BoldPaymentProvider`, enlazada en `pagos.module.ts` con
`{ provide: PAYMENT_PROVIDER, useClass: BoldPaymentProvider }`.

### Tipos de notificación que se emiten hoy

Todos pasan por `NotificacionesService.crear` (directo o vía el helper privado resiliente
`notificar(...)` que cada service tiene, con try/catch + `logger.error`) o por `notificarAdmins`.

| `tipo` | Destinatario | Origen |
|---|---|---|
| `nueva_oferta` | cliente | `OfertasService.create` |
| `oferta_aceptada` | trabajador | `OfertasService.aceptar` (tras la transacción; solo corre desde el webhook de Bold) |
| `solicitud_en_ejecucion` | cliente | `OfertasService.aceptar` (mismo momento que `pago_aprobado`) |
| `pago_aprobado` / `pago_rechazado` | cliente | `PagosService` (resultado de Bold) |
| `pago_sin_confirmar` | cliente y trabajador | `PagosService` (job de monitoreo) |
| `pago_sin_confirmar_admin` | admins | `PagosService` (job de monitoreo) |
| `pago_conflicto_webhook_admin` | admins | `PagosService` (webhook tras resolución manual) |
| `pago_solicitud_cancelada_admin` | admins | `PagosService` (pago sobre solicitud cancelada) |
| `solicitud_finalizada` | trabajador | `SolicitudesService` (cliente aprueba trabajo) |
| `solicitud_cancelada` | trabajador asignado / cliente (si cancela admin) | `SolicitudesService.notificarCancelacion` |
| `oferta_rechazada_por_cancelacion` | trabajadores con oferta pendiente | `SolicitudesService.notificarCancelacion` |
| `solicitud_cancelada_admin` | admins | `SolicitudesService.notificarCancelacion` |
| `solicitud_abandonada` | cliente | `SolicitudesService` (abandono) |
| `solicitud_abandonada_admin` | admins | `SolicitudesService` (abandono) |
| `solicitud_en_disputa` | cliente y trabajador | `SolicitudesService.notificarDisputa` |
| `disputa_resuelta` | cliente y trabajador | `SolicitudesService` (resolución de disputa) |
| `nuevo_mensaje` | la otra parte (o ambas si escribe un admin) | `MensajesService` |

Specs en curso agregan más tipos (p. ej. `pago_conciliado` en
`specs/2026-12-30-conciliacion-manual-pagos.md`, y una notificación al cliente cuando un admin edita
su solicitud en `specs/2026-12-30-edicion-solicitudes.md`). Este spec no depende de ellos: un tipo
nuevo es solo in-app hasta que alguien lo agregue explícitamente a la lista de tipos con correo.

### Estado actual del email del usuario

- `User.email` ya existe (`server/src/users/user.entity.ts`): `nullable`, **no único**, sin
  validación de formato en el backend (`RegisterDto` y `UpdateProfileDto` usan solo `@IsString()`).
- El frontend sí lo exige y valida: `Register.tsx` (zod `.email()`, obligatorio) y
  `EditarPerfilDialog.tsx` (zod `.email()`). O sea, todo usuario registrado por la UI tiene un correo
  con formato válido, pero **nadie verificó que sea suyo**.
- Los usuarios del seed (`server/src/database/seed.ts`: `cliente`, `trabajador`, `trabajador2`,
  `admin`) **no tienen email**. Usuarios creados por API directa podrían tener `null` o basura.
- `Perfil.tsx` muestra cosas falsas relacionadas: un `Switch` "Correo electrónico" en la tarjeta
  "Notificaciones" que es solo `useState(true)` local (no se guarda ni hace nada), y un badge
  "Correo electrónico — Verificado" hardcodeado en la tarjeta "Verificación".

### Restricción de infraestructura: no hay dominio

Producción corre solo por IP (`https://136.119.162.65`), sin dominio. Resend **exige un dominio
verificado** (registros DNS SPF + DKIM, y recomendado DMARC) para enviar desde una dirección propia a
destinatarios arbitrarios. Sin dominio, Resend solo permite enviar desde `onboarding@resend.dev`
**y únicamente a la dirección de correo de la cuenta dueña de Resend** (modo prueba). Es decir: **sin
dominio, este feature no puede llegarle a clientes/trabajadores reales.** Además, los links de los
correos apuntarían a una IP, lo que empeora la entregabilidad (filtros de spam penalizan links a IPs)
y, si el certificado HTTPS de la IP no es de una CA pública, el usuario vería una advertencia de
seguridad al hacer clic.

## Goals

- Existe una capa propia de envío de correo en el backend: una interfaz `EmailProvider` + token DI
  `EMAIL_PROVIDER`, y una única implementación `ResendEmailProvider`. Ningún service de negocio
  (`NotificacionesService` incluido) importa el SDK de Resend ni conoce sus tipos; cambiar de
  proveedor = escribir otra clase que implemente `EmailProvider` y cambiar el `useClass` en un solo
  módulo.
- Los templates de correo viven en la capa propia (no en Resend, no como "templates" alojados en el
  dashboard de Resend): un layout base con branding mínimo de ObraRed + contenido por tipo, en
  español, generando siempre **HTML y texto plano**.
- Cuando se crea una notificación in-app cuyo `tipo` está en la lista de tipos con correo, y el
  destinatario tiene email y no desactivó los correos, se le envía además un correo con asunto
  propio del tipo, el texto de la notificación y un botón/link a la app. Lista decidida:
  - Cliente: `nueva_oferta`, `pago_aprobado`, `solicitud_abandonada`, `solicitud_cancelada`
    (cuando cancela un admin), `solicitud_en_disputa`, `disputa_resuelta`.
  - Trabajador: `oferta_aceptada`, `solicitud_finalizada`, `solicitud_cancelada`,
    `solicitud_en_disputa`, `disputa_resuelta`.
  - Admins: `pago_sin_confirmar_admin`, `pago_conflicto_webhook_admin`,
    `pago_solicitud_cancelada_admin` (requieren acción manual).
  - Quedan **solo in-app**: `nuevo_mensaje` (demasiado ruido), `solicitud_en_ejecucion` (llega junto
    con `pago_aprobado` por el mismo webhook), `pago_rechazado` (el cliente está en el flujo de
    pago), `pago_sin_confirmar` (el resultado llega después), `oferta_rechazada_por_cancelacion`,
    `solicitud_cancelada_admin`, `solicitud_abandonada_admin` (informativas). Cualquier tipo nuevo
    es solo in-app hasta agregarlo explícitamente a la lista.

  Como `solicitud_cancelada` es un único `tipo` para ambos roles, la lista blanca se evalúa por
  `tipo` (el correo sale para quien reciba esa notificación); el caso "cliente solo cuando cancela un
  admin" ya lo garantiza `notificarCancelacion`, que solo le notifica al cliente en ese caso.
- Cada usuario (incluidos los admins) puede apagar todos sus correos con un único interruptor
  `notificacionesEmail` (default encendido) en `Perfil.tsx`; apagado → no recibe ningún correo, pero
  sigue recibiendo todas las notificaciones in-app.
- `Perfil.tsx` deja de mostrar el badge falso "Correo electrónico — Verificado": pasa a decir
  "Registrado" si el usuario tiene email (y no muestra badge de verificado en ningún caso).
- El backend rechaza (400) un `email` con formato inválido en registro y en `PATCH /users/me`; el
  campo sigue siendo opcional.
- Un fallo al enviar el correo (Resend caído, API key inválida, email inválido, rate limit, timeout)
  **nunca** hace fallar la operación de negocio ni impide que la notificación in-app se guarde; solo
  queda un `logger.error`. El envío no agrega latencia perceptible a la respuesta HTTP de la operación
  que lo dispara.
- El envío de correos está detrás de un flag `EMAIL_ACTIVO` que por defecto está **apagado** (solo
  se activa con el valor exacto `"true"`, igual que `MONITOREO_PAGOS_ACTIVO`). Con el flag apagado el
  comportamiento de la app es idéntico al actual.
- Todas las claves (`RESEND_API_KEY`, etc.) se leen con `ConfigService` en tiempo de llamada (no en
  evaluación de módulo — ver gotcha de `JWT_SECRET` en `CLAUDE.md`), y llegan a producción vía
  GitHub Secrets/Vars + el bloque "solo si no está vacío" de `.github/workflows/deploy.yml`, con
  entrada documentada en `server/.env.production.example`.
- Existe un modo de prueba utilizable **sin dominio**: con `EMAIL_REDIRIGIR_A` configurado, todos los
  correos se envían a esa única dirección (la de la cuenta de Resend) en vez del destinatario real,
  indicando en el asunto/cuerpo a quién iban dirigidos — así se puede validar el flujo y los
  templates en producción antes de tener dominio.
- Todo texto que viene de usuarios y se interpola en el HTML (motivos de cancelación/abandono,
  nombres, etc. — ya vienen dentro de `mensaje`) se escapa; un `motivo` con `<script>` o HTML no se
  renderiza como HTML en el correo.

## Non-Goals / Out of Scope

- **Comprar/configurar el dominio y verificarlo en Resend** — hoy **no hay dominio**. Es un requisito
  operativo pendiente (bloqueante para encender el envío a usuarios reales), no código: comprar un
  dominio (p. ej. `.co` / `.com.co`), verificar un subdominio de envío en Resend (SPF/DKIM + DMARC
  `p=none` para empezar) y, de paso, servir la app en el dominio con certificado válido para que los
  links no apunten a una IP. Este spec se implementa y despliega igual, con `EMAIL_ACTIVO=false`.
- Hacer `email` obligatorio en el backend o verificar el email (link de confirmación) — queda para un
  spec aparte, idealmente cuando haya dominio. Tampoco correos transaccionales no ligados a
  notificaciones (bienvenida, recuperar contraseña).
- Cola persistente, reintentos automáticos o tabla de "correos enviados"/outbox en v1. Un fallo se
  loguea y ese correo se pierde (la notificación in-app sigue existiendo). Si se pierden correos en la
  práctica, un spec posterior puede agregar outbox + job con `@nestjs/schedule` (ya instalado).
- Reply-to / buzón de respuestas: el pie dice "No respondas a este correo".
- Asignar emails a los usuarios demo del seed: se quedan sin email y no reciben correos (para probar,
  editar el email en Perfil o usar `EMAIL_REDIRIGIR_A`).
- Correo por cada mensaje del chat (`nuevo_mensaje`) y cualquier agrupación/"digest" (resumen diario).
- SMS, WhatsApp, push — la capa es solo de correo; no se intenta construir aquí la abstracción
  multi-canal genérica que prometía el spec de 2026-09.
- Deep links a una solicitud/oferta concreta: hoy el frontend no tiene URLs por solicitud (los
  diálogos se abren desde `NotificacionesMenu`, no desde la URL), así que el link del correo lleva a
  `/dashboard` (o `/login` si no hay sesión, vía `ProtectedRoute`). Deep linking es otro spec.
- Preferencias por tipo de notificación (elegir qué correos sí y cuáles no) — solo el on/off global.
- El `Switch` "Push" de `Perfil.tsx` (sigue siendo visual) y el badge "Teléfono — Pendiente".
- Webhooks de Resend (rebotes, quejas de spam) y desactivación automática de direcciones que rebotan.
- Unicidad de `User.email`.
- El canal WebSocket — lo cubre `specs/2026-12-30-websocket-notificaciones-eventos.md` (en
  redacción); ver nota de coordinación en Proposed Approach.

## Proposed Approach

**1. Capa de proveedor (`server/src/email/`, módulo nuevo `EmailModule`).** Mismo patrón que pagos:

- `email-provider.interface.ts`: `EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER')` y una interfaz mínima,
  agnóstica del proveedor, del estilo
  `enviar({ para, asunto, html, texto }): Promise<{ id: string }>`. Nada de tipos de Resend en la
  firma.
- `resend-email.provider.ts`: `ResendEmailProvider implements EmailProvider`. Lee `RESEND_API_KEY` y
  `EMAIL_REMITENTE` con `ConfigService` al momento de enviar; lanza si falta la key (el que llama lo
  atrapa). Puede usar el SDK oficial `resend` o un `fetch` directo a la API REST — decisión de Plan
  Mode; en cualquier caso queda encapsulado en esta clase.
- `email.module.ts` enlaza `{ provide: EMAIL_PROVIDER, useClass: ResendEmailProvider }` y exporta lo
  necesario. Cambiar de proveedor toca solo esta línea + la clase nueva.

**2. Templates (`server/src/email/templates/`), sin dependencia de Resend.** Decisión:
**funciones TypeScript puras con template strings**, no React Email:

- Un `layoutBase({ titulo, cuerpo, ctaTexto, ctaUrl })` → `{ html, texto }`: HTML de tabla simple con
  estilos inline (compatibilidad con clientes de correo), nombre "ObraRed" como cabecera de texto
  (sin imágenes en v1 — no hay dominio estable donde alojar un logo), botón "Ver en ObraRed", pie
  con "Recibes este correo porque tienes una cuenta en ObraRed", "No respondas a este correo" y cómo
  desactivar los correos (Perfil → Ajustes → Notificaciones).
- Un mapa `tipo → { asunto, ctaTexto? }` (p. ej. `nueva_oferta` → "Recibiste una nueva oferta en tu
  solicitud"); el cuerpo reutiliza el `mensaje` ya redactado de la notificación (que ya está en
  español y ya incluye motivos, etc.), escapado. Así no se duplica la redacción de cada mensaje y los
  templates no requieren que cada caller pase datos extra.
- Helper de escape HTML compartido; el texto plano se genera del mismo contenido.
- Por qué no React Email: el backend no compila JSX (`server/tsconfig.json` sin `jsx`, `module:
  nodenext`), habría que sumar `react`, `react-dom` y `@react-email/components` como dependencias de
  runtime del servidor Nest y configurar JSX solo para ~10 correos casi idénticos (layout + un
  párrafo + un botón). El costo no se justifica en un MVP; si más adelante se necesitan correos ricos,
  se puede migrar el renderizado sin tocar la interfaz `EmailProvider`.

**3. Punto de integración: `NotificacionesService`, una sola vez.** Después de que `crear` persiste
la notificación (y por lo tanto también en cada admin de `notificarAdmins`), si el `tipo` está en la
lista blanca de tipos con correo, se dispara el envío **sin bloquear** (fire-and-forget con su propio
try/catch + `logger.error`): busca al `User` por `userUsername` (el `usersRepo` ya está inyectado),
y no envía si `EMAIL_ACTIVO !== 'true'`, si no tiene email, si el email no tiene formato válido o si
desactivó los correos. Ningún caller (`OfertasService`, `PagosService`, `SolicitudesService`,
`MensajesService`) cambia. Como todos los callers ya notifican *después* de que su operación (o
transacción, en `aceptar`) se confirmó, no se envían correos de operaciones que hicieron rollback.

*Nota de coordinación con `specs/2026-12-30-websocket-notificaciones-eventos.md` (en redacción):*
ese spec agrega WebSocket como tercer canal (in-app persistido → correo → WebSocket), despachado
**desde este mismo punto** de `NotificacionesService` tras `crear`. Ambos specs deben compartir ese
único punto de despacho (no dos hooks separados ni cambios en los callers), y cada canal debe ser
independiente y resiliente: un fallo de correo no afecta el push por WebSocket ni viceversa, y
ninguno afecta la fila persistida. Las preferencias de este spec (`notificacionesEmail`, lista blanca
de tipos con correo) aplican solo al canal de correo. El que se implemente segundo adapta el punto de
despacho del primero en lugar de duplicarlo.

**4. Config (todas leídas en tiempo de llamada con `ConfigService`):**

| Variable | Tipo | Default | Uso |
|---|---|---|---|
| `EMAIL_ACTIVO` | var | apagado | Solo `"true"` enciende el envío |
| `RESEND_API_KEY` | secret | — | Key de Resend; si falta y el flag está encendido → error logueado, no crash |
| `EMAIL_REMITENTE` | var | `ObraRed <onboarding@resend.dev>` | `From:` del correo |
| `APP_URL` | var | `http://localhost:8080` en dev | Base de los links; en prod `https://136.119.162.65` hasta que haya dominio |
| `EMAIL_REDIRIGIR_A` | var | vacío | Si tiene valor, todos los correos van a esta dirección (modo prueba sin dominio) |

Los secretos van en GitHub Secrets y las no-secretas en GitHub Vars, sincronizadas a
`server/.env.production` con el mismo bloque `if [ -n "$NEW_X" ]` que hoy usan
`BOLD_BOTON_SECRET_KEY` / `MONITOREO_PAGOS_ACTIVO`; se documentan en
`server/.env.production.example`.

**5. Funcionamiento mientras no haya dominio:**

- Por defecto `EMAIL_ACTIVO=false` en producción → nada cambia.
- Para probar: `EMAIL_ACTIVO=true` + `EMAIL_REDIRIGIR_A=<correo de la cuenta Resend>` + remitente
  `onboarding@resend.dev` → todos los correos llegan solo al dueño de la cuenta, con el destinatario
  original indicado. Útil para validar templates y flujo real.
- Encender para usuarios reales **requiere** dominio verificado en Resend (SPF/DKIM, DMARC
  recomendado), cambiar `EMAIL_REMITENTE` a `ObraRed <notificaciones@<dominio>>`, vaciar
  `EMAIL_REDIRIGIR_A` y, idealmente, mover `APP_URL` al dominio (con certificado válido).

**6. Email del usuario y preferencia (contrato frontend/backend):**

- Backend valida formato con `@IsOptional() @IsEmail()` en `RegisterDto` y `UpdateProfileDto` (sigue
  opcional; el frontend ya lo exige en el registro). Usuarios sin email (seed, legado) simplemente no
  reciben correos.
- Nuevo campo `User.notificacionesEmail: boolean` (default `true`, también para usuarios existentes
  vía la migración), expuesto en la respuesta de sesión/perfil y editable vía `PATCH /users/me`
  `{ notificacionesEmail?: boolean }`. Aplica a todos los roles, admins incluidos.
- `Perfil.tsx`: el `Switch` "Correo electrónico" deja de ser `useState` local y refleja/guarda
  `notificacionesEmail` vía `authStore`. Se ajusta la descripción ("Resumen y nuevas
  oportunidades.") a lo que realmente hace (avisos importantes de tus solicitudes y pagos).
- `Perfil.tsx`, tarjeta "Verificación": el badge "Correo electrónico — Verificado" hardcodeado pasa a
  "Registrado" cuando `user.email` existe (o "Sin registrar" si no), sin afirmar verificación.

## Backend Impact

- **Nuevo** `server/src/email/`: `email-provider.interface.ts` (`EMAIL_PROVIDER`, `EmailProvider`),
  `resend-email.provider.ts` (`ResendEmailProvider`), `email.module.ts`, `templates/` (layout base,
  mapa por tipo, escape HTML) con tests unitarios de templates (escape, HTML + texto, link con
  `APP_URL`) y del provider (falta de key, error de la API).
- `server/src/notificaciones/notificaciones.service.ts` / `notificaciones.module.ts`: importa
  `EmailModule`, inyecta `EMAIL_PROVIDER` + `ConfigService`; lista blanca de tipos con correo;
  disparo no bloqueante y resiliente tras `crear`. `notificaciones.service.spec.ts` cubre: flag
  apagado no envía, tipo fuera de la lista no envía, usuario sin email/opt-out no envía, error del
  provider no rompe `crear` ni `notificarAdmins`, redirección de `EMAIL_REDIRIGIR_A`.
- `server/src/users/user.entity.ts`: columna `notificacionesEmail` (boolean, default `true`) +
  migración en `server/src/database/migrations/`.
- `server/src/auth/dto/register.dto.ts`, `server/src/users/dto/update-profile.dto.ts`: `@IsEmail()`
  en `email`; `notificacionesEmail` opcional en `UpdateProfileDto`. `UsersService.updateProfile` y la
  serialización de sesión (`auth.service.ts` / `/auth/me`) incluyen el campo.
- `server/package.json`: dependencia `resend` (si Plan Mode elige el SDK en vez de `fetch`).
- `.github/workflows/deploy.yml` + `server/.env.production.example`: las 5 variables de la tabla.
- `server/src/database/seed.ts`: sin cambios (usuarios demo sin email).

## Frontend Impact

- `src/store/authStore.ts`: `notificacionesEmail` en `SessionUser` / mapeo del usuario y en
  `ProfileUpdate`.
- `src/pages/Perfil.tsx`: el `Switch` "Correo electrónico" de la tarjeta "Notificaciones" se conecta
  a `notificacionesEmail` (lee del usuario, guarda con la acción de perfil existente, toast de
  error si falla). El `Switch` "Push" queda como está (fuera de alcance).
- `src/pages/Perfil.tsx`, tarjeta "Verificación": badge de correo "Registrado" / "Sin registrar"
  según `user.email`, en lugar del "Verificado" hardcodeado.
- Sin cambios en `Register.tsx` ni `EditarPerfilDialog.tsx` (ya validan email).

## Open Questions

Ninguna. Decisiones tomadas por el usuario (2026-12-30), ya reflejadas arriba: subconjunto de tipos
con correo (Goals); interruptor global `notificacionesEmail` respetado también por admins;
remitente `ObraRed <notificaciones@<dominio>>` sin reply-to (`onboarding@resend.dev` mientras no
haya dominio); sin dominio aún → desplegar con `EMAIL_ACTIVO=false` y probar con
`EMAIL_REDIRIGIR_A`, dominio + DNS como requisito pendiente para encenderlo; email opcional con
`@IsEmail()`, verificación en otro spec, badge "Verificado" → "Registrado"; sin cola ni reintentos
en v1; usuarios del seed sin email.

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
