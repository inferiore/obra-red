import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("socket.io-client", async () => ({
  io: (await import("@/test/socketMock")).ioMock,
}));

vi.mock("@/lib/apiClient", () => ({
  BASE_URL: "http://localhost:3001",
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

import { apiFetch } from "@/lib/apiClient";
import { useAuthStore } from "@/store/authStore";
import { useNotificacionesStore, type Notificacion } from "@/store/notificacionesStore";
import {
  iniciarRealtime,
  resolverConexionSocket,
  suscribirRealtime,
  useRealtimeStore,
} from "@/store/realtimeStore";
import { ioMock, resetSockets, sockets, ultimoSocket } from "@/test/socketMock";

const mockedApiFetch = vi.mocked(apiFetch);

const notif = (id: string, leido = false): Notificacion => ({
  id,
  tipo: "nueva_oferta",
  mensaje: "m",
  solicitudId: "sol-1",
  object: "oferta",
  objectId: "o-1",
  leido,
  createdAt: "2026-12-30T00:00:00.000Z",
});

describe("resolverConexionSocket", () => {
  it("URL relativa (prod): origen actual + /api/socket.io", () => {
    expect(resolverConexionSocket("/api", "https://136.119.162.65")).toEqual({
      url: "https://136.119.162.65",
      path: "/api/socket.io",
    });
  });
  it("URL absoluta (dev): esa URL + /socket.io", () => {
    expect(resolverConexionSocket("http://localhost:3001", "http://localhost:8080")).toEqual({
      url: "http://localhost:3001",
      path: "/socket.io",
    });
  });
  it("tolera barra final", () => {
    expect(resolverConexionSocket("/api/", "https://x.co").path).toBe("/api/socket.io");
  });
});

describe("realtimeStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSockets();
    mockedApiFetch.mockReset();
    mockedApiFetch.mockResolvedValue([]);
    useAuthStore.setState({ user: null, token: null });
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
  });

  afterEach(() => {
    useRealtimeStore.getState().desconectar();
    vi.useRealTimers();
  });

  it("no conecta sin token y conecta con auth.token (no en la query) cuando hay token", () => {
    const detener = iniciarRealtime();
    expect(ioMock).not.toHaveBeenCalled();

    useAuthStore.setState({ token: "jwt-1" });
    expect(ioMock).toHaveBeenCalledTimes(1);
    expect(ioMock).toHaveBeenCalledWith(
      "http://localhost:3001",
      expect.objectContaining({ path: "/socket.io", auth: { token: "jwt-1" } }),
    );
    expect(ultimoSocket().url).not.toContain("jwt-1");
    detener();
  });

  it("conecta al iniciar si ya hay sesión, y mantiene un solo socket con el mismo token", () => {
    useAuthStore.setState({ token: "jwt-1" });
    const detener = iniciarRealtime();
    useRealtimeStore.getState().conectar("jwt-1");
    expect(sockets).toHaveLength(1);
    detener();
  });

  it("desconecta en logout y reconecta con el nuevo token si cambia", () => {
    const detener = iniciarRealtime();
    useAuthStore.setState({ token: "jwt-1" });
    const primero = ultimoSocket();
    primero.simularConnect();
    expect(useRealtimeStore.getState().conectado).toBe(true);

    useAuthStore.setState({ token: "jwt-2" });
    expect(primero.disconnect).toHaveBeenCalled();
    expect(sockets).toHaveLength(2);
    expect(ultimoSocket().opts.auth).toEqual({ token: "jwt-2" });

    useAuthStore.getState().logout();
    expect(ultimoSocket().disconnect).toHaveBeenCalled();
    expect(useRealtimeStore.getState().conectado).toBe(false);
    detener();
  });

  it("en cada (re)conexión refetch de notificaciones y emite 'connect'", async () => {
    useRealtimeStore.getState().conectar("jwt-1");
    const alConectar = vi.fn();
    const unsub = suscribirRealtime("connect", alConectar);

    ultimoSocket().simularConnect();
    expect(mockedApiFetch).toHaveBeenCalledWith("/notificaciones", expect.anything());
    expect(alConectar).toHaveBeenCalledTimes(1);

    ultimoSocket().simularDisconnect();
    expect(useRealtimeStore.getState().conectado).toBe(false);
    ultimoSocket().simularConnect();
    expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    expect(alConectar).toHaveBeenCalledTimes(2);
    unsub();
  });

  it("notificacion:nueva se inserta al inicio sin duplicar por id", () => {
    useRealtimeStore.getState().conectar("jwt-1");
    const s = ultimoSocket();
    s.recibir("notificacion:nueva", notif("n1"));
    s.recibir("notificacion:nueva", notif("n2"));
    s.recibir("notificacion:nueva", notif("n1"));
    const { items, noLeidas } = useNotificacionesStore.getState();
    expect(items.map((n) => n.id)).toEqual(["n2", "n1"]);
    expect(noLeidas).toBe(2);
  });

  it("despacha pago:estado y mensaje:nuevo a los suscriptores", () => {
    useRealtimeStore.getState().conectar("jwt-1");
    const onPago = vi.fn();
    const onMsg = vi.fn();
    const u1 = suscribirRealtime("pago:estado", onPago);
    const u2 = suscribirRealtime("mensaje:nuevo", onMsg);

    ultimoSocket().recibir("pago:estado", { pagoId: "p1", solicitudId: "s1", estado: "retenido" });
    ultimoSocket().recibir("mensaje:nuevo", { solicitudId: "s1", mensajeId: "m1" });
    expect(onPago).toHaveBeenCalledWith({ pagoId: "p1", solicitudId: "s1", estado: "retenido" });
    expect(onMsg).toHaveBeenCalledWith({ solicitudId: "s1", mensajeId: "m1" });

    u1();
    ultimoSocket().recibir("pago:estado", { pagoId: "p2", solicitudId: "s1", estado: "rechazado" });
    expect(onPago).toHaveBeenCalledTimes(1);
    u2();
  });

  it("solicitud:actualizada refresca la lista en silencio una sola vez aunque lleguen varias seguidas", async () => {
    useAuthStore.setState({ token: "jwt-1" });
    useRealtimeStore.getState().conectar("jwt-1");
    const onSol = vi.fn();
    const unsub = suscribirRealtime("solicitud:actualizada", onSol);

    ultimoSocket().recibir("solicitud:actualizada", { solicitudId: "s1", estado: "revision" });
    ultimoSocket().recibir("solicitud:actualizada", { solicitudId: "s2", estado: "revision" });
    ultimoSocket().recibir("solicitud:actualizada", { solicitudId: "s1", estado: "finalizado" });
    expect(onSol).toHaveBeenCalledTimes(3);
    expect(mockedApiFetch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(400);
    const llamadas = mockedApiFetch.mock.calls.filter(([path]) => path === "/solicitudes");
    expect(llamadas).toHaveLength(1);
    unsub();
  });

  it("sinConexion: se activa al agotar reintentos o al cerrar el servidor, y reintentar reconecta", () => {
    useAuthStore.setState({ token: "jwt-1" });
    useRealtimeStore.getState().conectar("jwt-1");
    const s = ultimoSocket();
    s.simularConnect();
    expect(useRealtimeStore.getState().sinConexion).toBe(false);

    s.simularReconnectFailed();
    expect(useRealtimeStore.getState().sinConexion).toBe(true);

    useRealtimeStore.getState().reintentar();
    expect(s.connect).toHaveBeenCalled();
    expect(useRealtimeStore.getState().sinConexion).toBe(false);

    s.simularDisconnect("io server disconnect");
    expect(useRealtimeStore.getState().sinConexion).toBe(true);
  });

  it("opciones: reintentos acotados", () => {
    useRealtimeStore.getState().conectar("jwt-1");
    expect(ultimoSocket().opts.reconnectionAttempts).toBeGreaterThan(0);
  });
});
