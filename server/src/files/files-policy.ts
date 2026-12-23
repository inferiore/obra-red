import { JwtPayload } from '../auth/jwt-payload.interface';
import { Solicitud } from '../solicitudes/solicitud.entity';

// Política única de permisos de /files, por tipo de `object`. Para añadir un
// tipo nuevo (p. ej. `evidencia-abandonada`, con objectId = id de oferta),
// basta una entrada más: `resolverSolicitudId` traduce el objectId a la
// solicitud dueña, y las dos reglas deciden quién lista / sube.
export interface PoliticaFiles {
  resolverSolicitudId(objectId: string): string;
  puedeListar(user: JwtPayload, solicitud: Solicitud): boolean;
  puedeSubir(user: JwtPayload, solicitud: Solicitud): boolean;
}

const esClienteDueno = (u: JwtPayload, s: Solicitud) =>
  u.role === 'cliente' && s.clienteUsername === u.username;
const esTrabajadorAsignado = (u: JwtPayload, s: Solicitud) =>
  u.role === 'trabajador' && !!s.trabajadorAsignado && s.trabajadorAsignado === u.username;
const esAdmin = (u: JwtPayload) => u.role === 'admin';

const idEsSolicitud = (objectId: string) => objectId;

const listaPartes = (u: JwtPayload, s: Solicitud) =>
  esClienteDueno(u, s) || esTrabajadorAsignado(u, s) || esAdmin(u);

const evidenciaTrabajador: PoliticaFiles = {
  resolverSolicitudId: idEsSolicitud,
  puedeListar: listaPartes,
  puedeSubir: esTrabajadorAsignado,
};

export const POLITICA_FILES: Record<string, PoliticaFiles> = {
  solicitud: {
    resolverSolicitudId: idEsSolicitud,
    puedeListar: (u, s) =>
      listaPartes(u, s) || (u.role === 'trabajador' && s.estado === 'publicado'),
    puedeSubir: esClienteDueno,
  },
  'evidencia-antes': evidenciaTrabajador,
  'evidencia-durante': evidenciaTrabajador,
  'evidencia-despues': evidenciaTrabajador,
  'evidencia-disputa': {
    resolverSolicitudId: idEsSolicitud,
    puedeListar: listaPartes,
    puedeSubir: (u, s) => esClienteDueno(u, s) || esTrabajadorAsignado(u, s),
  },
  correccion: {
    resolverSolicitudId: idEsSolicitud,
    puedeListar: listaPartes,
    puedeSubir: esClienteDueno,
  },
};
