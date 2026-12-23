import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const fetchBySolicitudMock = vi.fn();

// OfertasDialog solo usa useOfertasStore vía selectores (fetchBySolicitud,
// bySolicitud) — un store falso con la misma forma alcanza y evita depender
// de apiFetch real, igual que ChatSolicitudDialog.test.tsx hace con
// mensajesStore. Importante: esta forma NO incluye `aceptar` — si el
// componente todavía intentara llamarlo, el test fallaría con un TypeError.
let ofertasState: {
  bySolicitud: Record<string, unknown[]>;
  fetchBySolicitud: typeof fetchBySolicitudMock;
};

vi.mock("@/store/ofertasStore", () => ({
  useOfertasStore: (selector: (state: typeof ofertasState) => unknown) => selector(ofertasState),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("@/components/ConfirmacionAcuerdoDialog", () => ({
  ConfirmacionAcuerdoDialog: ({
    open,
    oferta,
    onConfirmar,
  }: {
    open: boolean;
    oferta: { id: string } | null;
    onConfirmar: (solicitudId: string, oferta: unknown) => void;
  }) =>
    open && oferta ? (
      <button data-testid="confirmar-acuerdo" onClick={() => onConfirmar("sol-1", oferta)}>
        confirmar acuerdo
      </button>
    ) : null,
}));

vi.mock("@/components/PagoFlowDialog", () => ({
  PagoFlowDialog: ({
    open,
    oferta,
    onPagoCompletado,
  }: {
    open: boolean;
    oferta: { id: string } | null;
    onPagoCompletado: (solicitudId: string, oferta: unknown) => void;
  }) =>
    open && oferta ? (
      <button data-testid="pago-completado" onClick={() => onPagoCompletado("sol-1", oferta)}>
        pago completado
      </button>
    ) : null,
}));

vi.mock("@/components/BotonPagoBoldDialog", () => ({
  BotonPagoBoldDialog: ({
    open,
    oferta,
    onPagoCompletado,
  }: {
    open: boolean;
    oferta: { id: string } | null;
    onPagoCompletado: (solicitudId: string, oferta: unknown) => void;
  }) =>
    open && oferta ? (
      <button data-testid="boton-pago-bold-completado" onClick={() => onPagoCompletado("sol-1", oferta)}>
        pago bold completado
      </button>
    ) : null,
}));

// BOTON_PAGOS_ACTIVO es una constante de módulo (lee import.meta.env en
// evaluación), así que para probar ambas ramas del flag en el mismo archivo
// la mockeamos con un getter sobre una variable mutable — igual al patrón de
// `ofertasState` arriba: el getter se evalúa en cada lectura, no al definir
// el mock, así que cambiarla en un test individual sí se refleja.
let botonPagosActivo = false;
vi.mock("@/lib/featureFlags", () => ({
  get BOTON_PAGOS_ACTIVO() {
    return botonPagosActivo;
  },
}));

vi.mock("@/components/TrabajadorPerfilDialog", () => ({
  TrabajadorPerfilDialog: () => null,
}));
vi.mock("@/components/CarnetTrabajadorDialog", () => ({
  CarnetTrabajadorDialog: () => null,
}));

import { OfertasDialog } from "@/components/OfertasDialog";
import type { Solicitud } from "@/types/solicitud";
import type { Oferta } from "@/lib/ofertas";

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

describe("OfertasDialog", () => {
  beforeEach(() => {
    fetchBySolicitudMock.mockReset();
    fetchBySolicitudMock.mockResolvedValue(undefined);
    toastMock.mockReset();
    botonPagosActivo = false;
    ofertasState = {
      bySolicitud: { "sol-1": [oferta] },
      fetchBySolicitud: fetchBySolicitudMock,
    };
  });

  it("al completar el pago ya NO llama a aceptar (el endpoint fue eliminado); solo refresca el store y notifica", async () => {
    const onAceptar = vi.fn();

    render(
      <OfertasDialog solicitud={solicitud} open onOpenChange={() => {}} onAceptar={onAceptar} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Aceptar oferta/i }));
    fireEvent.click(screen.getByTestId("confirmar-acuerdo"));
    fireEvent.click(screen.getByTestId("pago-completado"));

    await Promise.resolve();
    await Promise.resolve();

    // El único refetch esperado después del pago es fetchBySolicitud — la
    // aceptación real ya la hizo el backend vía webhook antes de llegar
    // aquí. No existe ningún "aceptar" en el store mockeado, así que si el
    // componente intentara llamarlo, este test habría lanzado un TypeError
    // antes de llegar a estas aserciones.
    expect(fetchBySolicitudMock).toHaveBeenCalledWith("sol-1");
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Pago asegurado en escrow" }),
    );
    expect(onAceptar).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("con BOTON_PAGOS_ACTIVO en true, renderiza BotonPagoBoldDialog en vez de PagoFlowDialog", async () => {
    botonPagosActivo = true;

    render(<OfertasDialog solicitud={solicitud} open onOpenChange={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /Aceptar oferta/i }));
    fireEvent.click(screen.getByTestId("confirmar-acuerdo"));

    expect(screen.getByTestId("boton-pago-bold-completado")).toBeTruthy();
    expect(screen.queryByTestId("pago-completado")).toBeNull();
  });

  it("con BOTON_PAGOS_ACTIVO en true, el toast de pago completado usa el copy honesto (sin 'escrow')", async () => {
    botonPagosActivo = true;
    const onAceptar = vi.fn();

    render(
      <OfertasDialog solicitud={solicitud} open onOpenChange={() => {}} onAceptar={onAceptar} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Aceptar oferta/i }));
    fireEvent.click(screen.getByTestId("confirmar-acuerdo"));
    fireEvent.click(screen.getByTestId("boton-pago-bold-completado"));

    await Promise.resolve();
    await Promise.resolve();

    expect(fetchBySolicitudMock).toHaveBeenCalledWith("sol-1");
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Pago confirmado" }),
    );
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Pago asegurado en escrow" }),
    );
    expect(onAceptar).toHaveBeenCalledWith("sol-1", oferta);
  });

  it("muestra la marca de abandono previo solo en las ofertas con abandonoPrevio", () => {
    ofertasState.bySolicitud = {
      "sol-1": [
        { ...oferta, id: "oferta-marcada", nombre: "Marcado", abandonoPrevio: true },
        { ...oferta, id: "oferta-limpia", nombre: "Limpio" },
      ],
    };

    render(<OfertasDialog solicitud={solicitud} open onOpenChange={() => {}} />);

    expect(screen.getAllByText("Este trabajador abandonó esta solicitud antes")).toHaveLength(1);
  });

  it("no ofrece aceptar las ofertas abandonadas", () => {
    ofertasState.bySolicitud = {
      "sol-1": [{ ...oferta, id: "oferta-ab", estado: "abandonada" }],
    };

    render(<OfertasDialog solicitud={solicitud} open onOpenChange={() => {}} />);

    expect(screen.queryByRole("button", { name: /Aceptar oferta/i })).not.toBeInTheDocument();
  });
});
