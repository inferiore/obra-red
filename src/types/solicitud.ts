import type { Oferta } from "@/lib/ofertas";

export type UserRole = "cliente" | "trabajador" | "admin";

export interface AuthUser {
  username: string;
  password: string;
  name: string;
  role: UserRole;
  // Datos de perfil opcionales (registrados desde el formulario)
  email?: string;
  telefono?: string;
  documento?: string;
  // Cliente
  tipoCliente?: "natural" | "empresa";
  razonSocial?: string;
  nit?: string;
  direccion?: string;
  barrio?: string;
  // Trabajador
  especialidad?: string;
  especialidadesExtra?: string[];
  experiencia?: number;
  descripcionProfesional?: string;
  zonasCobertura?: string[];
}

export type SolicitudEstado =
  | "borrador"
  | "publicado"
  | "ejecucion"
  | "revision"
  | "corrigiendo"
  | "disputa"
  | "finalizado"
  | "cancelado";

export type TipoTrabajo =
  | "albanileria"
  | "plomeria"
  | "electricidad"
  | "carpinteria"
  | "pintura"
  | "soldadura"
  | "techado"
  | "demolicion"
  | "yeso"
  | "otro";

export const TIPOS_TRABAJO: { value: TipoTrabajo; label: string }[] = [
  { value: "albanileria", label: "Albañilería" },
  { value: "plomeria", label: "Plomería" },
  { value: "electricidad", label: "Electricidad" },
  { value: "carpinteria", label: "Carpintería" },
  { value: "pintura", label: "Pintura" },
  { value: "soldadura", label: "Soldadura" },
  { value: "techado", label: "Techado" },
  { value: "demolicion", label: "Demolición" },
  { value: "yeso", label: "Yesería / Drywall" },
  { value: "otro", label: "Otro" },
];

export interface Solicitud {
  id: string;
  clienteUsername: string;
  clienteNombre: string;
  tipo: TipoTrabajo;
  descripcion: string;
  presupuesto: number;
  ubicacion: string;
  estado: SolicitudEstado;
  trabajadorAsignado?: string;
  // Solo viene seteado cuando el admin resolvió una disputa con un reparto de
  // pago (no cuando la resolución fue "reanudar" el trabajo). Ver
  // PATCH /solicitudes/:id/resolver-disputa.
  resolucionDisputa?: "trabajador" | "cliente" | "mitad";
  // Sí vienen en el listado (GET /solicitudes) — el backend las embebe
  // batcheadas para evitar que el frontend tenga que pedirlas una por una.
  ofertas?: Oferta[];
  evidenciaNota?: string;
  // Fotos adjuntas al crear la solicitud y evidencia por etapa
  // (antes/durante/después) o de disputa ya NO vienen embebidas en la
  // solicitud — se consultan on-demand vía GET /files?object=&objectId= (ver
  // useSolicitudesStore.fetchArchivosPorObjeto). El backend ya no tiene
  // columnas `fotos`/`evidenciaAntes`/`evidenciaDurante`/`evidenciaDespues`/
  // `evidenciaDisputa` en la entidad Solicitud.
  correcciones: string[];
  correccionesCount: number;
  createdAt: string;
  // Datos de cancelación (solo cuando la solicitud quedó `cancelado`).
  canceladaPor?: string;
  canceladaRol?: UserRole;
  canceladaAt?: string;
  motivoCancelacion?: string;
  motivoCancelacionDetalle?: string;
}

// Forma de GET /solicitudes/motivos-cancelacion (lista cerrada por rol).
export interface MotivoCancelacion {
  codigo: string;
  texto: string;
}
export type MotivosCancelacionPorRol = Record<UserRole, MotivoCancelacion[]>;

export const ESTADO_LABELS: Record<SolicitudEstado, string> = {
  borrador: "Borrador",
  publicado: "Publicado",
  ejecucion: "En ejecución",
  revision: "En revisión",
  corrigiendo: "Corrigiendo",
  disputa: "En disputa",
  finalizado: "Finalizado",
  cancelado: "Cancelado",
};
