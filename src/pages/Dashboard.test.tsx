import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/apiClient", () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  },
}));

import { apiFetch } from "@/lib/apiClient";
import Dashboard from "@/pages/Dashboard";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { useNotificacionesStore } from "@/store/notificacionesStore";
import type { Solicitud } from "@/types/solicitud";

const mockedApiFetch = vi.mocked(apiFetch);

const solicitudEnDisputa: Solicitud = {
  id: "sol-disputa-1",
  clienteUsername: "cliente1",
  clienteNombre: "Cliente Uno",
  tipo: "plomeria",
  descripcion: "Reparar tubería con fuga",
  presupuesto: 200000,
  ubicacion: "Bogotá",
  estado: "disputa",
  trabajadorAsignado: "trabajador1",
  correcciones: [],
  correccionesCount: 0,
  createdAt: "2026-09-01T00:00:00.000Z",
};

const renderDashboard = () =>
  render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>
  );

describe("Dashboard - acción de disputa para trabajador", () => {
  beforeEach(() => {
    mockedApiFetch.mockReset();
    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path === "/solicitudes") return [solicitudEnDisputa];
      if (path.startsWith("/solicitudes/")) return solicitudEnDisputa;
      if (path === "/notificaciones") return [];
      if (path === "/mensajes/conversaciones") return [];
      return {};
    });

    useAuthStore.setState({
      user: {
        username: "trabajador1",
        name: "Trabajador Uno",
        role: "trabajador",
      },
      token: "fake-token",
    });
    useSolicitudesStore.setState({ solicitudes: [solicitudEnDisputa], loading: false });
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
  });

  it("muestra un botón para que el trabajador suba evidencia cuando la solicitud está en disputa", async () => {
    renderDashboard();

    const boton = await screen.findByRole("button", {
      name: /subir evidencia de disputa/i,
    });
    expect(boton).toBeInTheDocument();
  });

  it("abre el diálogo de evidencias (con la pestaña de disputa) al hacer clic en el botón", async () => {
    renderDashboard();

    const boton = await screen.findByRole("button", {
      name: /subir evidencia de disputa/i,
    });
    fireEvent.click(boton);

    await waitFor(() => {
      expect(screen.getByText("Evidencia de disputa")).toBeInTheDocument();
    });
  });
});

const solicitudPublicadaSinAsignar: Solicitud = {
  id: "sol-publicada-1",
  clienteUsername: "cliente1",
  clienteNombre: "Cliente Uno",
  tipo: "electricidad",
  descripcion: "Cambiar breakers del tablero",
  presupuesto: 150000,
  ubicacion: "Medellín",
  estado: "publicado",
  ofertas: [],
  correcciones: [],
  correccionesCount: 0,
  createdAt: "2026-09-01T00:00:00.000Z",
};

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

const mockApi = (lista: Solicitud[], extra?: (path: string, options?: { method?: string }) => unknown) =>
  mockedApiFetch.mockImplementation(async (path: string, options?: { method?: string }) => {
    const r = extra?.(path, options);
    if (r !== undefined) return r === null ? undefined : r;
    if (path === "/solicitudes") return lista;
    if (path === "/solicitudes/motivos-cancelacion") return MOTIVOS;
    if (path === "/notificaciones") return [];
    if (path === "/mensajes/conversaciones") return [];
    return undefined;
  });

const loguear = (role: "cliente" | "trabajador", username: string) =>
  useAuthStore.setState({
    user: { username, name: username, role },
    token: "fake-token",
  });

describe("Dashboard - cancelar solicitud (cliente dueño)", () => {
  beforeEach(() => {
    mockedApiFetch.mockReset();
    loguear("cliente", "cliente1");
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
    useSolicitudesStore.setState({ solicitudes: [], loading: false, motivosCancelacion: null });
  });

  it("cancela una solicitud publicada y la quita de la lista cuando el backend responde 204", async () => {
    mockApi([solicitudPublicadaSinAsignar], (path, o) =>
      o?.method === "PATCH" && path.endsWith("/cancelar") ? null : undefined
    );
    useSolicitudesStore.setState({ solicitudes: [solicitudPublicadaSinAsignar] });

    renderDashboard();

    fireEvent.click(await screen.findByRole("button", { name: /cancelar solicitud/i }));
    fireEvent.click(await screen.findByRole("radio", { name: /ya no necesito el servicio/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar cancelación/i }));

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        `/solicitudes/${solicitudPublicadaSinAsignar.id}/cancelar`,
        expect.objectContaining({ method: "PATCH" })
      );
    });
    await waitFor(() => {
      expect(useSolicitudesStore.getState().solicitudes).toHaveLength(0);
    });
  });

  it("muestra el botón Cancelar también en ejecucion (con aviso de dinero)", async () => {
    const enEjecucion: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-ejec-1",
      estado: "ejecucion",
      trabajadorAsignado: "trabajador1",
    };
    mockApi([enEjecucion]);
    useSolicitudesStore.setState({ solicitudes: [enEjecucion] });

    renderDashboard();

    fireEvent.click(await screen.findByRole("button", { name: /cancelar solicitud/i }));
    expect(await screen.findByText(/no hay reembolso\s+automático/i)).toBeInTheDocument();
  });

  it("reemplaza la solicitud cuando el backend responde 200 con estado cancelado", async () => {
    const enEjecucion: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-ejec-2",
      estado: "ejecucion",
      trabajadorAsignado: "trabajador1",
    };
    const cancelada: Solicitud = {
      ...enEjecucion,
      estado: "cancelado",
      canceladaRol: "cliente",
      canceladaPor: "cliente1",
      motivoCancelacion: "ya_no_necesito",
    };
    mockApi([enEjecucion], (path, o) =>
      o?.method === "PATCH" && path.endsWith("/cancelar") ? cancelada : undefined
    );
    useSolicitudesStore.setState({ solicitudes: [enEjecucion] });

    renderDashboard();

    fireEvent.click(await screen.findByRole("button", { name: /cancelar solicitud/i }));
    fireEvent.click(await screen.findByRole("radio", { name: /ya no necesito el servicio/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar cancelación/i }));

    await waitFor(() => {
      expect(useSolicitudesStore.getState().solicitudes[0].estado).toBe("cancelado");
    });
  });

  it("una solicitud cancelada es de solo lectura: muestra motivo y no ofrece Cancelar", async () => {
    const cancelada: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-canc-1",
      estado: "cancelado",
      canceladaRol: "cliente",
      canceladaPor: "cliente1",
      motivoCancelacion: "ya_no_necesito",
    };
    mockApi([cancelada]);
    useSolicitudesStore.setState({ solicitudes: [cancelada] });

    renderDashboard();

    expect(await screen.findByTestId("datos-cancelacion")).toHaveTextContent(/el cliente/i);
    await waitFor(() =>
      expect(screen.getByTestId("datos-cancelacion")).toHaveTextContent(
        /ya no necesito el servicio/i
      )
    );
    expect(screen.queryByRole("button", { name: /cancelar solicitud/i })).not.toBeInTheDocument();
  });

  it("no muestra Cancelar en revision", async () => {
    const enRevision: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-rev-1",
      estado: "revision",
      trabajadorAsignado: "trabajador1",
    };
    mockApi([enRevision]);
    useSolicitudesStore.setState({ solicitudes: [enRevision] });

    renderDashboard();

    await screen.findAllByText(enRevision.descripcion);
    expect(screen.queryByRole("button", { name: /cancelar solicitud/i })).not.toBeInTheDocument();
  });
});

describe("Dashboard - abandonar trabajo (trabajador asignado)", () => {
  const enEjecucion: Solicitud = {
    ...solicitudPublicadaSinAsignar,
    id: "sol-aband-1",
    estado: "ejecucion",
    trabajadorAsignado: "trabajador1",
  };

  beforeEach(() => {
    mockedApiFetch.mockReset();
    loguear("trabajador", "trabajador1");
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
    useSolicitudesStore.setState({ solicitudes: [], loading: false, motivosCancelacion: null });
  });

  it("muestra Abandonar trabajo en ejecucion y llama a /abandonar", async () => {
    const republicada: Solicitud = { ...enEjecucion, estado: "publicado", trabajadorAsignado: undefined };
    mockApi([enEjecucion], (path, o) =>
      o?.method === "PATCH" && path.endsWith("/abandonar") ? republicada : undefined
    );
    useSolicitudesStore.setState({ solicitudes: [enEjecucion] });

    renderDashboard();

    fireEvent.click(await screen.findByRole("button", { name: /abandonar trabajo/i }));
    expect(await screen.findByText(/vuelve a publicarse/i)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("radio", { name: /no tengo disponibilidad/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmar abandono/i }));

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        `/solicitudes/${enEjecucion.id}/abandonar`,
        expect.objectContaining({
          method: "PATCH",
          body: { motivo: "sin_disponibilidad", detalle: undefined },
        })
      );
    });
  });

  it("no muestra Abandonar trabajo en corrigiendo", async () => {
    const corrigiendo: Solicitud = { ...enEjecucion, id: "sol-corr", estado: "corrigiendo" };
    mockApi([corrigiendo]);
    useSolicitudesStore.setState({ solicitudes: [corrigiendo] });

    renderDashboard();

    await screen.findAllByText(corrigiendo.descripcion);
    expect(screen.queryByRole("button", { name: /abandonar trabajo/i })).not.toBeInTheDocument();
  });

  it("una solicitud cancelada ajena no aparece en el feed del trabajador", async () => {
    const ajena: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-ajena",
      descripcion: "Trabajo ajeno cancelado",
      estado: "cancelado",
      trabajadorAsignado: "otro",
    };
    mockApi([ajena]);
    useSolicitudesStore.setState({ solicitudes: [ajena] });

    renderDashboard();

    await waitFor(() => expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes", expect.anything()));
    expect(screen.queryByText("Trabajo ajeno cancelado")).not.toBeInTheDocument();
  });
});

describe("Dashboard - edición de solicitudes (cliente)", () => {
  const borrador: Solicitud = {
    ...solicitudPublicadaSinAsignar,
    id: "sol-borrador-1",
    estado: "borrador",
  };
  const oferta = {
    id: "of-1",
    solicitudId: "sol-publicada-1",
    trabajadorUsername: "trabajador1",
    estado: "pendiente",
  } as unknown as NonNullable<Solicitud["ofertas"]>[number];

  beforeEach(() => {
    mockedApiFetch.mockReset();
    loguear("cliente", "cliente1");
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
    useSolicitudesStore.setState({ solicitudes: [], loading: false, motivosCancelacion: null });
  });

  it("muestra Actualizar en borrador y en publicado sin ofertas", async () => {
    mockApi([borrador, solicitudPublicadaSinAsignar]);
    renderDashboard();
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^actualizar$/i })).toHaveLength(2)
    );
  });

  it("oculta Actualizar en publicado con ofertas y en ejecucion", async () => {
    const conOfertas = { ...solicitudPublicadaSinAsignar, ofertas: [oferta] };
    const ejec: Solicitud = {
      ...solicitudPublicadaSinAsignar,
      id: "sol-ejec-x",
      estado: "ejecucion",
      trabajadorAsignado: "trabajador1",
    };
    mockApi([conOfertas, ejec]);
    renderDashboard();
    await screen.findAllByRole("button", { name: /ver más información/i });
    expect(screen.queryByRole("button", { name: /^actualizar$/i })).toBeNull();
  });

  it("tras editar, Nueva solicitud abre un formulario vacío (crear, no editar)", async () => {
    mockApi([borrador]);
    renderDashboard();

    fireEvent.click(await screen.findByRole("button", { name: /^actualizar$/i }));
    expect(await screen.findByText("Editar solicitud")).toBeInTheDocument();
    expect(screen.getByLabelText("Descripción *")).toHaveValue(borrador.descripcion);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Editar solicitud")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /nueva solicitud/i }));
    expect(await screen.findByText("Nueva solicitud", { selector: "h2" })).toBeInTheDocument();
    expect(screen.getByLabelText("Descripción *")).toHaveValue("");
  });
});

describe("Dashboard - trabajador: disponibles e historial de solo lectura", () => {
  const base = solicitudPublicadaSinAsignar;
  const ofertaPropia = (solicitudId: string, estado: string) =>
    ({
      id: `of-${solicitudId}`,
      solicitudId,
      trabajadorUsername: "trabajador1",
      estado,
    }) as unknown as NonNullable<Solicitud["ofertas"]>[number];

  const disponible: Solicitud = { ...base, id: "s-disp", descripcion: "Trabajo disponible" };
  const conOfertaPendiente: Solicitud = {
    ...base,
    id: "s-pend",
    descripcion: "Ya ofertada pendiente",
    ofertas: [ofertaPropia("s-pend", "pendiente")],
  };
  const historialFinalizado: Solicitud = {
    ...base,
    id: "s-hist",
    descripcion: "Ofertada y rechazada",
    estado: "finalizado",
    trabajadorAsignado: "otro",
    ofertas: [ofertaPropia("s-hist", "rechazada")],
  };

  beforeEach(() => {
    mockedApiFetch.mockReset();
    loguear("trabajador", "trabajador1");
    useNotificacionesStore.setState({ items: [], noLeidas: 0 });
    useSolicitudesStore.setState({ solicitudes: [], loading: false, motivosCancelacion: null });
    mockApi([disponible, conOfertaPendiente, historialFinalizado]);
  });

  it("disponibles excluye las ya ofertadas y las de historial, sin duplicar", async () => {
    renderDashboard();
    expect(await screen.findByText("Trabajo disponible", { selector: "p" })).toBeInTheDocument();
    expect(screen.queryByText("Ya ofertada pendiente", { selector: "p" })).toBeNull();
    expect(screen.queryByText("Ofertada y rechazada", { selector: "p" })).toBeNull();
  });

  it("la pestaña Historial muestra solo lectura, sin acciones ni abandonar", async () => {
    renderDashboard();
    await screen.findByText("Trabajo disponible", { selector: "p" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /historial de ofertas/i }));
    fireEvent.click(screen.getByRole("tab", { name: /historial de ofertas/i }));

    expect(await screen.findByText("Ofertada y rechazada", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Ya ofertada pendiente", { selector: "p" })).toBeInTheDocument();
    expect(screen.queryByText("Trabajo disponible", { selector: "p" })).toBeNull();
    expect(screen.queryByRole("button", { name: /abandonar|subir evidencias|ver carnet/i })).toBeNull();
  });
});
