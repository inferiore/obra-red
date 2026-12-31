import { create } from "zustand";
import { apiFetch } from "@/lib/apiClient";
import type {
  MotivosCancelacionPorRol,
  Solicitud,
  SolicitudEstado,
} from "@/types/solicitud";
import { useAuthStore } from "@/store/authStore";

// Forma de lo que devuelve GET /files?object=&objectId= — ver
// server/src/files/files.entity.ts (fila persistida por POST /files, no un
// string suelto: trae `path` relativo a /uploads además del `name` original).
export interface ArchivoAdjunto {
  id: string;
  name: string;
  path: string;
  object: string;
  objectId: string;
}

export interface ActualizarSolicitudInput {
  id: string;
  tipo?: Solicitud["tipo"];
  descripcion?: string;
  presupuesto?: number;
  ubicacion?: string;
}

interface SolicitudesState {
  solicitudes: Solicitud[];
  loading: boolean;
  motivosCancelacion: MotivosCancelacionPorRol | null;
  fetchAll: () => Promise<void>;
  // Recarga la lista sin activar `loading` (eventos en tiempo real). Coalesce:
  // si ya hay una lectura en curso, encadena una sola más al terminar.
  refrescarEnSilencio: () => Promise<void>;
  fetchOne: (id: string) => Promise<Solicitud>;
  porUsuario: (username: string) => Solicitud[];
  crear: (
    data: Omit<
      Solicitud,
      | "id"
      | "createdAt"
      | "estado"
      | "clienteUsername"
      | "clienteNombre"
      | "correcciones"
      | "correccionesCount"
    > & {
      estado?: SolicitudEstado;
    }
  ) => Promise<Solicitud | null>;
  publicar: (id: string) => Promise<void>;
  aprobar: (id: string) => Promise<void>;
  eliminar: (id: string) => Promise<void>;
  // Devuelve la solicitud en estado `cancelado` (200) o null si el backend la
  // eliminó (204: borrado físico o soft delete) y se quitó de la lista.
  cancelar: (id: string, motivo: string, detalle?: string) => Promise<Solicitud | null>;
  // El trabajador asignado la abandona: vuelve a `publicado`.
  abandonar: (id: string, motivo: string, detalle?: string) => Promise<Solicitud>;
  fetchMotivosCancelacion: () => Promise<MotivosCancelacionPorRol>;
  // PATCH /solicitudes/:id: solo los 4 campos editables (el id va en la URL).
  // `estado` no se envía: publicar es `publicar(id)`.
  actualizar?: (data: ActualizarSolicitudInput) => Promise<Solicitud | null>;
  subirEvidencias: (id: string, data: { nota?: string }) => Promise<Solicitud>;
  subirEvidenciaDisputa: (id: string) => Promise<void>;
  solicitarCorreccion: (id: string, comentario: string) => Promise<Solicitud>;
  abrirDisputa: (id: string, comentario: string) => Promise<Solicitud>;
  resolverDisputa: (
    id: string,
    resolucion: "reanudar" | "trabajador" | "cliente" | "mitad"
  ) => Promise<Solicitud>;
  adjuntarFotos: (
    objectId: string,
    object: string,
    file: File[]
  ) => Promise<string[]>;
  fetchArchivosPorObjeto: (
    objectId: string,
    object: string
  ) => Promise<ArchivoAdjunto[]>;
  fetchCodigoVerificacion: (
    solicitudId: string
  ) => Promise<{ codigo: string; documentoFallback?: string }>;
}

const authToken = () => useAuthStore.getState().token;

// /cancelar y /abandonar no devuelven `ofertas` (ni reflejan la oferta
// abandonada): se recarga la lista sin activar `loading` para no parpadear.
const refrescarEnSegundoPlano = (
  set: (partial: Partial<SolicitudesState>) => void
) => {
  Promise.resolve()
    .then(() => apiFetch<Solicitud[]>("/solicitudes", { token: authToken() }))
    .then((solicitudes) => {
      if (Array.isArray(solicitudes)) set({ solicitudes });
    })
    .catch(() => {});
};

let refrescoEnCurso: Promise<void> | null = null;
let refrescoPendiente = false;

export const useSolicitudesStore = create<SolicitudesState>()((set, get) => ({
  solicitudes: [],
  loading: false,
  motivosCancelacion: null,

  fetchAll: async () => {
    set({ loading: true });
    try {
      const solicitudes = await apiFetch<Solicitud[]>("/solicitudes", {
        token: authToken(),
      });
      set({ solicitudes, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  refrescarEnSilencio: async () => {
    if (refrescoEnCurso) {
      refrescoPendiente = true;
      return refrescoEnCurso;
    }
    refrescoEnCurso = (async () => {
      try {
        const solicitudes = await apiFetch<Solicitud[]>("/solicitudes", {
          token: authToken(),
        });
        if (Array.isArray(solicitudes)) set({ solicitudes });
      } catch {
        // Falla puntual: la próxima señal o la próxima carga lo corrige.
      }
    })();
    try {
      await refrescoEnCurso;
    } finally {
      refrescoEnCurso = null;
    }
    if (refrescoPendiente) {
      refrescoPendiente = false;
      await get().refrescarEnSilencio();
    }
  },

  fetchOne: async (id) => {
    const actualizada = await apiFetch<Solicitud>(`/solicitudes/${id}`, {
      token: authToken(),
    });
    set((state) => {
      const existe = state.solicitudes.some((s) => s.id === id);
      return {
        solicitudes: existe
          ? state.solicitudes.map((s) => (s.id === id ? actualizada : s))
          : [...state.solicitudes, actualizada],
      };
    });
    return actualizada;
  },

  porUsuario: (username) =>
    get().solicitudes.filter((s) => s.clienteUsername === username),

  crear: async (data) => {
    const nueva = await apiFetch<Solicitud>("/solicitudes", {
      method: "POST",
      body: data,
      token: authToken(),
    });
    set((state) => ({ solicitudes: [nueva, ...state.solicitudes] }));
    return nueva;
  },

  publicar: async (id) => {
    const actualizada = await apiFetch<Solicitud>(`/solicitudes/${id}/publicar`, {
      method: "PATCH",
      token: authToken(),
    });
    set((state) => ({
      solicitudes: state.solicitudes.map((s) => (s.id === id ? actualizada : s)),
    }));
  },

  aprobar: async (id) => {
    const actualizada = await apiFetch<Solicitud>(`/solicitudes/${id}/aprobar`, {
      method: "PATCH",
      token: authToken(),
    });
    set((state) => ({
      solicitudes: state.solicitudes.map((s) => (s.id === id ? actualizada : s)),
    }));
  },

  eliminar: async (id) => {
    await apiFetch(`/solicitudes/${id}`, {
      method: "DELETE",
      token: authToken(),
    });
    set((state) => ({
      solicitudes: state.solicitudes.filter((s) => s.id !== id),
    }));
  },

  cancelar: async (id, motivo, detalle) => {
    const resultado = await apiFetch<Solicitud | undefined>(
      `/solicitudes/${id}/cancelar`,
      { method: "PATCH", body: { motivo, detalle }, token: authToken() }
    );
    if (resultado) {
      set((state) => ({
        solicitudes: state.solicitudes.map((s) =>
          s.id === id ? { ...resultado, ofertas: resultado.ofertas ?? s.ofertas } : s
        ),
      }));
      refrescarEnSegundoPlano(set);
      return resultado;
    }
    set((state) => ({
      solicitudes: state.solicitudes.filter((s) => s.id !== id),
    }));
    return null;
  },

  abandonar: async (id, motivo, detalle) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/abandonar`,
      { method: "PATCH", body: { motivo, detalle }, token: authToken() }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? { ...actualizada, ofertas: actualizada.ofertas ?? s.ofertas } : s
      ),
    }));
    refrescarEnSegundoPlano(set);
    return actualizada;
  },

  // La lista es estática por sesión: se pide una sola vez y se cachea.
  fetchMotivosCancelacion: async () => {
    const cacheados = get().motivosCancelacion;
    if (cacheados) return cacheados;
    const motivos = await apiFetch<MotivosCancelacionPorRol>(
      "/solicitudes/motivos-cancelacion",
      { token: authToken() }
    );
    set({ motivosCancelacion: motivos });
    return motivos;
  },

  actualizar: async ({ id, tipo, descripcion, presupuesto, ubicacion }) => {
    const updated = await apiFetch<Solicitud>(`/solicitudes/${id}`, {
      method: "PATCH",
      body: { tipo, descripcion, presupuesto, ubicacion },
      token: authToken(),
    });
    set((state) => ({
      solicitudes: state.solicitudes.map((item) =>
        item.id === id ? { ...updated, ofertas: updated.ofertas ?? item.ofertas } : item
      ),
    }));
    return updated;
  },

  subirEvidencias: async (id, data) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/evidencias`,
      {
        method: "PATCH",
        body: data,
        token: authToken(),
      }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? actualizada : s
      ),
    }));
    return actualizada;
  },

  subirEvidenciaDisputa: async (id) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/evidencia-disputa`,
      {
        method: "PATCH",
        token: authToken(),
      }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? actualizada : s
      ),
    }));
  },

  solicitarCorreccion: async (id, comentario) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/solicitar-correccion`,
      {
        method: "PATCH",
        body: { comentario },
        token: authToken(),
      }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? actualizada : s
      ),
    }));
    return actualizada;
  },

  abrirDisputa: async (id, comentario) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/abrir-disputa`,
      {
        method: "PATCH",
        body: { comentario },
        token: authToken(),
      }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? actualizada : s
      ),
    }));
    return actualizada;
  },
  resolverDisputa: async (id, resolucion) => {
    const actualizada = await apiFetch<Solicitud>(
      `/solicitudes/${id}/resolver-disputa`,
      {
        method: "PATCH",
        body: { resolucion },
        token: authToken(),
      }
    );
    set((state) => ({
      solicitudes: state.solicitudes.map((s) =>
        s.id === id ? actualizada : s
      ),
    }));
    return actualizada;
  },
  adjuntarFotos: async (objectId, object, files) => {
    const formData = new FormData();
    formData.append("objectId", objectId);
    formData.append("object", object);
    files.forEach((file) => formData.append("files", file));

    const { path } = await apiFetch<{ path: string[] }>(`/files`, {
      method: "POST",
      body: formData,
      token: authToken(),
    });
    return path;
  },

  // No se guarda en el estado global: es un fetch puntual bajo demanda (igual
  // que ofertasStore.fetchBySolicitud), no una lista que la vista principal
  // necesite mantener sincronizada. Genérico sobre `object` para que sirva
  // tanto para fotos/video de corrección como para evidencia de
  // antes/durante/después/disputa (ver POST /files, mismo endpoint).
  fetchArchivosPorObjeto: (objectId, object) =>
    apiFetch<ArchivoAdjunto[]>(
      `/files?object=${encodeURIComponent(object)}&objectId=${encodeURIComponent(objectId)}`,
      { token: authToken() }
    ),

  // Tampoco se guarda en el estado global: el código es estático por
  // solicitud y solo lo necesita ProgresoTrabajoDialog en el momento de
  // mostrarlo, igual que fetchArchivosCorreccion arriba.
  fetchCodigoVerificacion: (solicitudId) =>
    apiFetch<{ codigo: string; documentoFallback?: string }>(
      `/solicitudes/${solicitudId}/codigo-verificacion`,
      { token: authToken() }
    ),
}));
