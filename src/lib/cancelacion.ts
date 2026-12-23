import type { Solicitud, UserRole } from "@/types/solicitud";

// Matriz del spec de cancelación (§1): el cliente cancela hasta `ejecucion`.
export const puedeCancelarCliente = (s: Solicitud, username?: string): boolean =>
  !!username &&
  s.clienteUsername === username &&
  (s.estado === "borrador" || s.estado === "publicado" || s.estado === "ejecucion");

// El admin cancela todo menos disputa, finalizado y cancelado.
export const puedeCancelarAdmin = (s: Solicitud): boolean =>
  s.estado !== "disputa" && s.estado !== "finalizado" && s.estado !== "cancelado";

// El trabajador asignado abandona solo en `ejecucion`.
export const puedeAbandonar = (s: Solicitud, username?: string): boolean =>
  !!username && s.trabajadorAsignado === username && s.estado === "ejecucion";

// Estados en los que hay dinero retenido (aviso de conciliación manual).
export const hayPagoRetenido = (s: Solicitud): boolean =>
  s.estado === "ejecucion" || s.estado === "revision" || s.estado === "corrigiendo";

export const ROL_CANCELA_TEXTO: Record<UserRole, string> = {
  cliente: "el cliente",
  trabajador: "el trabajador",
  admin: "un administrador",
};
