import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const consultarEstadoMock = vi.fn();
const pagosState = { consultarEstado: consultarEstadoMock };

vi.mock("@/store/pagosStore", () => ({
  usePagosStore: (selector: (state: typeof pagosState) => unknown) => selector(pagosState),
}));

vi.mock("socket.io-client", async () => ({
  io: (await import("@/test/socketMock")).ioMock,
}));

import { RetornoPagoBoldDialog } from "@/components/RetornoPagoBoldDialog";
import Index from "@/pages/Index";
import { useRealtimeStore } from "@/store/realtimeStore";
import { resetSockets, ultimoSocket } from "@/test/socketMock";
import { guardarOrdenBold, leerOrdenBold, urlRetornoBold } from "@/lib/retornoBold";

const flush = () => act(async () => {});

let ubicacion = "";
const Ubicacion = () => {
  const loc = useLocation();
  ubicacion = loc.pathname + loc.search;
  return null;
};

const renderEn = (url: string, onAprobado = vi.fn()) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/dashboard" element={<RetornoPagoBoldDialog onAprobado={onAprobado} />} />
      </Routes>
      <Ubicacion />
    </MemoryRouter>,
  );

describe("RetornoPagoBoldDialog", () => {
  beforeEach(() => {
    sessionStorage.clear();
    consultarEstadoMock.mockReset();
    resetSockets();
    useRealtimeStore.getState().conectar("token-test");
    ultimoSocket().simularConnect();
  });

  afterEach(() => {
    useRealtimeStore.getState().desconectar();
  });

  it("sin bold-order-id no muestra nada", () => {
    renderEn("/dashboard");
    expect(screen.queryByTestId("retorno-pago-bold")).toBeNull();
  });

  it("usa el estado real del backend, no bold-tx-status de la URL", async () => {
    guardarOrdenBold("orden-1", "pago-1");
    consultarEstadoMock.mockResolvedValue("rechazado");
    renderEn("/dashboard?bold-order-id=orden-1&bold-tx-status=approved");
    await flush();

    expect(consultarEstadoMock).toHaveBeenCalledWith("pago-1");
    expect(screen.getByText("Pago rechazado")).toBeInTheDocument();
    expect(leerOrdenBold("orden-1")).toBeNull();
  });

  it("muestra aprobado cuando llega pago:estado y refresca la lista", async () => {
    guardarOrdenBold("orden-2", "pago-2");
    consultarEstadoMock.mockResolvedValue("pendiente");
    const onAprobado = vi.fn();
    renderEn("/dashboard?bold-order-id=orden-2&bold-tx-status=approved", onAprobado);
    await flush();
    expect(screen.getByText("Confirmando tu pago…")).toBeInTheDocument();

    act(() => {
      ultimoSocket().recibir("pago:estado", { pagoId: "pago-2", solicitudId: "s", estado: "retenido" });
    });
    expect(screen.getByText("¡Pago aprobado!")).toBeInTheDocument();
    expect(onAprobado).toHaveBeenCalledTimes(1);
  });

  it("sin mapeo local muestra el aviso genérico y no consulta nada", async () => {
    renderEn("/dashboard?bold-order-id=desconocida&bold-tx-status=approved");
    await flush();
    expect(screen.getByText("Volviste de Bold")).toBeInTheDocument();
    expect(consultarEstadoMock).not.toHaveBeenCalled();
  });

  it("al cerrar quita los parámetros de Bold de la URL", async () => {
    guardarOrdenBold("orden-3", "pago-3");
    consultarEstadoMock.mockResolvedValue("aprobado");
    renderEn("/dashboard?tab=x&bold-order-id=orden-3&bold-tx-status=approved");
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "Entendido" }));
    expect(ubicacion).toBe("/dashboard?tab=x");
    expect(screen.queryByTestId("retorno-pago-bold")).toBeNull();
  });
});

describe("retorno de Bold en la portada", () => {
  it("redirige / con bold-order-id al dashboard conservando los parámetros", () => {
    render(
      <MemoryRouter initialEntries={["/?bold-order-id=o1&bold-tx-status=approved"]}>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/dashboard" element={<div>dashboard</div>} />
        </Routes>
        <Ubicacion />
      </MemoryRouter>,
    );
    expect(ubicacion).toBe("/dashboard?bold-order-id=o1&bold-tx-status=approved");
  });
});

describe("urlRetornoBold", () => {
  it("solo con https (Bold lo exige)", () => {
    expect(urlRetornoBold("https://obrared.example")).toBe("https://obrared.example/dashboard");
    expect(urlRetornoBold("http://localhost:8080")).toBeNull();
  });
});
