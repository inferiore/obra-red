import type { Solicitud } from './solicitud.entity';

// Fuente única de las reglas de visibilidad de solicitudes/ofertas por rol
// (spec 2026-12-30-visibilidad-solicitudes-por-rol). Funciones puras: las usan
// SolicitudesService (listado y detalle) y OfertasService (GET /ofertas).

export interface LectorSolicitud {
  username: string;
  role: string;
}

export const UBICACION_FALLBACK = 'Ubicación disponible al ser asignado';
export const NOMBRE_CLIENTE_FALLBACK = 'Cliente';

// `tieneOferta`: el trabajador tiene al menos una fila Oferta suya en la
// solicitud, en cualquier estado de oferta (historial de solo lectura).
export function puedeVerSolicitud(
  user: LectorSolicitud,
  solicitud: Pick<Solicitud, 'estado' | 'clienteUsername' | 'trabajadorAsignado'>,
  tieneOferta: boolean,
): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'cliente') return solicitud.clienteUsername === user.username;
  if (user.role === 'trabajador') {
    return (
      solicitud.estado === 'publicado' ||
      solicitud.trabajadorAsignado === user.username ||
      tieneOferta
    );
  }
  return false;
}

// Admin y cliente dueño ven todas las ofertas; el trabajador solo las suyas;
// cualquier otro lector, ninguna.
export function filtrarOfertasPara<T extends { trabajadorUsername: string }>(
  user: LectorSolicitud,
  solicitud: Pick<Solicitud, 'clienteUsername'>,
  ofertas: T[],
): T[] {
  if (user.role === 'admin') return ofertas;
  if (user.role === 'cliente') {
    return solicitud.clienteUsername === user.username ? ofertas : [];
  }
  if (user.role === 'trabajador') {
    return ofertas.filter((o) => o.trabajadorUsername === user.username);
  }
  return [];
}

// Último segmento tras la última coma; fallback fijo si no hay comas, queda
// vacío o contiene algún dígito (probablemente parte de la dirección).
export function recortarUbicacion(ubicacion: string): string {
  const texto = ubicacion ?? '';
  if (!texto.includes(',')) return UBICACION_FALLBACK;
  const ultimo = texto.split(',').pop()!.trim();
  if (ultimo === '' || /\d/.test(ultimo)) return UBICACION_FALLBACK;
  return ultimo;
}

export function primerNombre(nombre: string): string {
  const token = (nombre ?? '').trim().split(/\s+/)[0];
  return token ? token : NOMBRE_CLIENTE_FALLBACK;
}

// Recorta ubicacion/clienteNombre cuando quien lee es un trabajador que NO es
// el asignado. Devuelve una copia; no muta la entrada.
export function recortarDatosCliente<
  T extends Pick<Solicitud, 'ubicacion' | 'clienteNombre' | 'trabajadorAsignado'>,
>(user: LectorSolicitud, solicitud: T): T {
  if (user.role !== 'trabajador' || solicitud.trabajadorAsignado === user.username) {
    return solicitud;
  }
  return {
    ...solicitud,
    ubicacion: recortarUbicacion(solicitud.ubicacion),
    clienteNombre: primerNombre(solicitud.clienteNombre),
  };
}
