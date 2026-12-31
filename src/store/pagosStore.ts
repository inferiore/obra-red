import { create } from "zustand";
import { apiFetch } from "@/lib/apiClient";
import { useAuthStore } from "@/store/authStore";
import type { DeviceFingerprint } from "@/lib/deviceFingerprint";

// Estados que puede reportar `GET /pagos/:id/estado`. El backend es la única
// fuente de verdad (lee de su propia BD, actualizada por el webhook de Bold) —
// el frontend nunca llama a Bold directamente.
export type PagoEstado =
  | "pendiente"
  | "aprobado"
  | "rechazado"
  | "retenido"
  | "liberado"
  | "reembolsado"
  | "pendiente_reconciliacion_manual"
  | "sin_confirmar"
  | "conciliado";

export type ResultadoManual = "aprobado" | "rechazado";

// Fila de GET /pagos/admin/por-resolver (solo admin).
export interface PagoPorResolver {
  id: string;
  metodo: "api_pagos_en_linea" | "boton";
  estado: PagoEstado;
  monto: number; // total cobrado (montoBase + tarifaServicio)
  montoBase: number;
  tarifaServicio: number;
  ordenId: string | null;
  boldReferenceId: string | null;
  ofertaId: string;
  solicitudId: string;
  clienteUsername: string;
  trabajadorUsername: string;
  createdAt: string;
}

export type OrigenConciliacion =
  | "disputa_mitad"
  | "disputa_cliente"
  | "cancelacion"
  | "abandono"
  | "webhook_tras_cancelacion"
  | "conflicto_webhook"
  | "fallo_aceptar";

export type ResultadoConciliacion =
  | "sin_cobro"
  | "reembolso_total"
  | "liberado_total"
  | "repartido";

export type CobroConfirmado = "si" | "no" | "desconocido";

export interface ContextoConciliacion {
  resolucionDisputa?: string;
  canceladaPor?: string;
  canceladaRol?: string;
  motivoCancelacion?: string;
  motivoCancelacionDetalle?: string;
  motivoAbandono?: string;
  motivoAbandonoDetalle?: string;
  eventoWebhookTrasCancelacion?: string;
  conflictoWebhook?: string;
  resolucionManual?: string;
  resueltoManualmentePor?: string;
}

// Fila de GET /pagos/admin/por-conciliar (solo admin).
export interface PagoPorConciliar {
  id: string;
  metodo: "api_pagos_en_linea" | "boton";
  estado: PagoEstado;
  monto: number;
  montoBase: number;
  tarifaServicio: number;
  ordenId: string | null;
  boldReferenceId: string | null;
  ofertaId: string;
  solicitudId: string;
  solicitudEliminada: boolean;
  clienteUsername: string;
  trabajadorUsername: string;
  createdAt: string;
  updatedAt: string;
  origenConciliacion: OrigenConciliacion | null;
  estadoAntesConciliacion: PagoEstado | null;
  cobroConfirmado: CobroConfirmado;
  contexto: ContextoConciliacion;
}

// Body de PATCH /pagos/:id/conciliar.
export interface ConciliarPagoInput {
  huboCobro: boolean;
  montoDevueltoCliente: number;
  montoPagadoTrabajador: number;
  montoRetenidoObraRed: number;
  referencia?: string;
  nota: string;
}

// Campos de conciliación que el backend agrega al Pago una vez conciliado.
export interface DatosConciliacion {
  resultadoConciliacion?: ResultadoConciliacion | null;
  conciliadoPor?: string | null;
  conciliadoEn?: string | null;
  montoDevueltoCliente?: number | null;
  montoPagadoTrabajador?: number | null;
  montoRetenidoObraRed?: number | null;
  referenciaConciliacion?: string | null;
  notaConciliacion?: string | null;
}

export interface PagoConciliado extends DatosConciliacion {
  id: string;
  estado: PagoEstado;
}

// Respuesta de GET /pagos/admin/por-solicitud/:solicitudId (solo admin).
export interface PagoDeSolicitudAdmin extends DatosConciliacion {
  id: string;
  estado: PagoEstado;
  metodo: "api_pagos_en_linea" | "boton";
  monto: number;
  montoBase: number;
  tarifaServicio: number;
}

export interface TarjetaDatos {
  numero: string;
  vencimiento: string;
  cvv: string;
  titular: string;
}

// Respuesta de POST /pagos/boton: datos para renderizar el botón embebido de
// Bold. `apiKey` e `integritySignature` son seguros de exponer al frontend
// (la llave secreta de Botón de pagos nunca sale del backend).
export interface DatosBotonPago {
  pagoId: string;
  apiKey: string;
  orderId: string;
  amount: number;
  currency: string;
  integritySignature: string;
  description: string;
}

// GET /pagos/:id/bold (admin, solo lectura): lo que Bold reporta del pago y
// qué resolución coincide. La sugerencia nunca se aplica sola.
export interface DatosBoldPago {
  pagoId: string;
  encontrado: boolean;
  referencia: string;
  estadoBold: string | null;
  sugerencia: ResultadoManual | null;
  montoEsperado: number;
  montoBold: number | null;
  montoCoincide: boolean | null;
  metodoPago: string | null;
  fecha: string | null;
  transaccionId: string | null;
}

interface PagosState {
  crearIntento: (ofertaId: string, deviceFingerprint: DeviceFingerprint) => Promise<string>;
  ejecutar: (
    pagoId: string,
    tarjeta: TarjetaDatos,
    deviceFingerprint: DeviceFingerprint
  ) => Promise<void>;
  consultarEstado: (pagoId: string) => Promise<PagoEstado>;
  crearPagoBoton: (ofertaId: string) => Promise<DatosBotonPago>;
  fetchPorResolver: () => Promise<PagoPorResolver[]>;
  fetchPorConciliar: () => Promise<PagoPorConciliar[]>;
  conciliar: (pagoId: string, datos: ConciliarPagoInput) => Promise<PagoConciliado>;
  fetchPagoDeSolicitudAdmin: (solicitudId: string) => Promise<PagoDeSolicitudAdmin | null>;
  resolverManual: (
    pagoId: string,
    resultado: ResultadoManual
  ) => Promise<{ id: string; estado: PagoEstado }>;
  obtenerDatosBold: (pagoId: string) => Promise<DatosBoldPago>;
}

const authToken = () => useAuthStore.getState().token;

// Store sin estado compartido: a diferencia de `ofertasStore`/`mensajesStore`,
// nada aquí necesita vivir en un `Record` consultado por varios componentes
// — cada `PagoFlowDialog` guarda su propio `pagoId` localmente mientras dura
// el flujo. Se mantiene como store (en vez de funciones sueltas) solo para
// seguir la misma convención de acceso a `apiFetch`/token que el resto del
// proyecto.
export const usePagosStore = create<PagosState>()(() => ({
  crearIntento: async (ofertaId, deviceFingerprint) => {
    const { pagoId } = await apiFetch<{ pagoId: string }>("/pagos/intentos", {
      method: "POST",
      body: { ofertaId, deviceFingerprint },
      token: authToken(),
    });
    return pagoId;
  },

  ejecutar: async (pagoId, tarjeta, deviceFingerprint) => {
    await apiFetch<{ ok: true }>(`/pagos/${pagoId}/ejecutar`, {
      method: "POST",
      body: { tarjeta, deviceFingerprint },
      token: authToken(),
    });
  },

  consultarEstado: async (pagoId) => {
    const { estado } = await apiFetch<{ estado: PagoEstado }>(`/pagos/${pagoId}/estado`, {
      token: authToken(),
    });
    return estado;
  },

  crearPagoBoton: (ofertaId) =>
    apiFetch<DatosBotonPago>("/pagos/boton", {
      method: "POST",
      body: { ofertaId },
      token: authToken(),
    }),

  fetchPorResolver: () =>
    apiFetch<PagoPorResolver[]>("/pagos/admin/por-resolver", { token: authToken() }),

  fetchPorConciliar: () =>
    apiFetch<PagoPorConciliar[]>("/pagos/admin/por-conciliar", { token: authToken() }),

  conciliar: (pagoId, datos) =>
    apiFetch<PagoConciliado>(`/pagos/${pagoId}/conciliar`, {
      method: "PATCH",
      body: datos,
      token: authToken(),
    }),

  fetchPagoDeSolicitudAdmin: (solicitudId) =>
    apiFetch<PagoDeSolicitudAdmin | null>(`/pagos/admin/por-solicitud/${solicitudId}`, {
      token: authToken(),
    }),

  resolverManual: (pagoId, resultado) =>
    apiFetch<{ id: string; estado: PagoEstado }>(`/pagos/${pagoId}/resolver-manual`, {
      method: "PATCH",
      body: { resultado },
      token: authToken(),
    }),

  obtenerDatosBold: (pagoId) =>
    apiFetch<DatosBoldPago>(`/pagos/${pagoId}/bold`, { token: authToken() }),
}));
