import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const crearIntentoMock = vi.fn();
const ejecutarMock = vi.fn();
const consultarEstadoMock = vi.fn();

// PagoFlowDialog solo usa usePagosStore vía selectores — un store falso con
// la misma forma alcanza y evita depender de apiFetch real (mismo patrón que
// ChatSolicitudDialog.test.tsx usa para mensajesStore).
let pagosState: {
  crearIntento: typeof crearIntentoMock;
  ejecutar: typeof ejecutarMock;
  consultarEstado: typeof consultarEstadoMock;
};

vi.mock("@/store/pagosStore", () => ({
  usePagosStore: (selector: (state: typeof pagosState) => unknown) => selector(pagosState),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("@/lib/apiClient", () => ({
  BASE_URL: "http://localhost:3001",
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status = 400, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock("socket.io-client", async () => ({
  io: (await import("@/test/socketMock")).ioMock,
}));

import { PagoFlowDialog } from "@/components/PagoFlowDialog";
import { useRealtimeStore } from "@/store/realtimeStore";
import { resetSockets, ultimoSocket } from "@/test/socketMock";
import { ApiError as FakeApiError } from "@/lib/apiClient";
import type { Solicitud } from "@/types/solicitud";
import type { Oferta } from "@/lib/ofertas";

const flushPromises = () => vi.advanceTimersByTimeAsync(0);

const solicitud: Solicitud = {
  id: "sol-1",
  clienteUsername: "cliente1",
  clienteNombre: "Cliente Uno",
  tipo: "plomeria",
  descripcion: "Reparar tubería con fuga",
  presupuesto: 200000,
  ubicacion: "Bogotá",
  estado: "publicado",
  correcciones: [],
  correccionesCount: 0,
  createdAt: "2026-09-01T00:00:00.000Z",
};

const oferta: Oferta = {
  id: "oferta-1",
  solicitudId: "sol-1",
  trabajadorUsername: "trabajador1",
  nombre: "Juan Pérez",
  fotoUrl: "",
  calificacion: 4.8,
  trabajosCompletados: 12,
  verificado: true,
  precio: 180000,
  tarifaServicioPorcentaje: 0,
  tarifaServicio: 0,
  totalCliente: 180000,
  tiempoEstimadoDias: 3,
  fechaInicio: "2026-09-05",
  mensaje: "Puedo empezar pronto",
  estado: "pendiente",
  createdAt: "2026-09-01T00:00:00.000Z",
};

const llenarTarjeta = () => {
  fireEvent.change(screen.getByLabelText("Número de tarjeta"), {
    target: { value: "4242424242424242" },
  });
  fireEvent.change(screen.getByLabelText("Vencimiento"), { target: { value: "1230" } });
  fireEvent.change(screen.getByLabelText("CVV"), { target: { value: "123" } });
  fireEvent.change(screen.getByLabelText("Titular"), { target: { value: "Juan Pérez" } });
};

describe("PagoFlowDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    crearIntentoMock.mockReset();
    ejecutarMock.mockReset();
    consultarEstadoMock.mockReset();
    toastMock.mockReset();
    resetSockets();
    useRealtimeStore.getState().conectar("token-test");
    ultimoSocket().simularConnect();
    pagosState = {
      crearIntento: crearIntentoMock,
      ejecutar: ejecutarMock,
      consultarEstado: consultarEstadoMock,
    };
  });

  afterEach(() => {
    useRealtimeStore.getState().desconectar();
    vi.useRealTimers();
  });

  it("con tarifa > 0 muestra el desglose del backend y el total (precio + tarifa)", () => {
    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={{ ...oferta, tarifaServicioPorcentaje: 5, tarifaServicio: 9000, totalCliente: 189000 }}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );
    expect(screen.getByText("Precio del trabajador")).toBeInTheDocument();
    expect(screen.getByText(/^\$\s?180\.000$/)).toBeInTheDocument();
    expect(screen.getByText("Tarifa de servicio ObraRed (5%)")).toBeInTheDocument();
    expect(screen.getByText(/^\$\s?9\.000$/)).toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText(/189\.000/)).toBeInTheDocument();
  });

  it("con tarifa = 0 muestra solo el total, sin desglose", () => {
    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );
    expect(screen.queryByText("Precio del trabajador")).not.toBeInTheDocument();
    expect(screen.queryByText(/Tarifa de servicio/)).not.toBeInTheDocument();
    expect(screen.getByText("Total a pagar")).toBeInTheDocument();
  });

  it("mantiene el botón de pagar deshabilitado con datos de tarjeta incompletos/invalidos", () => {
    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    const boton = screen.getByRole("button", { name: /Pagar y asegurar servicio/i });
    expect(boton).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Número de tarjeta"), {
      target: { value: "4242" }, // muy corto
    });
    fireEvent.change(screen.getByLabelText("Vencimiento"), { target: { value: "1230" } });
    fireEvent.change(screen.getByLabelText("CVV"), { target: { value: "123" } });
    fireEvent.change(screen.getByLabelText("Titular"), { target: { value: "Juan Pérez" } });

    expect(boton).toBeDisabled();
  });

  it("aplica las máscaras de número/vencimiento igual que antes", () => {
    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    const numeroInput = screen.getByLabelText("Número de tarjeta") as HTMLInputElement;
    fireEvent.change(numeroInput, { target: { value: "4242424242424242" } });
    expect(numeroInput.value).toBe("4242 4242 4242 4242");

    const venceInput = screen.getByLabelText("Vencimiento") as HTMLInputElement;
    fireEvent.change(venceInput, { target: { value: "1230" } });
    expect(venceInput.value).toBe("12/30");
  });

  it("flujo feliz: crea el intento, ejecuta el pago, resuelve por el evento pago:estado y llega a éxito", async () => {
    crearIntentoMock.mockResolvedValue("pago-1");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValue("pendiente");

    const onPagoCompletado = vi.fn();

    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={onPagoCompletado}
      />,
    );

    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();

    expect(crearIntentoMock).toHaveBeenCalledWith(
      "oferta-1",
      expect.objectContaining({ device_type: expect.any(String) }),
    );
    expect(ejecutarMock).toHaveBeenCalledWith(
      "pago-1",
      { numero: "4242424242424242", vencimiento: "12/30", cvv: "123", titular: "Juan Pérez" },
      expect.objectContaining({ device_type: expect.any(String) }),
    );

    expect(screen.getByText("Procesando tu pago...")).toBeInTheDocument();
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    // Sin polling: pasa el tiempo y no hay más lecturas.
    await vi.advanceTimersByTimeAsync(10000);
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    // Evento de otro pago: se ignora.
    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "otro", solicitudId: "sol-1", estado: "retenido" }));
    expect(screen.queryByText("Pago realizado con éxito")).not.toBeInTheDocument();

    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-1", solicitudId: "sol-1", estado: "retenido" }));

    expect(screen.getByText("Pago realizado con éxito")).toBeInTheDocument();
    expect(onPagoCompletado).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("flujo de rechazo: el evento pago:estado resuelve 'rechazado' y muestra el paso de error con reintentar", async () => {
    crearIntentoMock.mockResolvedValue("pago-2");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValue("pendiente");

    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();

    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-2", solicitudId: "sol-1", estado: "rechazado" }));

    expect(screen.getByText("No pudimos procesar tu pago")).toBeInTheDocument();

    const reintentar = screen.getByRole("button", { name: /Reintentar/i });
    fireEvent.click(reintentar);

    // Vuelve al formulario sin perder los datos ya ingresados.
    expect(screen.getByLabelText("Número de tarjeta")).toHaveValue("4242 4242 4242 4242");
  });

  it("muestra un toast y vuelve al formulario si falla la creación del intento (error de red)", async () => {
    crearIntentoMock.mockRejectedValue(new FakeApiError(409, "Oferta no disponible"));

    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Error al procesar el pago",
        description: "Oferta no disponible",
        variant: "destructive",
      }),
    );
    expect(ejecutarMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Pagar y asegurar servicio/i })).toBeInTheDocument();
  });

  it("sin_confirmar: muestra el aviso de verificación y luego capta la resolución por evento", async () => {
    crearIntentoMock.mockResolvedValue("pago-1");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValue("sin_confirmar");

    const onPagoCompletado = vi.fn();
    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={onPagoCompletado}
      />,
    );

    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();

    expect(screen.getByText(/Estamos verificando tu pago con la pasarela. No lo reintentes para evitar un doble cobro; te avisaremos cuando se confirme./)).toBeInTheDocument();
    expect(screen.queryByText(/está tardando más de lo normal/)).not.toBeInTheDocument();

    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-1", solicitudId: "sol-1", estado: "retenido" }));

    expect(screen.getByText("Pago realizado con éxito")).toBeInTheDocument();
    expect(onPagoCompletado).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("relee GET /pagos/:id/estado en cada reconexión del socket mientras procesa", async () => {
    crearIntentoMock.mockResolvedValue("pago-1");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValueOnce("pendiente").mockResolvedValueOnce("retenido");
    const onPagoCompletado = vi.fn();
    render(
      <PagoFlowDialog solicitud={solicitud} oferta={oferta} open onOpenChange={() => {}} onPagoCompletado={onPagoCompletado} />,
    );
    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    act(() => ultimoSocket().simularDisconnect());
    act(() => ultimoSocket().simularConnect());
    await flushPromises();

    expect(consultarEstadoMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Pago realizado con éxito")).toBeInTheDocument();
  });

  it("muestra el aviso 'Sin conexión en tiempo real' con Reintentar cuando se agotan los reintentos", async () => {
    crearIntentoMock.mockResolvedValue("pago-1");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValue("pendiente");
    render(
      <PagoFlowDialog solicitud={solicitud} oferta={oferta} open onOpenChange={() => {}} onPagoCompletado={() => {}} />,
    );
    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();
    expect(screen.queryByText("Sin conexión en tiempo real")).not.toBeInTheDocument();

    act(() => ultimoSocket().simularReconnectFailed());
    expect(screen.getByText("Sin conexión en tiempo real")).toBeInTheDocument();

    const socket = ultimoSocket();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(socket.connect).toHaveBeenCalled();
    expect(screen.queryByText("Sin conexión en tiempo real")).not.toBeInTheDocument();
  });

  it("muestra el aviso 'tardando' a los 60 s y no usa setInterval", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    crearIntentoMock.mockResolvedValue("pago-1");
    ejecutarMock.mockResolvedValue(undefined);
    consultarEstadoMock.mockResolvedValue("pendiente");
    render(
      <PagoFlowDialog solicitud={solicitud} oferta={oferta} open onOpenChange={() => {}} onPagoCompletado={() => {}} />,
    );
    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();
    expect(screen.queryByText(/está tardando más de lo normal/)).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60000);
    expect(screen.getByText(/está tardando más de lo normal/)).toBeInTheDocument();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });

  it("muestra tal cual el mensaje del 409 de pago en verificación", async () => {
    const mensaje409 =
      "Ya hay un pago en verificación para esta oferta. Espera a que lo confirmemos antes de intentarlo de nuevo.";
    crearIntentoMock.mockRejectedValue(new FakeApiError(409, mensaje409));

    render(
      <PagoFlowDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    llenarTarjeta();
    fireEvent.click(screen.getByRole("button", { name: /Pagar y asegurar servicio/i }));
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ description: mensaje409, variant: "destructive" }),
    );
  });
});
