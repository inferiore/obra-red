import { create } from "zustand";
import { io, type Socket } from "socket.io-client";
import { BASE_URL } from "@/lib/apiClient";
import { useAuthStore } from "@/store/authStore";
import { useNotificacionesStore, type Notificacion } from "@/store/notificacionesStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import type { PagoEstado } from "@/store/pagosStore";

export interface EventosRealtime {
  "notificacion:nueva": Notificacion;
  "pago:estado": { pagoId: string; solicitudId: string; estado: PagoEstado };
  "mensaje:nuevo": { solicitudId: string; mensajeId: string };
  "solicitud:actualizada": { solicitudId: string; estado: string };
  // Evento interno: se emite en cada connect (inicial y reconexión).
  connect: undefined;
}
export type NombreEvento = keyof EventosRealtime;

const EVENTOS_SERVIDOR: Exclude<NombreEvento, "connect">[] = [
  "notificacion:nueva",
  "pago:estado",
  "mensaje:nuevo",
  "solicitud:actualizada",
];

// Prod: VITE_API_URL relativo ("/api") -> origen actual + "/api/socket.io"
// (nginx quita "/api"). Dev: absoluto ("http://localhost:3001") -> esa URL +
// "/socket.io".
export const resolverConexionSocket = (
  baseUrl: string = BASE_URL,
  origenActual: string = window.location.origin,
): { url: string; path: string } => {
  const u = new URL(baseUrl, origenActual);
  return { url: u.origin, path: `${u.pathname.replace(/\/+$/, "")}/socket.io` };
};

// Bus interno: los componentes se suscriben sin tocar el socket.
type Handler = (payload: never) => void;
const handlers = new Map<NombreEvento, Set<Handler>>();

export const suscribirRealtime = <E extends NombreEvento>(
  evento: E,
  handler: (payload: EventosRealtime[E]) => void,
): (() => void) => {
  const set = handlers.get(evento) ?? new Set<Handler>();
  set.add(handler as Handler);
  handlers.set(evento, set);
  return () => {
    set.delete(handler as Handler);
  };
};

const emitirLocal = <E extends NombreEvento>(evento: E, payload?: EventosRealtime[E]) => {
  handlers.get(evento)?.forEach((h) => {
    try {
      (h as (p: unknown) => void)(payload);
    } catch {
      // un suscriptor roto no debe afectar a los demás
    }
  });
};

const REINTENTOS = 5;
const COALESCER_MS = 300;

let socket: Socket | null = null;
let tokenActual: string | null = null;
let timerSolicitudes: ReturnType<typeof setTimeout> | null = null;

// Varias señales seguidas -> una sola relectura silenciosa de la lista
// (GET /solicitudes ya trae las ofertas embebidas; nunca un fetch por item).
const refrescarSolicitudesCoalescido = () => {
  if (timerSolicitudes) return;
  timerSolicitudes = setTimeout(() => {
    timerSolicitudes = null;
    useSolicitudesStore.getState().refrescarEnSilencio();
  }, COALESCER_MS);
};

interface RealtimeState {
  conectado: boolean;
  // Se agotaron los reintentos (o el servidor cerró la conexión).
  sinConexion: boolean;
  conectar: (token: string) => void;
  desconectar: () => void;
  reintentar: () => void;
}

export const useRealtimeStore = create<RealtimeState>()((set) => ({
  conectado: false,
  sinConexion: false,

  conectar: (token) => {
    if (socket && tokenActual === token) return; // un solo socket por pestaña
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    const { url, path } = resolverConexionSocket();
    const s = io(url, {
      path,
      auth: { token },
      reconnection: true,
      reconnectionAttempts: REINTENTOS,
    });
    socket = s;
    tokenActual = token;
    set({ conectado: false, sinConexion: false });

    s.on("connect", () => {
      set({ conectado: true, sinConexion: false });
      useNotificacionesStore.getState().fetchAll().catch(() => {});
      emitirLocal("connect");
    });
    s.on("disconnect", (reason: string) => {
      set({ conectado: false });
      // El servidor cierra (token inválido/expirado): socket.io no reintenta.
      if (reason === "io server disconnect") set({ sinConexion: true });
    });
    s.on("connect_error", () => {
      set({ conectado: false });
      if (!s.active) set({ sinConexion: true });
    });
    s.io.on("reconnect_failed", () => set({ sinConexion: true }));

    s.on("notificacion:nueva", (n: Notificacion) => {
      useNotificacionesStore.getState().agregarEntrante(n);
      emitirLocal("notificacion:nueva", n);
    });
    s.on("solicitud:actualizada", (p: EventosRealtime["solicitud:actualizada"]) => {
      refrescarSolicitudesCoalescido();
      emitirLocal("solicitud:actualizada", p);
    });
    for (const evento of EVENTOS_SERVIDOR) {
      if (evento === "notificacion:nueva" || evento === "solicitud:actualizada") continue;
      s.on(evento, (p: never) => emitirLocal(evento, p));
    }
  },

  desconectar: () => {
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    socket = null;
    tokenActual = null;
    if (timerSolicitudes) clearTimeout(timerSolicitudes);
    timerSolicitudes = null;
    set({ conectado: false, sinConexion: false });
  },

  reintentar: () => {
    set({ sinConexion: false });
    if (socket) {
      socket.connect();
      return;
    }
    const token = useAuthStore.getState().token;
    if (token) useRealtimeStore.getState().conectar(token);
  },
}));

// Liga el socket a la sesión: conecta con token, desconecta en logout y
// reconecta si el token cambia. Se llama una vez desde main.tsx.
export const iniciarRealtime = (): (() => void) => {
  const aplicar = (token: string | null) => {
    const { conectar, desconectar } = useRealtimeStore.getState();
    if (token) conectar(token);
    else desconectar();
  };
  aplicar(useAuthStore.getState().token);
  const unsub = useAuthStore.subscribe((state, prev) => {
    if (state.token !== prev.token) aplicar(state.token);
  });
  return () => {
    unsub();
    useRealtimeStore.getState().desconectar();
  };
};
