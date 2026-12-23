import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/apiClient", () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { apiFetch, ApiError } from "@/lib/apiClient";
import { CancelarSolicitudDialog } from "@/components/CancelarSolicitudDialog";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";

const mockedApiFetch = vi.mocked(apiFetch);

const MOTIVOS = {
  cliente: [
    { codigo: "ya_no_necesito", texto: "Ya no necesito el servicio" },
    { codigo: "otro", texto: "Otro (texto libre)" },
  ],
  trabajador: [
    { codigo: "sin_disponibilidad", texto: "No tengo disponibilidad para hacerlo" },
    { codigo: "otro", texto: "Otro (texto libre)" },
  ],
  admin: [{ codigo: "otro", texto: "Otro (texto libre)" }],
};

const loguear = (role: "cliente" | "trabajador" | "admin") =>
  useAuthStore.setState({
    user: { username: "u1", name: "U", role },
    token: "fake-token",
  });

describe("CancelarSolicitudDialog", () => {
  beforeEach(() => {
    mockedApiFetch.mockReset();
    toastMock.mockReset();
    mockedApiFetch.mockImplementation(async (path: string) =>
      path === "/solicitudes/motivos-cancelacion" ? MOTIVOS : undefined
    );
    useSolicitudesStore.setState({ solicitudes: [], motivosCancelacion: null });
    loguear("cliente");
  });

  it("lista solo los motivos del rol, tomados del backend", async () => {
    render(<CancelarSolicitudDialog solicitudId="s1" open onOpenChange={() => {}} />);

    expect(await screen.findByRole("radio", { name: /ya no necesito/i })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /disponibilidad/i })).not.toBeInTheDocument();
  });

  it("con 'otro' exige texto antes de habilitar la confirmación", async () => {
    render(<CancelarSolicitudDialog solicitudId="s1" open onOpenChange={() => {}} />);

    const confirmar = screen.getByRole("button", { name: /confirmar cancelación/i });
    expect(confirmar).toBeDisabled();

    fireEvent.click(await screen.findByRole("radio", { name: /otro/i }));
    expect(confirmar).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/obligatorio/i), { target: { value: "Cambié de plan" } });
    expect(confirmar).not.toBeDisabled();
  });

  it("con un motivo normal el detalle es opcional y se envía recortado", async () => {
    const onCompletado = vi.fn();
    render(
      <CancelarSolicitudDialog
        solicitudId="s1"
        open
        onOpenChange={() => {}}
        onCompletado={onCompletado}
      />
    );

    fireEvent.click(await screen.findByRole("radio", { name: /ya no necesito/i }));
    fireEvent.change(screen.getByLabelText(/opcional/i), { target: { value: "  hola  " } });
    fireEvent.click(screen.getByRole("button", { name: /confirmar cancelación/i }));

    await waitFor(() =>
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/s1/cancelar",
        expect.objectContaining({ body: { motivo: "ya_no_necesito", detalle: "hola" } })
      )
    );
    await waitFor(() => expect(onCompletado).toHaveBeenCalledWith(null));
  });

  it("muestra el aviso de dinero solo cuando hay pago", () => {
    const { rerender } = render(
      <CancelarSolicitudDialog solicitudId="s1" open onOpenChange={() => {}} hayPago />
    );
    expect(screen.getByText(/lo revisa el equipo de ObraRed/i)).toBeInTheDocument();

    rerender(<CancelarSolicitudDialog solicitudId="s1" open onOpenChange={() => {}} />);
    expect(screen.queryByText(/lo revisa el equipo de ObraRed/i)).not.toBeInTheDocument();
  });

  it("en modo abandonar usa los motivos de trabajador y avisa que se vuelve a publicar", async () => {
    loguear("trabajador");
    render(
      <CancelarSolicitudDialog solicitudId="s1" open onOpenChange={() => {}} modo="abandonar" />
    );

    expect(screen.getByText(/vuelve a publicarse/i)).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: /disponibilidad/i })).toBeInTheDocument();
  });

  it("si el backend responde error, muestra su mensaje y no cierra", async () => {
    const onOpenChange = vi.fn();
    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path === "/solicitudes/motivos-cancelacion") return MOTIVOS;
      throw new ApiError(409, "La solicitud está en disputa");
    });
    render(<CancelarSolicitudDialog solicitudId="s1" open onOpenChange={onOpenChange} />);

    fireEvent.click(await screen.findByRole("radio", { name: /ya no necesito/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar cancelación/i }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ description: "La solicitud está en disputa", variant: "destructive" })
      )
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
