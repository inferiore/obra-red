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
  | "sin_confirmar";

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

// Respuesta de GET /pagos/admin/por-solicitud/:solicitudId (solo admin).
export interface PagoDeSolicitudAdmin {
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
  fetchPagoDeSolicitudAdmin: (solicitudId: string) => Promise<PagoDeSolicitudAdmin | null>;
  resolverManual: (
    pagoId: string,
    resultado: ResultadoManual
  ) => Promise<{ id: string; estado: PagoEstado }>;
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
}));
