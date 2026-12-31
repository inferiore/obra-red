import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/apiClient", () => ({
  apiFetch: vi.fn(),
}));

vi.mock("@/store/authStore", () => ({
  useAuthStore: { getState: () => ({ token: "fake-token" }) },
}));

import { apiFetch } from "@/lib/apiClient";
import { useSolicitudesStore } from "@/store/solicitudesStore";
import type { Solicitud } from "@/types/solicitud";

const mockedApiFetch = vi.mocked(apiFetch);

const crearSolicitud = (overrides: Partial<Solicitud> = {}): Solicitud => ({
  id: "sol-1",
  clienteUsername: "cliente1",
  clienteNombre: "Cliente Uno",
  tipo: "plomeria",
  descripcion: "Reparar tubería",
  presupuesto: 150000,
  ubicacion: "Bogotá",
  estado: "disputa",
  correcciones: [],
  correccionesCount: 1,
  createdAt: "2026-09-01T00:00:00.000Z",
  ...overrides,
});

describe("solicitudesStore", () => {
  beforeEach(() => {
    mockedApiFetch.mockReset();
    useSolicitudesStore.setState({ solicitudes: [], loading: false });
  });

  describe("refrescarEnSilencio", () => {
    it("recarga la lista sin activar loading", async () => {
      const nueva = crearSolicitud({ id: "sol-9", estado: "revision" });
      mockedApiFetch.mockResolvedValue([nueva]);
      const p = useSolicitudesStore.getState().refrescarEnSilencio();
      expect(useSolicitudesStore.getState().loading).toBe(false);
      await p;
      expect(useSolicitudesStore.getState().solicitudes).toEqual([nueva]);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    });

    it("coalesce llamadas simultáneas: una en curso + una de seguimiento", async () => {
      mockedApiFetch.mockResolvedValue([]);
      const store = useSolicitudesStore.getState();
      await Promise.all([store.refrescarEnSilencio(), store.refrescarEnSilencio(), store.refrescarEnSilencio()]);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    });

    it("ignora errores sin tocar la lista", async () => {
      useSolicitudesStore.setState({ solicitudes: [crearSolicitud()] });
      mockedApiFetch.mockRejectedValue(new Error("red"));
      await useSolicitudesStore.getState().refrescarEnSilencio();
      expect(useSolicitudesStore.getState().solicitudes).toHaveLength(1);
    });
  });

  describe("actualizar", () => {
    it("envía solo tipo/descripcion/presupuesto/ubicacion (sin id ni estado) y conserva las ofertas embebidas", async () => {
      const previa = crearSolicitud({ id: "sol-1", estado: "borrador", ofertas: [] });
      useSolicitudesStore.setState({ solicitudes: [previa] });
      mockedApiFetch.mockResolvedValueOnce(
        crearSolicitud({ id: "sol-1", estado: "borrador", descripcion: "Nueva" })
      );

      await useSolicitudesStore.getState().actualizar({
        id: "sol-1",
        tipo: "plomeria",
        descripcion: "Nueva",
        presupuesto: 100000,
        ubicacion: "Bogotá",
        estado: "publicado",
      } as never);

      expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes/sol-1", {
        method: "PATCH",
        body: {
          tipo: "plomeria",
          descripcion: "Nueva",
          presupuesto: 100000,
          ubicacion: "Bogotá",
        },
        token: "fake-token",
      });
      const guardada = useSolicitudesStore.getState().solicitudes[0];
      expect(guardada.descripcion).toBe("Nueva");
      expect(guardada.ofertas).toEqual([]);
    });
  });

  describe("fetchOne", () => {
    it("agrega la solicitud al store cuando no existe una entrada previa con ese id (navegación directa)", async () => {
      const solicitud = crearSolicitud();
      mockedApiFetch.mockResolvedValueOnce(solicitud);

      const resultado = await useSolicitudesStore.getState().fetchOne("sol-1");

      expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes/sol-1", {
        token: "fake-token",
      });
      expect(resultado).toEqual(solicitud);
      expect(
        useSolicitudesStore.getState().solicitudes.find((s) => s.id === "sol-1")
      ).toEqual(solicitud);
    });

    it("reemplaza la entrada existente cuando ya hay una solicitud con ese id en el store", async () => {
      useSolicitudesStore.setState({
        solicitudes: [crearSolicitud(), crearSolicitud({ id: "sol-2" })],
      });
      const actualizada = crearSolicitud({ estado: "ejecucion" });
      mockedApiFetch.mockResolvedValueOnce(actualizada);

      await useSolicitudesStore.getState().fetchOne("sol-1");

      const { solicitudes } = useSolicitudesStore.getState();
      expect(solicitudes).toHaveLength(2);
      expect(solicitudes.find((s) => s.id === "sol-1")).toEqual(actualizada);
      expect(solicitudes.find((s) => s.id === "sol-2")?.estado).toBe("disputa");
    });
  });

  describe("subirEvidenciaDisputa", () => {
    it("hace PATCH a /solicitudes/:id/evidencia-disputa sin body (las fotos ya se subieron por separado vía /files) y refresca la solicitud en el store", async () => {
      useSolicitudesStore.setState({
        solicitudes: [crearSolicitud(), crearSolicitud({ id: "sol-2" })],
      });
      const actualizada = crearSolicitud({ estado: "disputa" });
      mockedApiFetch.mockResolvedValueOnce(actualizada);

      await useSolicitudesStore.getState().subirEvidenciaDisputa("sol-1");

      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/evidencia-disputa",
        {
          method: "PATCH",
          token: "fake-token",
        }
      );

      const { solicitudes } = useSolicitudesStore.getState();
      expect(solicitudes.find((s) => s.id === "sol-1")).toEqual(actualizada);
      // No debe tocar otras solicitudes del store.
      expect(solicitudes.find((s) => s.id === "sol-2")?.estado).toBe("disputa");
    });

    it("propaga el error si el PATCH falla, sin modificar el store", async () => {
      const original = crearSolicitud();
      useSolicitudesStore.setState({ solicitudes: [original] });
      mockedApiFetch.mockRejectedValueOnce(new Error("forbidden"));

      await expect(
        useSolicitudesStore.getState().subirEvidenciaDisputa("sol-1")
      ).rejects.toThrow("forbidden");

      expect(useSolicitudesStore.getState().solicitudes[0]).toEqual(original);
    });
  });

  describe("resolverDisputa", () => {
    it("hace PATCH a /solicitudes/:id/resolver-disputa con la resolución elegida y refresca el store", async () => {
      useSolicitudesStore.setState({
        solicitudes: [crearSolicitud(), crearSolicitud({ id: "sol-2" })],
      });
      const actualizada = crearSolicitud({ estado: "ejecucion" });
      mockedApiFetch.mockResolvedValueOnce(actualizada);

      const resultado = await useSolicitudesStore
        .getState()
        .resolverDisputa("sol-1", "reanudar");

      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/solicitudes/sol-1/resolver-disputa",
        {
          method: "PATCH",
          body: { resolucion: "reanudar" },
          token: "fake-token",
        }
      );
      expect(resultado).toEqual(actualizada);

      const { solicitudes } = useSolicitudesStore.getState();
      expect(solicitudes.find((s) => s.id === "sol-1")).toEqual(actualizada);
      // No debe tocar otras solicitudes del store.
      expect(solicitudes.find((s) => s.id === "sol-2")?.estado).toBe("disputa");
    });

    it.each(["trabajador", "cliente", "mitad"] as const)(
      "hace PATCH con resolucion: '%s' para las resoluciones de reparto de pago",
      async (resolucion) => {
        useSolicitudesStore.setState({ solicitudes: [crearSolicitud()] });
        const actualizada = crearSolicitud({
          estado: "finalizado",
          resolucionDisputa: resolucion,
        });
        mockedApiFetch.mockResolvedValueOnce(actualizada);

        const resultado = await useSolicitudesStore
          .getState()
          .resolverDisputa("sol-1", resolucion);

        expect(mockedApiFetch).toHaveBeenCalledWith(
          "/solicitudes/sol-1/resolver-disputa",
          {
            method: "PATCH",
            body: { resolucion },
            token: "fake-token",
          }
        );
        expect(resultado).toEqual(actualizada);
      }
    );

    it("propaga el error si el PATCH falla, sin modificar el store", async () => {
      useSolicitudesStore.setState({ solicitudes: [crearSolicitud()] });
      mockedApiFetch.mockRejectedValueOnce(new Error("solo se puede resolver desde disputa"));

      await expect(
        useSolicitudesStore.getState().resolverDisputa("sol-1", "trabajador")
      ).rejects.toThrow("solo se puede resolver desde disputa");

      expect(useSolicitudesStore.getState().solicitudes[0].estado).toBe("disputa");
    });
  });

  describe("adjuntarFotos", () => {
    it("hace POST a /files con un FormData y devuelve las rutas subidas (no un void descartado)", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        path: ["/uploads/a.jpg", "/uploads/b.jpg"],
      });
      const file = new File(["contenido"], "a.jpg", { type: "image/jpeg" });

      const resultado = await useSolicitudesStore
        .getState()
        .adjuntarFotos("sol-1", "solicitud", [file]);

      expect(resultado).toEqual(["/uploads/a.jpg", "/uploads/b.jpg"]);
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/files",
        expect.objectContaining({
          method: "POST",
          body: expect.any(FormData),
          token: "fake-token",
        })
      );
      const body = mockedApiFetch.mock.calls[0][1]?.body as FormData;
      expect(body.get("objectId")).toBe("sol-1");
      expect(body.get("object")).toBe("solicitud");
      expect(body.getAll("files")).toHaveLength(1);
    });
  });

  describe("fetchArchivosPorObjeto", () => {
    it("hace GET a /files con el object y objectId dados (genérico para correccion/evidencia-*/solicitud)", async () => {
      const archivos = [
        { id: "f1", name: "a.jpg", path: "/uploads/a.jpg", object: "evidencia-antes", objectId: "sol-1" },
      ];
      mockedApiFetch.mockResolvedValueOnce(archivos);

      const resultado = await useSolicitudesStore
        .getState()
        .fetchArchivosPorObjeto("sol-1", "evidencia-antes");

      expect(resultado).toEqual(archivos);
      expect(mockedApiFetch).toHaveBeenCalledWith(
        "/files?object=evidencia-antes&objectId=sol-1",
        { token: "fake-token" }
      );
    });
  });

  describe("cancelar", () => {
    it("204 (sin cuerpo): quita la solicitud de la lista y devuelve null", async () => {
      useSolicitudesStore.setState({
        solicitudes: [crearSolicitud({ estado: "publicado" }), crearSolicitud({ id: "sol-2" })],
      });
      mockedApiFetch.mockResolvedValueOnce(undefined);

      const r = await useSolicitudesStore.getState().cancelar("sol-1", "ya_no_necesito", "texto");

      expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes/sol-1/cancelar", {
        method: "PATCH",
        body: { motivo: "ya_no_necesito", detalle: "texto" },
        token: "fake-token",
      });
      expect(r).toBeNull();
      expect(useSolicitudesStore.getState().solicitudes.map((s) => s.id)).toEqual(["sol-2"]);
    });

    it("200 con la Solicitud: la reemplaza y la devuelve", async () => {
      useSolicitudesStore.setState({ solicitudes: [crearSolicitud({ estado: "ejecucion" })] });
      const cancelada = crearSolicitud({ estado: "cancelado", canceladaRol: "cliente" });
      mockedApiFetch.mockResolvedValueOnce(cancelada);

      const r = await useSolicitudesStore.getState().cancelar("sol-1", "ya_no_necesito");

      expect(r).toEqual(cancelada);
      expect(useSolicitudesStore.getState().solicitudes).toEqual([cancelada]);
    });

    it("propaga el error y no toca la lista", async () => {
      useSolicitudesStore.setState({ solicitudes: [crearSolicitud()] });
      mockedApiFetch.mockRejectedValueOnce(new Error("409"));

      await expect(
        useSolicitudesStore.getState().cancelar("sol-1", "ya_no_necesito")
      ).rejects.toThrow("409");
      expect(useSolicitudesStore.getState().solicitudes).toHaveLength(1);
    });
  });

  describe("abandonar", () => {
    it("reemplaza la solicitud por la devuelta (ya en publicado)", async () => {
      useSolicitudesStore.setState({
        solicitudes: [crearSolicitud({ estado: "ejecucion", trabajadorAsignado: "t1" })],
      });
      const republicada = crearSolicitud({ estado: "publicado" });
      mockedApiFetch.mockResolvedValueOnce(republicada);

      await useSolicitudesStore.getState().abandonar("sol-1", "sin_disponibilidad");

      expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes/sol-1/abandonar", {
        method: "PATCH",
        body: { motivo: "sin_disponibilidad", detalle: undefined },
        token: "fake-token",
      });
      expect(useSolicitudesStore.getState().solicitudes).toEqual([republicada]);
    });
  });

  describe("fetchMotivosCancelacion", () => {
    it("pide la lista una sola vez y la cachea", async () => {
      useSolicitudesStore.setState({ motivosCancelacion: null });
      const motivos = {
        cliente: [{ codigo: "otro", texto: "Otro" }],
        trabajador: [],
        admin: [],
      };
      mockedApiFetch.mockResolvedValueOnce(motivos);

      await useSolicitudesStore.getState().fetchMotivosCancelacion();
      const segunda = await useSolicitudesStore.getState().fetchMotivosCancelacion();

      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith("/solicitudes/motivos-cancelacion", {
        token: "fake-token",
      });
      expect(segunda).toEqual(motivos);
    });
  });
});
