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
  | "pendiente_reconciliacion_manual";

export interface TarjetaDatos {
  numero: string;
  vencimiento: string;
  cvv: string;
  titular: string;
}

interface PagosState {
  crearIntento: (ofertaId: string, deviceFingerprint: DeviceFingerprint) => Promise<string>;
  ejecutar: (
    pagoId: string,
    tarjeta: TarjetaDatos,
    deviceFingerprint: DeviceFingerprint
  ) => Promise<void>;
  consultarEstado: (pagoId: string) => Promise<PagoEstado>;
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
}));
