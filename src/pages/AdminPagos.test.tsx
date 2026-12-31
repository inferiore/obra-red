import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const fetchPorResolverMock = vi.fn();
const resolverManualMock = vi.fn();
const fetchPorConciliarMock = vi.fn();
const conciliarMock = vi.fn();
const obtenerDatosBoldMock = vi.fn();

vi.mock("@/store/pagosStore", () => ({
  usePagosStore: (selector: (s: unknown) => unknown) =>
    selector({
      fetchPorResolver: fetchPorResolverMock,
      resolverManual: resolverManualMock,
      fetchPorConciliar: fetchPorConciliarMock,
      conciliar: conciliarMock,
      obtenerDatosBold: obtenerDatosBoldMock,
    }),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("@/lib/apiClient", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status = 400, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

import AdminPagos from "@/pages/AdminPagos";
import { ApiError as FakeApiError } from "@/lib/apiClient";

const pago = (overrides = {}) => ({
  id: "pago-1",
  metodo: "boton",
  estado: "sin_confirmar",
  monto: 189000,
  montoBase: 180000,
  tarifaServicio: 9000,
  ordenId: "orden-abc",
  boldReferenceId: null,
  ofertaId: "oferta-1",
  solicitudId: "sol-1",
  clienteUsername: "cliente1",
  trabajadorUsername: "trabajador1",
  createdAt: new Date(Date.now() - 30 * 60000).toISOString(),
  ...overrides,
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <AdminPagos />
    </MemoryRouter>,
  );

describe("AdminPagos", () => {
  beforeEach(() => {
    fetchPorResolverMock.mockReset();
    resolverManualMock.mockReset();
    fetchPorConciliarMock.mockReset();
    fetchPorConciliarMock.mockResolvedValue([]);
    conciliarMock.mockReset();
    toastMock.mockReset();
  });

  it("lista los pagos con sus datos y link a la solicitud", async () => {
    fetchPorResolverMock.mockResolvedValue([pago()]);
    renderPage();

    expect(await screen.findByText("cliente1")).toBeInTheDocument();
    expect(screen.getByText("trabajador1")).toBeInTheDocument();
    expect(screen.getByText(/189\.000/)).toBeInTheDocument();
    expect(screen.getByText(/Base: .*180\.000/)).toBeInTheDocument();
    expect(screen.getByText(/Tarifa: .*9\.000/)).toBeInTheDocument();
    expect(screen.getByText("30 min")).toBeInTheDocument();
    expect(screen.getByText("Orden: orden-abc")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver solicitud" })).toHaveAttribute(
      "href",
      "/admin/solicitudes/sol-1",
    );
  });

  it("estado vacío", async () => {
    fetchPorResolverMock.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No hay pagos por resolver")).toBeInTheDocument();
  });

  it("confirmar aprobado llama a resolverManual, refetch y toast con el estado", async () => {
    fetchPorResolverMock.mockResolvedValueOnce([pago()]).mockResolvedValueOnce([]);
    resolverManualMock.mockResolvedValue({ id: "pago-1", estado: "retenido" });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Marcar aprobado" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/pasará a ejecución/)).toBeInTheDocument();
    expect(resolverManualMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialogo).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(resolverManualMock).toHaveBeenCalledWith("pago-1", "aprobado"));
    await waitFor(() => expect(fetchPorResolverMock).toHaveBeenCalledTimes(2));
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ description: expect.stringContaining("retenido") }),
    );
    expect(await screen.findByText("No hay pagos por resolver")).toBeInTheDocument();
  });

  it("toast específico si queda pendiente_reconciliacion_manual", async () => {
    fetchPorResolverMock.mockResolvedValue([pago()]);
    resolverManualMock.mockResolvedValue({ id: "pago-1", estado: "pendiente_reconciliacion_manual" });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Marcar aprobado" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: expect.stringContaining("reconciliación manual") }),
      ),
    );
  });

  it("409: muestra el mensaje en un toast y refetch", async () => {
    fetchPorResolverMock.mockResolvedValue([pago()]);
    resolverManualMock.mockRejectedValue(new FakeApiError(409, "El pago ya no se puede resolver"));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Marcar rechazado" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          description: "El pago ya no se puede resolver",
          variant: "destructive",
        }),
      ),
    );
    await waitFor(() => expect(fetchPorResolverMock).toHaveBeenCalledTimes(2));
  });
  describe("pestaña Por conciliar", () => {
    const porConciliar = (overrides = {}) => ({
      ...pago({ estado: "pendiente_reconciliacion_manual" }),
      solicitudEliminada: false,
      updatedAt: new Date().toISOString(),
      origenConciliacion: "cancelacion",
      estadoAntesConciliacion: "retenido",
      cobroConfirmado: "si",
      contexto: { canceladaPor: "cliente1", canceladaRol: "cliente", motivoCancelacion: "cambio_de_planes" },
      ...overrides,
    });

    const abrirPestana = async () => {
      fireEvent.mouseDown(await screen.findByRole("tab", { name: /Por conciliar/ }), { button: 0 });
    };

    it("muestra el contador y lista origen, cobro, contexto y link", async () => {
      fetchPorResolverMock.mockResolvedValue([]);
      fetchPorConciliarMock.mockResolvedValue([porConciliar()]);
      renderPage();

      expect(await screen.findByRole("tab", { name: "Por conciliar (1)" })).toBeInTheDocument();
      await abrirPestana();
      expect(await screen.findByText("Cancelación de la solicitud")).toBeInTheDocument();
      expect(screen.getByText(/Cancelada por cliente1/)).toBeInTheDocument();
      expect(screen.getByText("Sí")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Ver solicitud" })).toHaveAttribute(
        "href",
        "/admin/solicitudes/sol-1",
      );
    });

    it("solicitud eliminada: sin link", async () => {
      fetchPorResolverMock.mockResolvedValue([]);
      fetchPorConciliarMock.mockResolvedValue([porConciliar({ solicitudEliminada: true, origenConciliacion: null })]);
      renderPage();
      await abrirPestana();
      expect(await screen.findByText("Solicitud eliminada")).toBeInTheDocument();
      expect(screen.getByText("Origen desconocido")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Ver solicitud" })).not.toBeInTheDocument();
    });

    it("estado vacío", async () => {
      fetchPorResolverMock.mockResolvedValue([]);
      renderPage();
      await abrirPestana();
      expect(await screen.findByText("No hay pagos por conciliar")).toBeInTheDocument();
    });

    it("concilia desde el diálogo, refetch y toast", async () => {
      fetchPorResolverMock.mockResolvedValue([]);
      fetchPorConciliarMock.mockResolvedValueOnce([porConciliar()]).mockResolvedValueOnce([]);
      conciliarMock.mockResolvedValue({ id: "pago-1", estado: "conciliado" });
      renderPage();
      await abrirPestana();

      fireEvent.click(await screen.findByRole("button", { name: "Registrar conciliación" }));
      const dialogo = await screen.findByRole("dialog");
      fireEvent.change(within(dialogo).getByLabelText("Referencia (reembolso o transferencia) *"), {
        target: { value: "REF-1" },
      });
      fireEvent.change(within(dialogo).getByLabelText("Nota interna *"), { target: { value: "ok" } });
      fireEvent.click(within(dialogo).getByRole("button", { name: "Revisar" }));
      fireEvent.click(await within(dialogo).findByRole("button", { name: "Confirmar y guardar" }));

      await waitFor(() =>
        expect(conciliarMock).toHaveBeenCalledWith("pago-1", {
          huboCobro: true,
          montoDevueltoCliente: 189000,
          montoPagadoTrabajador: 0,
          montoRetenidoObraRed: 0,
          referencia: "REF-1",
          nota: "ok",
        }),
      );
      await waitFor(() => expect(fetchPorConciliarMock).toHaveBeenCalledTimes(2));
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: "Conciliación registrada" }));
    });

    it("409: toast y refetch", async () => {
      fetchPorResolverMock.mockResolvedValue([]);
      fetchPorConciliarMock.mockResolvedValue([porConciliar({ origenConciliacion: "fallo_aceptar" })]);
      conciliarMock.mockRejectedValue(new FakeApiError(409, "El pago ya fue conciliado"));
      renderPage();
      await abrirPestana();

      fireEvent.click(await screen.findByRole("button", { name: "Registrar conciliación" }));
      const dialogo = await screen.findByRole("dialog");
      fireEvent.change(within(dialogo).getByLabelText("Devuelto al cliente"), { target: { value: "189000" } });
      fireEvent.change(within(dialogo).getByLabelText(/Referencia/), { target: { value: "R" } });
      fireEvent.change(within(dialogo).getByLabelText("Nota interna *"), { target: { value: "n" } });
      fireEvent.click(within(dialogo).getByRole("button", { name: "Revisar" }));
      fireEvent.click(await within(dialogo).findByRole("button", { name: "Confirmar y guardar" }));

      await waitFor(() =>
        expect(toastMock).toHaveBeenCalledWith(
          expect.objectContaining({ description: "El pago ya fue conciliado", variant: "destructive" }),
        ),
      );
      await waitFor(() => expect(fetchPorConciliarMock).toHaveBeenCalledTimes(2));
    });
  });
});

describe("AdminPagos — Obtener datos de Bold", () => {
  const datosBold = (overrides = {}) => ({
    pagoId: "pago-1",
    encontrado: true,
    referencia: "orden-abc",
    estadoBold: "APPROVED",
    sugerencia: "aprobado",
    montoEsperado: 189000,
    montoBold: 189000,
    montoCoincide: true,
    metodoPago: "PSE",
    fecha: "2026-12-31 17:32:50-05:00",
    transaccionId: "T_DFQ",
    ...overrides,
  });

  beforeEach(() => {
    fetchPorResolverMock.mockReset();
    fetchPorResolverMock.mockResolvedValue([pago()]);
    fetchPorConciliarMock.mockReset();
    fetchPorConciliarMock.mockResolvedValue([]);
    resolverManualMock.mockReset();
    obtenerDatosBoldMock.mockReset();
  });

  it("muestra lo que reporta Bold, resalta la acción sugerida y no resuelve nada", async () => {
    obtenerDatosBoldMock.mockResolvedValue(datosBold());
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /Obtener datos de Bold/ }));

    expect(await screen.findByText("Aprobado")).toBeInTheDocument();
    expect(obtenerDatosBoldMock).toHaveBeenCalledWith("pago-1");
    expect(screen.getByText(/coincide/)).toBeInTheDocument();
    expect(screen.getByText("Método: PSE")).toBeInTheDocument();
    expect(screen.getByText("Transacción: T_DFQ")).toBeInTheDocument();
    expect(screen.getByText("Sugerencia: marcar aprobado")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar aprobado" }).className).toMatch(/ring-green-600/);
    expect(screen.getByRole("button", { name: "Marcar rechazado" }).className).not.toMatch(/ring-destructive/);
    expect(resolverManualMock).not.toHaveBeenCalled();
  });

  it("avisa si el monto de Bold no coincide", async () => {
    obtenerDatosBoldMock.mockResolvedValue(
      datosBold({ estadoBold: "REJECTED", sugerencia: "rechazado", montoBold: 1000, montoCoincide: false }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Obtener datos de Bold/ }));

    expect(await screen.findByText(/≠ esperado/)).toBeInTheDocument();
    expect(screen.getByText("Sugerencia: marcar rechazado")).toBeInTheDocument();
  });

  it("sin transacción en Bold lo explica", async () => {
    obtenerDatosBoldMock.mockResolvedValue(
      datosBold({ encontrado: false, estadoBold: null, sugerencia: null }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Obtener datos de Bold/ }));
    expect(await screen.findByText(/no tiene transacción para esta orden/)).toBeInTheDocument();
  });

  it("si la consulta falla muestra el mensaje del backend", async () => {
    obtenerDatosBoldMock.mockRejectedValue(new FakeApiError(502, "No se pudo consultar a Bold."));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Obtener datos de Bold/ }));
    expect(await screen.findByText("No se pudo consultar a Bold.")).toBeInTheDocument();
  });
});
