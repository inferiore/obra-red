import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const crearPagoBotonMock = vi.fn();
const consultarEstadoMock = vi.fn();

// BotonPagoBoldDialog solo usa usePagosStore vía selectores (crearPagoBoton
// directamente, consultarEstado indirectamente a través de usePagoEnTiempoReal) —
// un store falso con la misma forma alcanza, mismo patrón que
// PagoFlowDialog.test.tsx usa para no depender de apiFetch real.
let pagosState: {
  crearPagoBoton: typeof crearPagoBotonMock;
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

import { BotonPagoBoldDialog } from "@/components/BotonPagoBoldDialog";
import { useRealtimeStore } from "@/store/realtimeStore";
import { resetSockets, ultimoSocket } from "@/test/socketMock";
import { ApiError as FakeApiError } from "@/lib/apiClient";
import type { Solicitud } from "@/types/solicitud";
import type { Oferta } from "@/lib/ofertas";

const flushPromises = () => vi.advanceTimersByTimeAsync(0);

const BOLD_SCRIPT_SRC = "https://checkout.bold.co/library/boldPaymentButton.js";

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

const datosBoton = {
  pagoId: "pago-1",
  apiKey: "api-key-publica",
  orderId: "orden-abc",
  amount: 180000,
  currency: "COP",
  integritySignature: "firma-123",
  description: "Pago por Reparar tubería con fuga",
};

describe("BotonPagoBoldDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    crearPagoBotonMock.mockReset();
    consultarEstadoMock.mockReset();
    toastMock.mockReset();
    resetSockets();
    useRealtimeStore.getState().conectar("token-test");
    ultimoSocket().simularConnect();
    pagosState = {
      crearPagoBoton: crearPagoBotonMock,
      consultarEstado: consultarEstadoMock,
    };
  });

  afterEach(() => {
    useRealtimeStore.getState().desconectar();
    vi.useRealTimers();
  });

  it("con tarifa > 0 muestra el desglose del backend y el total (precio + tarifa)", () => {
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    render(
      <BotonPagoBoldDialog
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
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    render(
      <BotonPagoBoldDialog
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

  it("al abrir pide los datos del botón y, al llegar, inyecta el script de Bold con los data-* correctos (sin cargarlo realmente)", async () => {
    crearPagoBotonMock.mockResolvedValue(datosBoton);

    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    expect(screen.getByText("Preparando el botón de pago...")).toBeInTheDocument();

    await flushPromises();

    expect(crearPagoBotonMock).toHaveBeenCalledWith("oferta-1");

    const contenedor = screen.getByTestId("bold-boton-pago-contenedor");
    const script = contenedor.querySelector("script");
    expect(script).not.toBeNull();
    expect(script?.getAttribute("src")).toBe(BOLD_SCRIPT_SRC);
    // La librería de Bold solo renderiza `script[data-bold-button]`.
    expect(contenedor.querySelector("script[data-bold-button]")).toBe(script);
    expect(script?.getAttribute("data-api-key")).toBe("api-key-publica");
    expect(script?.getAttribute("data-order-id")).toBe("orden-abc");
    expect(script?.getAttribute("data-currency")).toBe("COP");
    expect(script?.getAttribute("data-amount")).toBe("180000");
    expect(script?.getAttribute("data-integrity-signature")).toBe("firma-123");
    expect(script?.getAttribute("data-description")).toBe("Pago por Reparar tubería con fuga");
    expect(script?.getAttribute("data-render-mode")).toBe("embedded");
    // jsdom corre en http://: sin https Bold no acepta redirection-url.
    expect(script?.hasAttribute("data-redirection-url")).toBe(false);
    // Mapeo orderId -> pagoId para retomar el seguimiento al volver de Bold.
    expect(sessionStorage.getItem("obrared:bold-orden:orden-abc")).toBe("pago-1");

    // jsdom no ejecuta scripts externos por defecto: no debe haberse hecho
    // ninguna petición de red real a Bold.
    expect(consultarEstadoMock).not.toHaveBeenCalled();
  });

  it("flujo feliz: clic en el botón embebido pasa a 'procesando', el evento pago:estado resuelve aprobado y llega a éxito", async () => {
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    consultarEstadoMock.mockResolvedValue("pendiente");

    const onPagoCompletado = vi.fn();

    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={onPagoCompletado}
      />,
    );

    await flushPromises();
    const contenedor = screen.getByTestId("bold-boton-pago-contenedor");

    fireEvent.click(contenedor);

    expect(screen.getByText("Procesando tu pago...")).toBeInTheDocument();
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10000);
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-1", solicitudId: "sol-1", estado: "retenido" }));

    expect(screen.getByText("Pago confirmado")).toBeInTheDocument();
    expect(onPagoCompletado).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("flujo de rechazo: el evento resuelve 'rechazado', muestra error y 'Reintentar' pide un pago nuevo", async () => {
    crearPagoBotonMock.mockResolvedValueOnce(datosBoton).mockResolvedValueOnce({
      ...datosBoton,
      pagoId: "pago-2",
      orderId: "orden-def",
    });
    consultarEstadoMock.mockResolvedValue("pendiente");

    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );

    await flushPromises();
    const contenedor = screen.getByTestId("bold-boton-pago-contenedor");
    fireEvent.click(contenedor);

    await flushPromises();
    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-1", solicitudId: "sol-1", estado: "rechazado" }));

    expect(screen.getByText("No pudimos procesar tu pago")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Reintentar/i }));

    // Reintentar pide un pago nuevo (nuevo pagoId/orderId): se ve reflejado
    // en un segundo llamado a crearPagoBoton, no en reusar el anterior.
    expect(crearPagoBotonMock).toHaveBeenCalledTimes(2);

    await flushPromises();
    expect(screen.getByTestId("bold-boton-pago-contenedor")).toBeInTheDocument();
  });

  it("muestra un toast y cierra el diálogo si falla la creación del pago", async () => {
    crearPagoBotonMock.mockRejectedValue(new FakeApiError(409, "Botón de pagos no disponible"));
    const onOpenChange = vi.fn();

    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={onOpenChange}
        onPagoCompletado={() => {}}
      />,
    );

    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Error al iniciar el pago",
        description: "Botón de pagos no disponible",
        variant: "destructive",
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("no renderiza nada si falta solicitud u oferta", () => {
    const { container } = render(
      <BotonPagoBoldDialog
        solicitud={null}
        oferta={null}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("sin_confirmar: muestra el aviso de verificación y capta la resolución por evento", async () => {
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    consultarEstadoMock.mockResolvedValue("sin_confirmar");

    const onPagoCompletado = vi.fn();
    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={onPagoCompletado}
      />,
    );

    await flushPromises();
    fireEvent.click(screen.getByTestId("bold-boton-pago-contenedor"));
    await flushPromises();

    expect(screen.getByText(/Estamos verificando tu pago con la pasarela. No lo reintentes para evitar un doble cobro; te avisaremos cuando se confirme./)).toBeInTheDocument();
    expect(screen.queryByText(/está tardando más de lo normal/)).not.toBeInTheDocument();

    act(() => ultimoSocket().recibir("pago:estado", { pagoId: "pago-1", solicitudId: "sol-1", estado: "retenido" }));

    expect(screen.getByText("Pago confirmado")).toBeInTheDocument();
    expect(onPagoCompletado).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("relee el estado al reconectar y muestra el aviso 'Sin conexión en tiempo real' si se agotan los reintentos", async () => {
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    consultarEstadoMock.mockResolvedValueOnce("pendiente").mockResolvedValueOnce("retenido");
    const onPagoCompletado = vi.fn();
    render(
      <BotonPagoBoldDialog solicitud={solicitud} oferta={oferta} open onOpenChange={() => {}} onPagoCompletado={onPagoCompletado} />,
    );
    await flushPromises();
    fireEvent.click(screen.getByTestId("bold-boton-pago-contenedor"));
    await flushPromises();
    expect(consultarEstadoMock).toHaveBeenCalledTimes(1);

    act(() => ultimoSocket().simularReconnectFailed());
    expect(screen.getByText("Sin conexión en tiempo real")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recargar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    act(() => ultimoSocket().simularConnect());
    await flushPromises();

    expect(consultarEstadoMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Pago confirmado")).toBeInTheDocument();
  });

  it("no usa setInterval mientras espera la confirmación", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    crearPagoBotonMock.mockResolvedValue(datosBoton);
    consultarEstadoMock.mockResolvedValue("pendiente");
    render(
      <BotonPagoBoldDialog solicitud={solicitud} oferta={oferta} open onOpenChange={() => {}} onPagoCompletado={() => {}} />,
    );
    await flushPromises();
    fireEvent.click(screen.getByTestId("bold-boton-pago-contenedor"));
    await vi.advanceTimersByTimeAsync(65000);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });

  it("409 de pago en verificación: muestra su mensaje tal cual en el toast", async () => {
    const mensaje409 =
      "Ya hay un pago en verificación para esta oferta. Espera a que lo confirmemos antes de intentarlo de nuevo.";
    crearPagoBotonMock.mockRejectedValue(new FakeApiError(409, mensaje409));

    render(
      <BotonPagoBoldDialog
        solicitud={solicitud}
        oferta={oferta}
        open
        onOpenChange={() => {}}
        onPagoCompletado={() => {}}
      />,
    );
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ description: mensaje409, variant: "destructive" }),
    );
  });
});
