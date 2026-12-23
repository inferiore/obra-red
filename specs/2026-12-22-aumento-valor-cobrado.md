# Spec: Tarifa de servicio ObraRed cobrada al cliente (recargo sobre el precio de la oferta)

**Status:** implemented
**Date:** 2026-12-22
**Area:** both

## Problem / Context

Today ObraRed charges the cliente exactly `oferta.precio` when paying an oferta and keeps nothing
for the platform. That was a deliberate earlier decision: a 5% platform commission was discussed
and then removed entirely. The code says so in `src/components/PagoFlowDialog.tsx` ("Sin comisión
de plataforma en este flujo por ahora (decisión del negocio, pendiente de resolver en otro
momento…)").

**This spec replaces that decision.** The new model is not the old 5% and not a deduction from the
trabajador. It is a **"Tarifa de servicio" of 1% charged to the cliente on top of the oferta
price**. The trabajador keeps receiving their full `precio`.

How payment amounts work today:

- **Backend.** `server/src/pagos/pagos.service.ts` uses `oferta.precio` as the amount in both
  payment paths:
  - `crearIntento`: "API Pagos en Línea", via `bold-payment.provider.ts`.
  - `crearPagoBoton`: "Botón de pagos", via `boton-pago.adapter.ts`, behind
    `FEATURE_BOTON_PAGOS`. The amount is both sent as `amount` and included in
    `integritySignature = SHA256(ordenId + monto + 'COP' + secretKey)`.
- **Persistence.** `Pago.monto` (`server/src/pagos/pago.entity.ts`, `int`) holds a single total
  with no breakdown.
- **Frontend.**
  - `PagoFlowDialog.tsx` and `BotonPagoBoldDialog.tsx` both compute `const total = oferta.precio`.
  - `PagoFlowDialog` shows that total on its form step *before* any `Pago` exists. The `Pago` is
    only created when the cliente clicks pay.
  - `OfertasDialog.tsx` shows `oferta.precio` on each card.
- **Disputes.** Resolutions `cliente` and `mitad` already end up as manual reconciliation in
  practice (`resolverPagoDeDisputa` in `solicitudes.service.ts`; the Botón de pagos has no refund
  API, and Bold has no partial refunds). `AdminSolicitudDetail.tsx` does not show any `Pago` data
  today.

Related specs, unchanged by this one:
- `2026-12-22-monitoreo-pagos-sin-confirmar.md` (approved): `sin_confirmar`, `/admin/pagos`, shared
  webhook/manual resolution.
- `2026-12-22-eliminar-tomar-trabajo.md` (approved).
- `2026-12-22-cancelacion-solicitud.md` (draft; every refund is manual).

## Decisions

| # | Decision |
|---|----------|
| 1 | **Who pays:** a surcharge to the cliente. Total = `precio + tarifa`. The trabajador still gets `precio` in full, and `oferta.precio` keeps its current meaning. |
| 2 | **Amount:** a percentage of `oferta.precio`, **1%** at launch, with no minimum or maximum. |
| 3 | **Rounding:** `tarifa = ceil(precio × porcentaje / 100)`, **rounded up** to whole COP pesos. |
| 4 | **Customer-facing name:** "Tarifa de servicio", e.g. "Tarifa de servicio ObraRed (1%)". Not "comisión". |
| 5 | **Breakdown visibility:** shown **only on the payment screen** (`PagoFlowDialog`, `BotonPagoBoldDialog`) as Precio + Tarifa de servicio = Total. `OfertasDialog` keeps showing the trabajador's price. |
| 6 | **Payment methods:** both, through one shared backend calculation. The Botón de pagos `integritySignature` signs the **total**. |
| 7 | **Configuration:** env var `TARIFA_SERVICIO_PORCENTAJE`, read via `ConfigService` at call time (default and validation below). Added to `server/.env.production.example` and `deploy.yml` as a GitHub Variable, following the `FEATURE_BOTON_PAGOS` pattern. |
| 8 | **Disputes:** in a `cliente` or `mitad` resolution, **the admin decides case by case** whether the tarifa is refunded, as part of manual reconciliation. There is no automatic formula. The system only has to show the admin the `Pago` breakdown. |
| 9 | **Existing ofertas:** ofertas created **before** the release carry **no tarifa**, including any still `pendiente` at launch. Only ofertas created after the release carry it. Mechanism: a per-oferta snapshot (below). |
| 10 | **Términos y condiciones / IVA:** not touched in this spec (see Non-Goals). |
| 11 | **Ranking** (`src/lib/ofertas.ts`): uses the trabajador's base `precio`. The tarifa is a flat proportion, so it never changes the order, and "dentro del presupuesto" keeps referring to the trabajador's price. |

## Goals

These are the acceptance criteria.

1. **Charge and storage.** Paying an oferta with a stored snapshot of `p%` charges the cliente
   exactly `precio + ceil(precio × p / 100)` COP through Bold. This holds identically for API Pagos
   en Línea and Botón de pagos. At 1%:
   - `precio = 150000` gives tarifa `1500` and total `151500`.
   - `precio = 150050` gives tarifa `1501` and total `151551`.

   The resulting `Pago` stores `monto` = total, plus the base price and the tarifa as separate
   values.
2. **Signature.** For Botón de pagos, the `amount` sent to Bold and the amount inside the
   `integritySignature` are the total.
3. **Single source of truth.**
   - Only the backend computes the tarifa, in one shared helper used by both payment paths.
   - The frontend never recomputes the percentage or rounding. It displays values the backend
     returns.
   - The breakdown the cliente sees before paying equals what Bold charges.
4. **Snapshot at oferta creation.** Every oferta created after the release stores the tarifa
   percentage in effect at creation (from `TARIFA_SERVICIO_PORCENTAJE`). All ofertas existing at
   migration time store `0`. Payment uses the oferta's stored percentage, never the current env
   value, so changing the env later does not affect ofertas that already exist.
5. **Pre-release ofertas.** An oferta created before the release, including one still `pendiente`,
   is charged exactly `precio`, with tarifa `0`.
6. **Payment-screen breakdown.** `PagoFlowDialog` and `BotonPagoBoldDialog` show "Precio del
   trabajador", "Tarifa de servicio ObraRed (X%)" and "Total". When the oferta's tarifa is `0`
   (for example a pre-release oferta), both dialogs show **only the total, with no breakdown**.
7. **No changes elsewhere.** `OfertasDialog` cards, the "Aceptaste a X por $…" toast, the
   trabajador's views, and the ranking keep showing or using `oferta.precio`.
8. **Admin sees the breakdown.** An admin can see the base price, the tarifa and the total of the
   `Pago` in two places: when resolving a disputa in `AdminSolicitudDetail`, and in the `/admin/pagos`
   listing from the monitoring spec.
9. **Configuration handling.**
   - If `TARIFA_SERVICIO_PORCENTAJE` is missing, the backend uses **1** (the business decision) and
     logs a warning.
   - If it is invalid (not numeric, or negative), the backend also uses **1**, logs a warning, and
     does not crash at startup.
   - Decimal values such as `1.5` are accepted.
   - `0` is valid and means "no tarifa" for newly created ofertas.
10. **Comment cleanup.** The stale "Sin comisión de plataforma…" comment in `PagoFlowDialog.tsx` is
    removed or replaced.

## Non-Goals / Out of Scope

- **Términos y condiciones and IVA.** `src/lib/legal.ts` §9 is not changed now, and IVA on the
  tarifa or electronic invoicing is out of scope.
  - **Legal risk / follow-up:** today §9 only mentions charges that apply to the *trabajador*, so
    charging the *cliente* a fee the T&C don't mention could create a consumer-protection or
    disclosure exposure. Showing the breakdown before payment mitigates this but does not replace
    updating the T&C. This should be tracked as a follow-up, before or soon after launch.
- An automatic split or refund formula for disputes. Refunding the tarifa or not stays a manual
  admin decision (Decision 8). `resolverPagoDeDisputa`'s logic is not changed.
- Payouts to trabajadores. There is no automated payout flow today, and this spec does not add one.
- Per-category, per-trabajador, promo or minimum/maximum variations of the tarifa.
- An admin UI to edit the percentage at runtime. It is changed only through the env var or GitHub
  Variable.
- Showing the tarifa on `OfertasDialog` cards or to the trabajador.
- Redesigning the specs listed under "Related specs" above. This spec only adds breakdown fields to
  what they already expose.

## Proposed Approach

**Snapshot on `Oferta`.**
- New column `tarifaServicioPorcentaje` (numeric, not null, default `0`).
- The migration sets `0` for every existing row.
- `OfertasService.crear` fills it from `TARIFA_SERVICIO_PORCENTAJE`, read through `ConfigService`
  at call time, with the default and validation from Goal 9.
- This is the only mechanism that separates pre-release from post-release ofertas. No cutoff date
  and no feature flag are needed, and it also protects existing ofertas from future changes to the
  percentage.

**Shared calculation.**
- A pure helper in the backend `pagos/` module, e.g.
  `calcularTarifaServicio(precio, porcentaje) → { montoBase, tarifaServicio, total }`.
- It uses `ceil`, and its arithmetic avoids floating-point off-by-one results. For example
  `precio × porcentaje / 100` must not ceil up a value like `1000.0000001`. Plan Mode chooses the
  technique; tests must cover it.
- `crearIntento` and `crearPagoBoton` use the oferta's snapshot percentage and charge `total`.
  `crearPagoBoton` passes `total` into `prepararDatosBoton` and returns it as `amount`.

**Breakdown on `Pago`.**
- `monto` keeps meaning "total charged to the cliente", which is what Bold sees.
- New columns `montoBase` and `tarifaServicio` (int).
- Existing rows are backfilled with `montoBase = monto` and `tarifaServicio = 0`.

**Frontend/backend contract.**
- **Oferta responses.** `OfertaEnriquecida`, returned by the existing ofertas endpoints and embedded
  in `GET /solicitudes`, gains three backend-computed read-only fields:
  - `tarifaServicioPorcentaje: number`
  - `tarifaServicio: number`
  - `totalCliente: number`

  The payment dialogs read these to show the breakdown before a `Pago` exists. `PagoFlowDialog`
  needs this because it shows the total on its form step, before `crearIntento`. `precio` is
  unchanged.
- **Botón de pagos response.** `POST /pagos/boton` returns `amount` = total, as it does today, and
  `BotonPagoBoldDialog` must display a total that matches it.
- **Admin views.** The admin listing `GET /pagos/admin/por-resolver` from the monitoring spec gains
  `montoBase` and `tarifaServicio` next to `monto`. This is an additive change.
- **Admin dispute view.** `AdminSolicitudDetail` gets the `Pago` breakdown for its solicitud. Today
  it shows no `Pago` data, so Plan Mode decides how: a new admin read endpoint, or embedding it in
  an existing admin response.

## Backend Impact

- `server/src/ofertas/oferta.entity.ts`: new column `tarifaServicioPorcentaje`.
- `server/src/ofertas/ofertas.service.ts`: `crear` stores the snapshot, and `enriquecer()` adds
  `tarifaServicioPorcentaje`, `tarifaServicio` and `totalCliente`, computed with the shared helper.
- `server/src/pagos/pago.entity.ts`: new columns `montoBase` and `tarifaServicio`.
- One migration in `server/src/database/migrations/` covering both tables and the backfills.
- `server/src/pagos/pagos.service.ts`: `crearIntento` and `crearPagoBoton` charge and store the
  total and the breakdown, and the admin listing includes the breakdown.
- `server/src/pagos/boton-pago.adapter.ts` and `bold-payment.provider.ts`: no logic change
  expected, because they charge or sign whatever amount they receive. To be confirmed in Plan Mode.
- Webhook handling: must keep working with `monto` being the total. If anything compares Bold's
  reported amount against `Pago.monto`, it continues to match.
- Admin access to the `Pago` breakdown for a solicitud, for `AdminSolicitudDetail`.
- Config:
  - `TARIFA_SERVICIO_PORCENTAJE` in `server/.env` (local), `server/.env.production.example`, and
    `.github/workflows/deploy.yml`.
  - In `deploy.yml` it is passed from `vars.TARIFA_SERVICIO_PORCENTAJE` and written into the
    server's env file, following the same pattern as `FEATURE_BOTON_PAGOS`.
- Tests: the helper (rounding cases, decimal percentages, `0`), both payment paths, the snapshot at
  creation, and a pre-release oferta charged at `precio`. Update the existing assertions of
  `monto: oferta.precio` in `pagos.service.spec.ts`, `test/pagos.e2e-spec.ts` and
  `test/boton-pago-flag-apagado.e2e-spec.ts` as needed.

## Frontend Impact

- `src/lib/ofertas.ts` (`Oferta` type): add the three read-only fields. The ranking logic is
  unchanged and keeps using `precio` (Decision 11).
- `src/components/PagoFlowDialog.tsx` and `src/components/BotonPagoBoldDialog.tsx`: show the
  breakdown and total from the backend fields, using the "Tarifa de servicio ObraRed (X%)" label.
  Remove the stale comment.
- `src/pages/AdminSolicitudDetail.tsx`: show the `Pago` breakdown (base price, tarifa, total) near
  the dispute-resolution actions.
- The `/admin/pagos` page (from the monitoring spec): show `montoBase` and `tarifaServicio` next to
  `monto`.
- `src/store/pagosStore.ts` and the related tests (`OfertasDialog.test.tsx`,
  `BotonPagoBoldDialog.test.tsx`, `PagoFlowDialog` tests): update for the new fields.
- `OfertasDialog.tsx`: no visible change.

## Open Questions

None. All questions are resolved, including the last two:
- When an oferta's tarifa is `0`, the payment screen shows only the total (Goal 6).
- When the env var is missing or invalid, the default is `1` and a warning is logged (Goal 9).

---
Once approved: set `Status: approved` above, then start a Claude Code session in Plan Mode
referencing this file to design the implementation. Delegate the actual implementation to
`senior-nest-developer` / `senior-react-developer` per `Area`.
