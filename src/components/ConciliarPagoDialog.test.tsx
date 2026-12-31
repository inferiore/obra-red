import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const conciliarMock = vi.fn();
vi.mock("@/store/pagosStore", () => ({
  usePagosStore: (selector: (s: unknown) => unknown) => selector({ conciliar: conciliarMock }),
}));
const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastMock }) }));

import { ConciliarPagoDialog } from "@/components/ConciliarPagoDialog";
import type { PagoPorConciliar } from "@/store/pagosStore";

const pago: PagoPorConciliar = {
  id: "pago-1",
  metodo: "boton",
  estado: "pendiente_reconciliacion_manual",
  monto: 189000,
  montoBase: 180000,
  tarifaServicio: 9000,
  ordenId: null,
  boldReferenceId: null,
  ofertaId: "o",
  solicitudId: "s",
  solicitudEliminada: false,
  clienteUsername: "c",
  trabajadorUsername: "t",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  origenConciliacion: "disputa_mitad",
  estadoAntesConciliacion: "retenido",
  cobroConfirmado: "si",
  contexto: {},
};

const renderDialog = (p = pago) =>
  render(<ConciliarPagoDialog open onOpenChange={vi.fn()} pago={p} onConciliado={vi.fn()} />);

describe("ConciliarPagoDialog", () => {
  beforeEach(() => {
    conciliarMock.mockReset();
    toastMock.mockReset();
  });

  it("precarga la sugerencia por origen (disputa_mitad) y la suma cuadra", () => {
    renderDialog();
    expect(screen.getByLabelText("Devuelto al cliente")).toHaveValue(90000);
    expect(screen.getByLabelText("Pagado al trabajador")).toHaveValue(90000);
    expect(screen.getByLabelText("Retenido por ObraRed")).toHaveValue(9000);
    expect(screen.getByTestId("suma-montos")).not.toHaveTextContent("faltan");
  });

  it("bloquea revisar si la suma no cuadra y muestra la diferencia", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Retenido por ObraRed"), { target: { value: "1000" } });
    expect(screen.getByTestId("suma-montos")).toHaveTextContent("faltan");
    expect(screen.getByRole("button", { name: "Revisar" })).toBeDisabled();
  });

  it("exige referencia si sale dinero y nota siempre", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Nota interna *"), { target: { value: "n" } });
    expect(screen.getByRole("button", { name: "Revisar" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Referencia/), { target: { value: "R1" } });
    expect(screen.getByRole("button", { name: "Revisar" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Nota interna *"), { target: { value: " " } });
    expect(screen.getByRole("button", { name: "Revisar" })).toBeDisabled();
  });

  it("sin cobro: envía montos en 0 sin referencia, tras el resumen", async () => {
    conciliarMock.mockResolvedValue({ id: "pago-1", estado: "conciliado" });
    renderDialog();
    fireEvent.click(screen.getByRole("switch", { name: "Hubo cobro" }));
    fireEvent.change(screen.getByLabelText("Nota interna *"), { target: { value: "Bold no cobró" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar" }));
    expect(screen.getByTestId("resumen-conciliacion")).toHaveTextContent("Bold nunca cobró");
    expect(conciliarMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar y guardar" }));
    await waitFor(() =>
      expect(conciliarMock).toHaveBeenCalledWith("pago-1", {
        huboCobro: false,
        montoDevueltoCliente: 0,
        montoPagadoTrabajador: 0,
        montoRetenidoObraRed: 0,
        referencia: undefined,
        nota: "Bold no cobró",
      }),
    );
  });
});
