import { JwtPayload } from '../auth/jwt-payload.interface';
import { Repository } from 'typeorm';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';

// Política única de permisos de /files, por tipo de `object`. Para añadir un
// tipo nuevo basta una entrada más: `resolverSolicitudId` traduce el objectId
// a la solicitud dueña (async: p. ej. `abandonada-*` usa el id de una oferta),
// y las dos reglas deciden quién lista / sube.
export interface ContextoPolitica {
  ofertasRepo: Repository<Oferta>;
}

export interface PoliticaFiles {
  // null si el objectId no corresponde a nada (la solicitud se trata como inexistente).
  resolverSolicitudId(objectId: string, ctx: ContextoPolitica): Promise<string | null>;
  puedeListar(user: JwtPayload, solicitud: Solicitud): boolean;
  puedeSubir(user: JwtPayload, solicitud: Solicitud): boolean;
}

const esClienteDueno = (u: JwtPayload, s: Solicitud) =>
  u.role === 'cliente' && s.clienteUsername === u.username;
const esTrabajadorAsignado = (u: JwtPayload, s: Solicitud) =>
  u.role === 'trabajador' && !!s.trabajadorAsignado && s.trabajadorAsignado === u.username;
const esAdmin = (u: JwtPayload) => u.role === 'admin';

const idEsSolicitud = async (objectId: string) => objectId;

// Evidencias de un intento abandonado: objectId = id de la oferta `abandonada`.
const idEsOferta = async (objectId: string, ctx: ContextoPolitica) => {
  const oferta = await ctx.ofertasRepo.findOne({ where: { id: objectId } });
  return oferta?.solicitudId ?? null;
};

// Solo el cliente dueño y el admin las ven; nadie puede subirlas (las crea el
// abandono re-vinculando las evidencias existentes).
const evidenciaAbandonada: PoliticaFiles = {
  resolverSolicitudId: idEsOferta,
  puedeListar: (u, s) => esClienteDueno(u, s) || esAdmin(u),
  puedeSubir: () => false,
};

const listaPartes = (u: JwtPayload, s: Solicitud) =>
  esClienteDueno(u, s) || esTrabajadorAsignado(u, s) || esAdmin(u);

const evidenciaTrabajador: PoliticaFiles = {
  resolverSolicitudId: idEsSolicitud,
  puedeListar: listaPartes,
  puedeSubir: esTrabajadorAsignado,
};

const POLITICA_BASE: Record<string, PoliticaFiles> = {
  solicitud: {
    resolverSolicitudId: idEsSolicitud,
    puedeListar: (u, s) =>
      listaPartes(u, s) || (u.role === 'trabajador' && s.estado === 'publicado'),
    puedeSubir: esClienteDueno,
  },
  'evidencia-antes': evidenciaTrabajador,
  'evidencia-durante': evidenciaTrabajador,
  'evidencia-despues': evidenciaTrabajador,
  'abandonada-antes': evidenciaAbandonada,
  'abandonada-durante': evidenciaAbandonada,
  'abandonada-despues': evidenciaAbandonada,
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

// Una solicitud cancelada es de solo lectura: no se sube ningún tipo de archivo.
export const POLITICA_FILES: Record<string, PoliticaFiles> = Object.fromEntries(
  Object.entries(POLITICA_BASE).map(([tipo, politica]) => [
    tipo,
    {
      ...politica,
      puedeSubir: (u: JwtPayload, s: Solicitud) =>
        s.estado !== 'cancelado' && politica.puedeSubir(u, s),
    },
  ]),
);
