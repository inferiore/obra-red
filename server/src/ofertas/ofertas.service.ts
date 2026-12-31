import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { Oferta } from './oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { User } from '../users/user.entity';
import { UsersService } from '../users/users.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CreateOfertaDto } from './dto/create-oferta.dto';
import {
  calcularTarifaServicio,
  leerPorcentajeTarifa,
} from '../pagos/tarifa-servicio.util';
import {
  filtrarOfertasPara,
  puedeVerSolicitud,
} from '../solicitudes/visibilidad-solicitudes';
import { generarCodigoVerificacion } from '../solicitudes/verificacion-codigo.util';

export interface OfertaEnriquecida {
  id: string;
  solicitudId: string;
  trabajadorUsername: string;
  nombre: string;
  fotoUrl: string;
  calificacion: number;
  trabajosCompletados: number;
  verificado: boolean;
  precio: number;
  tarifaServicioPorcentaje: number;
  tarifaServicio: number;
  totalCliente: number;
  tiempoEstimadoDias: number | null;
  fechaInicio: string | null;
  mensaje: string;
  estado: Oferta['estado'];
  createdAt: Date;
  // Derivado en lectura (no se guarda): el trabajador tiene otra oferta
  // `abandonada` en esta misma solicitud. Solo se calcula para el cliente
  // dueño y el admin; para los demás siempre es false.
  abandonoPrevio: boolean;
  // Datos del abandono: solo vienen poblados en ofertas `abandonada`, que
  // únicamente ven el cliente dueño y el admin.
  motivoAbandono: string | null;
  motivoAbandonoDetalle: string | null;
  abandonadaAt: Date | null;
  evidenciaNota: string | null;
}

export interface UsuarioLector {
  username: string;
  role: string;
}

export interface DatosAbandono {
  motivo: string;
  detalle: string | null;
  evidenciaNota: string | null;
}

export const DIAS_VIGENCIA_OFERTA = 3;

const fotoUrlFor = (nombre: string) =>
  `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(nombre)}`;

// Exportada para que PagosService valide la misma regla de vigencia antes de
// crear un intento de pago sobre una oferta (única fuente de verdad).
export const estaExpirada = (createdAt: Date): boolean => {
  const vencimiento = new Date(createdAt);
  vencimiento.setDate(vencimiento.getDate() + DIAS_VIGENCIA_OFERTA);
  return vencimiento.getTime() < Date.now();
};

@Injectable()
export class OfertasService {
  private readonly logger = new Logger(OfertasService.name);

  constructor(
    @InjectRepository(Oferta) private readonly ofertasRepo: Repository<Oferta>,
    @InjectRepository(Solicitud)
    private readonly solicitudesRepo: Repository<Solicitud>,
    private readonly usersService: UsersService,
    private readonly dataSource: DataSource,
    private readonly notificacionesService: NotificacionesService,
    private readonly configService: ConfigService,
    private readonly realtimeService: RealtimeService,
  ) {}

  private async notificar(
    userUsername: string,
    tipo: string,
    mensaje: string,
    solicitudId?: string,
    object?: string,
    objectId?: string,
  ): Promise<void> {
    try {
      await this.notificacionesService.crear(
        userUsername,
        tipo,
        mensaje,
        solicitudId,
        object,
        objectId,
      );
    } catch (err) {
      this.logger.error(
        `No se pudo crear la notificación '${tipo}' para ${userUsername}`,
        err instanceof Error ? err.stack : err,
      );
    }
  }

  // `lector` determina si ve las ofertas `abandonada` y la marca
  // `abandonoPrevio`: solo el admin y el cliente dueño de la solicitud.
  async findBySolicitud(
    solicitudId: string,
    lector: UsuarioLector,
  ): Promise<OfertaEnriquecida[]> {
    // findOne excluye solicitudes soft-deleted: para ellas no hay ofertas visibles.
    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: solicitudId },
    });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    const todas = await this.ofertasRepo.find({
      where: { solicitudId },
      order: { createdAt: 'ASC' },
    });
    // "Tiene oferta" se evalúa sobre todas las filas, de cualquier estado.
    const tieneOferta = todas.some(
      (o) => o.trabajadorUsername === lector.username,
    );
    if (!puedeVerSolicitud(lector, solicitud, tieneOferta)) {
      throw new NotFoundException('Solicitud no encontrada');
    }
    const ofertas = filtrarOfertasPara(lector, solicitud, todas);
    const privilegiado =
      lector.role === 'admin' ||
      (lector.role === 'cliente' &&
        solicitud.clienteUsername === lector.username);
    return this.enriquecerLista(ofertas, () => privilegiado);
  }

  // `solicitudIdsPrivilegiadas`: ids de solicitudes cuyas ofertas `abandonada`
  // puede ver quien consulta (todas si es admin, las propias si es cliente).
  async findBySolicitudIds(
    solicitudIds: string[],
    solicitudIdsPrivilegiadas: ReadonlySet<string> = new Set(),
  ): Promise<Map<string, OfertaEnriquecida[]>> {
    if (solicitudIds.length === 0) return new Map();
    const ofertas = await this.ofertasRepo.find({
      where: { solicitudId: In(solicitudIds) },
      order: { createdAt: 'ASC' },
    });
    const lista = await this.enriquecerLista(ofertas, (id) =>
      solicitudIdsPrivilegiadas.has(id),
    );
    const bySolicitud = new Map<string, OfertaEnriquecida[]>();
    for (const o of lista) {
      const grupo = bySolicitud.get(o.solicitudId) ?? [];
      grupo.push(o);
      bySolicitud.set(o.solicitudId, grupo);
    }
    return bySolicitud;
  }

  // Una sola pasada sobre las ofertas ya cargadas (sin consultas extra por
  // oferta): oculta las `abandonada` a quien no es privilegiado, descarta las
  // expiradas y calcula `abandonoPrevio` ANTES de filtrar, porque la oferta
  // abandonada puede haber expirado o quedar oculta.
  private async enriquecerLista(
    ofertas: Oferta[],
    esPrivilegiada: (solicitudId: string) => boolean,
  ): Promise<OfertaEnriquecida[]> {
    const abandonadores = new Map<string, Set<string>>();
    for (const o of ofertas) {
      if (o.estado !== 'abandonada') continue;
      const set = abandonadores.get(o.solicitudId) ?? new Set<string>();
      set.add(o.trabajadorUsername);
      abandonadores.set(o.solicitudId, set);
    }
    // Una abandonada es historial: no expira por antigüedad.
    const visibles = ofertas.filter((o) =>
      o.estado === 'abandonada'
        ? esPrivilegiada(o.solicitudId)
        : !estaExpirada(o.createdAt),
    );
    const trabajadores = await this.usersService.findByUsernames(
      visibles.map((o) => o.trabajadorUsername),
    );
    return visibles.map((o) =>
      this.enriquecer(
        o,
        trabajadores,
        o.estado !== 'abandonada' &&
          esPrivilegiada(o.solicitudId) &&
          !!abandonadores.get(o.solicitudId)?.has(o.trabajadorUsername),
      ),
    );
  }

  private enriquecer(
    o: Oferta,
    trabajadores: Map<string, User>,
    abandonoPrevio: boolean,
  ): OfertaEnriquecida {
    const trabajador = trabajadores.get(o.trabajadorUsername);
    const { tarifaServicio, total } = calcularTarifaServicio(
      o.precio,
      o.tarifaServicioPorcentaje ?? 0,
    );
    return {
      id: o.id,
      solicitudId: o.solicitudId,
      trabajadorUsername: o.trabajadorUsername,
      nombre: trabajador?.name ?? o.trabajadorUsername,
      fotoUrl: fotoUrlFor(trabajador?.name ?? o.trabajadorUsername),
      calificacion: trabajador?.calificacion ?? 5,
      trabajosCompletados: trabajador?.trabajosCompletados ?? 0,
      verificado: trabajador?.verificado ?? false,
      precio: o.precio,
      tarifaServicioPorcentaje: o.tarifaServicioPorcentaje ?? 0,
      tarifaServicio,
      totalCliente: total,
      tiempoEstimadoDias: o.tiempoEstimadoDias ?? null,
      fechaInicio: o.fechaInicio ?? null,
      mensaje: o.mensaje,
      estado: o.estado,
      createdAt: o.createdAt,
      abandonoPrevio,
      motivoAbandono: o.motivoAbandono ?? null,
      motivoAbandonoDetalle: o.motivoAbandonoDetalle ?? null,
      abandonadaAt: o.abandonadaAt ?? null,
      evidenciaNota: o.evidenciaNota ?? null,
    };
  }

  async crear(
    dto: CreateOfertaDto,
    trabajadorUsername: string,
  ): Promise<Oferta> {
    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: dto.solicitudId },
    });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    if (solicitud.estado !== 'publicado') {
      throw new ConflictException(
        'Esta solicitud ya no está disponible para recibir ofertas',
      );
    }
    const pendientes = await this.ofertasRepo.find({
      where: {
        solicitudId: dto.solicitudId,
        trabajadorUsername,
        estado: 'pendiente',
      },
    });
    // Una oferta 'pendiente' que ya expiró no cuenta — queda invisible en todos
    // lados (findBySolicitud/findBySolicitudIds la filtran), así que no debe
    // bloquear al trabajador de enviar una nueva.
    if (pendientes.some((o) => !estaExpirada(o.createdAt))) {
      throw new ConflictException(
        'Ya tienes una oferta pendiente en esta solicitud',
      );
    }
    const tarifaServicioPorcentaje = leerPorcentajeTarifa(
      this.configService,
      this.logger,
    );
    const oferta = this.ofertasRepo.create({
      ...dto,
      trabajadorUsername,
      tarifaServicioPorcentaje,
    });
    const guardada = await this.ofertasRepo.save(oferta);

    // Una oferta nueva cambia las ofertas de la solicitud: el cliente dueño y
    // los admins refrescan la vista (el estado de la solicitud no cambia).
    const payloadOferta = {
      solicitudId: solicitud.id,
      estado: solicitud.estado,
    };
    this.realtimeService.emitirA(
      solicitud.clienteUsername,
      'solicitud:actualizada',
      payloadOferta,
    );
    this.realtimeService.emitirAAdmins('solicitud:actualizada', payloadOferta);

    await this.notificar(
      solicitud.clienteUsername,
      'nueva_oferta',
      'Recibiste una nueva oferta en tu solicitud',
      dto.solicitudId,
      'oferta',
      guardada.id,
    );

    return guardada;
  }

  async existeAceptada(solicitudId: string): Promise<boolean> {
    const count = await this.ofertasRepo.count({
      where: { solicitudId, estado: 'aceptada' },
    });
    return count > 0;
  }

  async eliminarPorSolicitud(solicitudId: string): Promise<void> {
    await this.ofertasRepo.delete({ solicitudId });
  }

  // Cualquier oferta, de cualquier estado (incluidas las expiradas): decide si
  // cancelar una solicitud publicada es borrado físico o soft delete.
  async tieneOfertaDe(
    solicitudId: string,
    trabajadorUsername: string,
  ): Promise<boolean> {
    return (
      (await this.ofertasRepo.count({
        where: { solicitudId, trabajadorUsername },
      })) > 0
    );
  }

  async contarPorSolicitud(solicitudId: string): Promise<number> {
    return this.ofertasRepo.count({ where: { solicitudId } });
  }

  // Helpers transaccionales de la cancelación/abandono: reciben el `manager`
  // de la transacción de SolicitudesService para que todo sea atómico.

  // Pasa a `rechazada` las ofertas `pendiente` de la solicitud y las devuelve
  // (para notificar a sus trabajadores).
  async rechazarPendientes(
    manager: EntityManager,
    solicitudId: string,
  ): Promise<Oferta[]> {
    const pendientes = await manager.find(Oferta, {
      where: { solicitudId, estado: 'pendiente' },
    });
    if (pendientes.length > 0) {
      await manager.update(
        Oferta,
        { solicitudId, estado: 'pendiente' },
        { estado: 'rechazada' },
      );
    }
    return pendientes;
  }

  // La oferta `aceptada` de la solicitud pasa a `abandonada` con los datos del
  // abandono. Devuelve la oferta, o null si no hay ninguna aceptada.
  async marcarAbandonada(
    manager: EntityManager,
    solicitudId: string,
    datos: DatosAbandono,
  ): Promise<Oferta | null> {
    const oferta = await manager.findOne(Oferta, {
      where: { solicitudId, estado: 'aceptada' },
    });
    if (!oferta) return null;
    await manager.update(
      Oferta,
      { id: oferta.id },
      {
        estado: 'abandonada',
        motivoAbandono: datos.motivo,
        motivoAbandonoDetalle: datos.detalle,
        abandonadaAt: new Date(),
        evidenciaNota: datos.evidenciaNota,
      },
    );
    return oferta;
  }

  async aceptar(ofertaId: string): Promise<Solicitud> {
    let trabajadoresRechazados: string[] = [];
    const solicitud = await this.dataSource.transaction(async (manager) => {
      const oferta = await manager.findOne(Oferta, { where: { id: ofertaId } });
      if (!oferta) throw new NotFoundException('Oferta no encontrada');
      if (estaExpirada(oferta.createdAt)) {
        throw new ConflictException(
          'Esta oferta ya expiró y no puede aceptarse',
        );
      }

      const solicitud = await manager.findOne(Solicitud, {
        where: { id: oferta.solicitudId },
      });
      if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
      // Una solicitud cancelada es de solo lectura: un pago aprobado que llega
      // tarde no puede reactivarla (PagosService manda ese pago a conciliación).
      if (solicitud.estado === 'cancelado') {
        throw new ConflictException('Esta solicitud fue cancelada');
      }

      // Solo se rechazan las hermanas `pendiente`: tras un abandono la
      // solicitud conserva una oferta `abandonada` (y quizá `rechazada`s
      // anteriores) que no deben pisarse.
      const hermanasPendientes = await manager.find(Oferta, {
        where: {
          solicitudId: oferta.solicitudId,
          id: Not(ofertaId),
          estado: 'pendiente',
        },
      });
      trabajadoresRechazados = hermanasPendientes.map(
        (o) => o.trabajadorUsername,
      );
      await manager.update(
        Oferta,
        {
          solicitudId: oferta.solicitudId,
          id: Not(ofertaId),
          estado: 'pendiente',
        },
        { estado: 'rechazada' },
      );
      await manager.update(Oferta, { id: ofertaId }, { estado: 'aceptada' });

      solicitud.estado = 'ejecucion';
      solicitud.trabajadorAsignado = oferta.trabajadorUsername;
      if (!solicitud.codigoVerificacion) {
        solicitud.codigoVerificacion = generarCodigoVerificacion();
      }
      return manager.save(solicitud);
    });

    // Después del commit: señal con ids + estado a cliente, trabajador
    // asignado y admins (el frontend relee por REST).
    const payloadActualizada = {
      solicitudId: solicitud.id,
      estado: solicitud.estado,
    };
    for (const u of new Set([
      solicitud.clienteUsername,
      solicitud.trabajadorAsignado,
      ...trabajadoresRechazados,
    ])) {
      if (u)
        this.realtimeService.emitirA(
          u,
          'solicitud:actualizada',
          payloadActualizada,
        );
    }
    this.realtimeService.emitirAAdmins(
      'solicitud:actualizada',
      payloadActualizada,
    );

    await this.notificar(
      solicitud.trabajadorAsignado as string,
      'oferta_aceptada',
      'Tu oferta fue aceptada',
      solicitud.id,
      'oferta',
      ofertaId,
    );
    await this.notificar(
      solicitud.clienteUsername,
      'solicitud_en_ejecucion',
      'Tu solicitud pasó a ejecución',
      solicitud.id,
      'solicitud',
      solicitud.id,
    );

    return solicitud;
  }
}
