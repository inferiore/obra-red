import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const updateProfileMock = vi.fn();
let userMock: Record<string, unknown>;

vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ user: userMock, logout: vi.fn(), updateProfile: updateProfileMock }),
}));

vi.mock("@/store/solicitudesStore", () => ({
  useSolicitudesStore: (selector: (s: unknown) => unknown) =>
    selector({ solicitudes: [], fetchAll: vi.fn(), porUsuario: () => [] }),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("@/components/NotificacionesMenu", () => ({ NotificacionesMenu: () => null }));
vi.mock("@/components/MensajesMenu", () => ({ MensajesMenu: () => null }));
vi.mock("@/components/EditarPerfilDialog", () => ({ EditarPerfilDialog: () => null }));
vi.mock("@/components/CambiarContrasenaDialog", () => ({ CambiarContrasenaDialog: () => null }));

import Perfil from "@/pages/Perfil";

const baseUser = { username: "cliente", name: "Cliente Demo", role: "cliente" };

const renderPerfil = () =>
  render(
    <MemoryRouter>
      <Perfil />
    </MemoryRouter>,
  );

describe("Perfil", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userMock = { ...baseUser, email: "c@x.co", notificacionesEmail: true };
    updateProfileMock.mockResolvedValue({ ok: true });
  });

  const abrirAjustes = async () => {
    // Radix Tabs activa con mouseDown
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Ajustes" }), { button: 0 });
    return screen.findByRole("switch", { name: "Notificaciones por correo electrónico" });
  };

  it("el switch refleja notificacionesEmail y lo trata como true si es undefined", async () => {
    userMock = { ...baseUser };
    renderPerfil();
    const sw = await abrirAjustes();
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("guarda el cambio con updateProfile", async () => {
    renderPerfil();
    const sw = await abrirAjustes();
    fireEvent.click(sw);
    await waitFor(() =>
      expect(updateProfileMock).toHaveBeenCalledWith({ notificacionesEmail: false }),
    );
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("si falla, muestra toast de error y revierte el switch", async () => {
    updateProfileMock.mockResolvedValue({ ok: false, error: "boom" });
    renderPerfil();
    const sw = await abrirAjustes();
    fireEvent.click(sw);
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })),
    );
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
  });

  it("badge de correo: Registrado si hay email", () => {
    renderPerfil();
    expect(screen.getByText("Registrado")).toBeInTheDocument();
  });

  it("badge de correo: Sin registrar si no hay email", () => {
    userMock = { ...baseUser, email: undefined };
    renderPerfil();
    expect(screen.getByText("Sin registrar")).toBeInTheDocument();
    expect(screen.queryByText("Registrado")).not.toBeInTheDocument();
  });
});
