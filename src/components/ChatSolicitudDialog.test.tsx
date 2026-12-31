import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const fetchBySolicitudMock = vi.fn();
const enviarMock = vi.fn();

// El componente solo usa `useMensajesStore` vía selectores — un store falso
// con la misma forma es suficiente y evita depender de `apiFetch` real.
let mensajesState: {
  bySolicitud: Record<string, unknown[]>;
  fetchBySolicitud: typeof fetchBySolicitudMock;
  enviar: typeof enviarMock;
};

vi.mock("@/store/mensajesStore", () => ({
  useMensajesStore: (selector: (state: typeof mensajesState) => unknown) =>
    selector(mensajesState),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("socket.io-client", async () => ({
  io: (await import("@/test/socketMock")).ioMock,
}));

import { useRealtimeStore } from "@/store/realtimeStore";
import { resetSockets, ultimoSocket } from "@/test/socketMock";
import { ChatSolicitudDialog } from "@/components/ChatSolicitudDialog";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";

const flushPromises = () => vi.advanceTimersByTimeAsync(0);

describe("ChatSolicitudDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchBySolicitudMock.mockReset();
    fetchBySolicitudMock.mockResolvedValue(undefined);
    enviarMock.mockReset();
    toastMock.mockReset();
    resetSockets();
    useRealtimeStore.getState().conectar("token-test");
    ultimoSocket().simularConnect();
    mensajesState = {
      bySolicitud: {},
      fetchBySolicitud: fetchBySolicitudMock,
      enviar: enviarMock,
    };
    useAuthStore.setState({
      user: { username: "cliente1", name: "Cliente Uno", role: "cliente" },
      token: "fake-token",
    });
    useSolicitudesStore.setState({ solicitudes: [], loading: false });
  });

  afterEach(() => {
    useRealtimeStore.getState().desconectar();
    vi.useRealTimers();
  });

  it("lee al abrir, refetch por mensaje:nuevo de su solicitud y no por el de otra", async () => {
    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(1);

    act(() => ultimoSocket().recibir("mensaje:nuevo", { solicitudId: "otra", mensajeId: "m0" }));
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(1);

    act(() => ultimoSocket().recibir("mensaje:nuevo", { solicitudId: "sol-1", mensajeId: "m1" }));
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(2);
    expect(fetchBySolicitudMock).toHaveBeenLastCalledWith("sol-1");
  });

  it("no hace polling: sin eventos no hay más lecturas ni setInterval", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    await vi.advanceTimersByTimeAsync(20000);
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });

  it("relee los mensajes en cada reconexión del socket", async () => {
    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    act(() => ultimoSocket().simularDisconnect());
    act(() => ultimoSocket().simularConnect());
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(2);
  });

  it("muestra el aviso 'Sin conexión en tiempo real' cuando se agotan los reintentos", async () => {
    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    expect(screen.queryByText("Sin conexión en tiempo real")).not.toBeInTheDocument();
    act(() => ultimoSocket().simularReconnectFailed());
    expect(screen.getByText("Sin conexión en tiempo real")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
  });

  it("deja de reaccionar a eventos cuando el diálogo se cierra", async () => {
    const { rerender } = render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(1);

    rerender(
      <ChatSolicitudDialog solicitudId="sol-1" open={false} onOpenChange={() => {}} />,
    );
    await flushPromises();

    const llamadasAlCerrar = fetchBySolicitudMock.mock.calls.length;

    act(() => ultimoSocket().recibir("mensaje:nuevo", { solicitudId: "sol-1", mensajeId: "m" }));
    await flushPromises();

    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(llamadasAlCerrar);
  });

  it("se desuscribe al desmontar el componente", async () => {
    const { unmount } = render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
    );
    await flushPromises();
    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(1);

    unmount();

    const llamadasAlDesmontar = fetchBySolicitudMock.mock.calls.length;
    act(() => ultimoSocket().recibir("mensaje:nuevo", { solicitudId: "sol-1", mensajeId: "m" }));
    await flushPromises();

    expect(fetchBySolicitudMock).toHaveBeenCalledTimes(llamadasAlDesmontar);
  });

  it("muestra un toast de error si el fetch falla, sin que el componente crashee", async () => {
    fetchBySolicitudMock.mockRejectedValue(new Error("network"));

    expect(() =>
      render(
        <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} />,
      ),
    ).not.toThrow();

    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "No se pudieron cargar los mensajes",
        variant: "destructive",
      }),
    );
  });

  it("permite al admin ver los mensajes de la conversación igual que cualquier otro rol", async () => {
    mensajesState.bySolicitud = {
      "sol-1": [
        {
          id: "msg-1",
          solicitudId: "sol-1",
          autorUsername: "cliente1",
          contenido: "Hola, ¿cuándo puede venir?",
          leidoPorDestinatario: true,
          createdAt: "2026-10-20T10:00:00.000Z",
        },
      ],
    };
    useAuthStore.setState({
      user: { username: "admin1", name: "Admin Uno", role: "admin" },
      token: "fake-token",
    });

    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} estado="disputa" />,
    );
    await flushPromises();

    expect(screen.getByText("Hola, ¿cuándo puede venir?")).toBeInTheDocument();
  });

  it("deja habilitado el input de envío para el admin (no se bloquea por rol)", async () => {
    useAuthStore.setState({
      user: { username: "admin1", name: "Admin Uno", role: "admin" },
      token: "fake-token",
    });

    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} estado="disputa" />,
    );
    await flushPromises();

    const input = screen.getByPlaceholderText("Escribe un mensaje...");
    expect(input).not.toBeDisabled();

    fireEvent.change(input, { target: { value: "Hola, soy admin" } });
    expect(screen.getByRole("button", { name: "" })).not.toBeDisabled();
  });

  it("bloquea el input incluso para el admin cuando la solicitud está finalizada", async () => {
    useAuthStore.setState({
      user: { username: "admin1", name: "Admin Uno", role: "admin" },
      token: "fake-token",
    });

    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} estado="finalizado" />,
    );
    await flushPromises();

    expect(screen.getByPlaceholderText("Esta conversación ya finalizó")).toBeDisabled();
  });

  it("en una solicitud cancelada oculta la caja de envío y deja solo el historial", async () => {
    render(
      <ChatSolicitudDialog solicitudId="sol-1" open onOpenChange={() => {}} estado="cancelado" />,
    );
    await flushPromises();

    expect(screen.queryByPlaceholderText("Escribe un mensaje...")).not.toBeInTheDocument();
    expect(screen.getByText(/ya no se pueden enviar mensajes/i)).toBeInTheDocument();
  });
});
