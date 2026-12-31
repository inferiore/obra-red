import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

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
import AdminSolicitudDetail from "@/pages/AdminSolicitudDetail";
import { useAuthStore } from "@/store/authStore";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import { useOfertasStore } from "@/store/ofertasStore";
import { useMensajesStore } from "@/store/mensajesStore";
import type { Solicitud } from "@/types/solicitud";

const mockedApiFetch = vi.mocked(apiFetch);

const solicitudEnDisputa: Solicitud = {
  id: "sol-1",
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

let pagoRespuesta: unknown = null;

const renderDetalle = () =>
  render(
    <MemoryRouter initialEntries={["/admin/solicitudes/sol-1"]}>
      <Routes>
        <Route path="/admin/solicitudes/:id" element={<AdminSolicitudDetail />} />
      </Routes>
    </MemoryRouter>
  );

describe("AdminSolicitudDetail", () => {
  beforeEach(() => {
    pagoRespuesta = {
      id: "pago-1",
      estado: "retenido",
      metodo: "boton",
      monto: 189000,
      montoBase: 180000,
      tarifaServicio: 9000,
    };
    mockedApiFetch.mockReset();
    mockedApiFetch.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (options?.method === "PATCH" && path === "/solicitudes/sol-1/resolver-disputa") {
        return { ...solicitudEnDisputa, estado: "ejecucion" };
      }
      if (path === "/pagos/admin/por-solicitud/sol-1") return pagoRespuesta;
      if (path === "/solicitudes/sol-1") return solicitudEnDisputa;
      if (path.startsWith("/ofertas")) return [];
      if (path === "/solicitudes/sol-1/mensajes") return [];
      if (path === "/mensajes/conversaciones") return [];
      return {};
    });

    useAuthStore.setState({
      user: { username: "admin1", name: "Admin Uno", role: "admin" },
      token: "fake-token",
    });
    useSolicitudesStore.setState({ solicitudes: [solicitudEnDisputa], loading: false });
    useOfertasStore.setState({ bySolicitud: {} });
    useMensajesStore.setState({ bySolicitud: {}, conversaciones: [] });
  });

  it("muestra el desglose del pago (precio base, tarifa y total)", async () => {
    renderDetalle();
    const caja = await screen.findByTestId("pago-desglose");
    expect(caja).toHaveTextContent(/Precio base.*180\.000/);
    expect(caja).toHaveTextContent(/Tarifa de servicio.*9\.000/);
    expect(caja).toHaveTextContent(/Total.*189\.000/);
  });

  it("muestra el resultado de la conciliación si el pago está conciliado", async () => {
    pagoRespuesta = {
      id: "pago-1",
      estado: "conciliado",
      metodo: "boton",
      monto: 189000,
      montoBase: 180000,
      tarifaServicio: 9000,
      resultadoConciliacion: "reembolso_total",
      conciliadoPor: "admin",
      conciliadoEn: "2026-12-30T10:00:00.000Z",
      montoDevueltoCliente: 189000,
      montoPagadoTrabajador: 0,
      montoRetenidoObraRed: 0,
      referenciaConciliacion: "REF-77",
      notaConciliacion: "Devuelto desde Bold",
    };
    renderDetalle();
    const caja = await screen.findByTestId("pago-conciliacion");
    expect(caja).toHaveTextContent("Reembolso total al cliente");
    expect(caja).toHaveTextContent("REF-77");
    expect(caja).toHaveTextContent("Devuelto desde Bold");
    expect(caja).toHaveTextContent("admin");
  });

  it("muestra 'Sin pago registrado' cuando no hay pago", async () => {
    pagoRespuesta = null;
    renderDetalle();
    expect(await screen.findByText("Sin pago registrado")).toBeInTheDocument();
  });

  it("muestra las acciones de resolver disputa cuando la solicitud está en disputa", async () => {
    renderDetalle();

    expect(await screen.findByRole("button", { name: /reanudar trabajo/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pagar 100% al trabajador/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /devolver 100% al cliente/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dividir 50\/50/i })).toBeInTheDocument();
  });

  it("llama a resolverDisputa con 'reanudar' al hacer clic en 'Reanudar trabajo'", async () => {
    renderDetalle();

    const boton = await screen.findByRole("button", { name: /reanudar trabajo/i });
    fireEvent.click(boton);

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/resolver-disputa",
        expect.objectContaining({
          method: "PATCH",
          body: { resolucion: "reanudar" },
        })
      );
    });
  });

  it("llama a resolverDisputa con 'trabajador' al hacer clic en 'Pagar 100% al trabajador'", async () => {
    renderDetalle();

    const boton = await screen.findByRole("button", { name: /pagar 100% al trabajador/i });
    fireEvent.click(boton);

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/resolver-disputa",
        expect.objectContaining({
          method: "PATCH",
          body: { resolucion: "trabajador" },
        })
      );
    });
  });

  it("llama a resolverDisputa con 'cliente' al hacer clic en 'Devolver 100% al cliente'", async () => {
    renderDetalle();

    const boton = await screen.findByRole("button", { name: /devolver 100% al cliente/i });
    fireEvent.click(boton);

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/resolver-disputa",
        expect.objectContaining({
          method: "PATCH",
          body: { resolucion: "cliente" },
        })
      );
    });
  });

  it("llama a resolverDisputa con 'mitad' al hacer clic en 'Dividir 50/50'", async () => {
    renderDetalle();

    const boton = await screen.findByRole("button", { name: /dividir 50\/50/i });
    fireEvent.click(boton);

    await waitFor(() => {
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/resolver-disputa",
        expect.objectContaining({
          method: "PATCH",
          body: { resolucion: "mitad" },
        })
      );
    });
  });

  it("no muestra las acciones de resolver disputa fuera del estado disputa", async () => {
    const enEjecucion = { ...solicitudEnDisputa, estado: "ejecucion" as const };
    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path === "/solicitudes/sol-1") return enEjecucion;
      if (path.startsWith("/ofertas")) return [];
      if (path === "/solicitudes/sol-1/mensajes") return [];
      if (path === "/mensajes/conversaciones") return [];
      return {};
    });
    useSolicitudesStore.setState({ solicitudes: [enEjecucion], loading: false });

    renderDetalle();

    await screen.findByText("Reparar tubería con fuga");
    expect(screen.queryByRole("button", { name: /reanudar trabajo/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pagar 100% al trabajador/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /devolver 100% al cliente/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dividir 50\/50/i })).not.toBeInTheDocument();
  });

  it("muestra la card de Chat con el botón 'Ver conversación'", async () => {
    renderDetalle();

    await screen.findByText("Reparar tubería con fuga");
    expect(screen.getByText("Chat")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ver conversación/i })).toBeInTheDocument();
  });

  it("abre ChatSolicitudDialog al hacer clic en 'Ver conversación'", async () => {
    renderDetalle();

    const boton = await screen.findByRole("button", { name: /ver conversación/i });
    fireEvent.click(boton);

    expect(await screen.findByText("Aún no hay mensajes en esta conversación.")).toBeInTheDocument();
  });

  it.each([
    ["publicado", { ...solicitudEnDisputa, estado: "publicado" as const }],
    ["disputa", solicitudEnDisputa],
  ])("muestra el botón 'Ver conversación' sin importar el estado (%s)", async (_estado, solicitud) => {
    mockedApiFetch.mockImplementation(async (path: string) => {
      if (path === "/solicitudes/sol-1") return solicitud;
      if (path.startsWith("/ofertas")) return [];
      if (path === "/solicitudes/sol-1/mensajes") return [];
      if (path === "/mensajes/conversaciones") return [];
      return {};
    });
    useSolicitudesStore.setState({ solicitudes: [solicitud], loading: false });

    renderDetalle();

    expect(await screen.findByRole("button", { name: /ver conversación/i })).toBeInTheDocument();
  });

  describe("cancelación", () => {
    const MOTIVOS = {
      cliente: [{ codigo: "otro", texto: "Otro (texto libre)" }],
      trabajador: [{ codigo: "otro", texto: "Otro (texto libre)" }],
      admin: [
        { codigo: "problema_de_pago", texto: "Problema con el pago" },
        { codigo: "otro", texto: "Otro (texto libre)" },
      ],
    };

    const montar = (solicitud: Solicitud, ofertas: unknown[] = []) => {
      mockedApiFetch.mockImplementation(async (path: string, options?: { method?: string }) => {
        if (options?.method === "PATCH" && path === "/solicitudes/sol-1/cancelar") {
          return { ...solicitud, estado: "cancelado", canceladaRol: "admin" };
        }
        if (path === "/solicitudes/motivos-cancelacion") return MOTIVOS;
        if (path === "/pagos/admin/por-solicitud/sol-1") return pagoRespuesta;
        if (path === "/solicitudes/sol-1") return solicitud;
        if (path.startsWith("/ofertas")) return ofertas;
        if (path.startsWith("/files")) return [];
        if (path === "/solicitudes/sol-1/mensajes") return [];
        return {};
      });
      useSolicitudesStore.setState({
        solicitudes: [solicitud],
        loading: false,
        motivosCancelacion: null,
      });
    };

    it("ofrece Cancelar en ejecucion y envía el motivo del admin", async () => {
      const enEjecucion = { ...solicitudEnDisputa, estado: "ejecucion" as const };
      montar(enEjecucion);
      renderDetalle();

      fireEvent.click(await screen.findByRole("button", { name: /^cancelar solicitud$/i }));
      fireEvent.click(await screen.findByRole("radio", { name: /problema con el pago/i }));
      fireEvent.click(screen.getByRole("button", { name: /confirmar cancelación/i }));

      await waitFor(() => {
        expect(mockedApiFetch).toHaveBeenCalledWith(
          "/solicitudes/sol-1/cancelar",
          expect.objectContaining({
            method: "PATCH",
            body: { motivo: "problema_de_pago", detalle: undefined },
          })
        );
      });
      await waitFor(() => {
        expect(screen.getByTestId("datos-cancelacion")).toBeInTheDocument();
      });
    });

    it("exige texto cuando el motivo es 'otro'", async () => {
      montar({ ...solicitudEnDisputa, estado: "ejecucion" });
      renderDetalle();

      fireEvent.click(await screen.findByRole("button", { name: /^cancelar solicitud$/i }));
      fireEvent.click(await screen.findByRole("radio", { name: /otro/i }));
      expect(screen.getByRole("button", { name: /confirmar cancelación/i })).toBeDisabled();

      fireEvent.change(screen.getByLabelText(/obligatorio/i), { target: { value: "Fraude" } });
      expect(screen.getByRole("button", { name: /confirmar cancelación/i })).not.toBeDisabled();
    });

    it.each(["disputa", "finalizado", "cancelado"] as const)(
      "oculta Cancelar en %s",
      async (estado) => {
        montar({ ...solicitudEnDisputa, estado });
        renderDetalle();

        await screen.findByText("Reparar tubería con fuga");
        expect(screen.queryByRole("button", { name: /^cancelar solicitud$/i })).not.toBeInTheDocument();
      }
    );

    it("muestra el estado del pago y los intentos abandonados con su motivo", async () => {
      const ofertaAbandonada = {
        id: "of-ab",
        solicitudId: "sol-1",
        trabajadorUsername: "trabajador1",
        nombre: "Juan",
        fotoUrl: "",
        calificacion: 4,
        trabajosCompletados: 1,
        verificado: false,
        precio: 100000,
        tarifaServicioPorcentaje: 0,
        tarifaServicio: 0,
        totalCliente: 100000,
        tiempoEstimadoDias: 1,
        fechaInicio: null,
        mensaje: "hola",
        estado: "abandonada",
        motivoAbandono: "otro",
        motivoAbandonoDetalle: "Se me dañó el carro",
        createdAt: "2026-09-02T00:00:00.000Z",
      };
      montar({ ...solicitudEnDisputa, estado: "publicado" }, [ofertaAbandonada]);
      renderDetalle();

      expect(await screen.findByTestId("pago-estado")).toHaveTextContent("retenido");
      expect(await screen.findByText("Intento anterior abandonado")).toBeInTheDocument();
      expect(screen.getByText(/se me dañó el carro/i)).toBeInTheDocument();
    });
  });
});
