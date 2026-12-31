import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Solicitud } from './solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { File } from '../files/files.entity';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { CancelarSolicitudDto } from './dto/cancelar-solicitud.dto';
import { MOTIVOS_CANCELACION, validarMotivo } from './motivos-cancelacion';
import { CreateSolicitudDto } from './dto/create-solicitud.dto';
import { UpdateSolicitudDto } from './dto/update-solicitud.dto';
import { SubirEvidenciasDto } from './dto/subir-evidencias.dto';
import { SolicitarCorreccionDto } from './dto/solicitar-correccion.dto';
import { AbrirDisputaDto } from './dto/abrir-disputa.dto';
import { OfertaEnriquecida, OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { UsersService } from '../users/users.service';
import { PagosService } from '../pagos/pagos.service';
import { RealtimeService } from '../realtime/realtime.service';
import type { PagoEstado } from '../pagos/pago.entity';
import {
  filtrarOfertasPara,
  puedeVerSolicitud,
  recortarDatosCliente,
} from './visibilidad-solicitudes';

export type SolicitudConOfertas = Solicitud & { ofertas: OfertaEnriquecida[] };

function mensajesResolucionDisputa(
  resolucion: 'reanudar' | 'trabajador' | 'cliente' | 'mitad',
): { mensajeCliente: string; mensajeTrabajador: string } {
  switch (resolucion) {
    case 'trabajador':
      return {
        mensajeCliente: 'La disputa se resolvió: el pago se liberó al trabajador',
        mensajeTrabajador:
          'La disputa se resolvió a tu favor: recibirás el pago completo',
      };
    case 'cliente':
      return {
        mensajeCliente: 'La disputa se resolvió: el pago fue devuelto a ti',
        mensajeTrabajador:
          'La disputa se resolvió: el pago fue devuelto al cliente',
      };
    case 'mitad':
      return {
        mensajeCliente: 'La disputa se resolvió: el pago se dividió 50/50',
        mensajeTrabajador: 'La disputa se resolvió: el pago se dividió 50/50',
      };
    case 'reanudar':
    default:
      return {
        mensajeCliente: 'La disputa de tu solicitud fue resuelta',
        mensajeTrabajador: 'La disputa de la solicitud en la que trabajas fue resuelta',
      };
  }
}

// Pagos que un admin concilia a mano: ni finalizar ni resolver una disputa los pisan.
const ESTADOS_PAGO_EN_CONCILIACION: PagoEstado[] = [
  'pendiente_reconciliacion_manual',
  'conciliado',
];

@Injectable()
export class SolicitudesService {
  private readonly logger = new Logger(SolicitudesService.name);

  constructor(
    @InjectRepository(Solicitud) private readonly repo: Repository<Solicitud>,
    private readonly ofertasService: OfertasService,
    private readonly notificacionesService: NotificacionesService,
    private readonly usersService: UsersService,
    private readonly pagosService: PagosService,
    private readonly dataSource: DataSource,
    private readonly realtimeService: RealtimeService,
  ) {}

  // `solicitud:actualizada`: señal con ids + estado (el frontend relee por REST,
  // que aplica la visibilidad por rol). Se llama DESPUÉS del commit. Va al
  // cliente dueño, al trabajador asignado (y a `extras`, p. ej. quien acaba de
  // dejar de estar asignado u ofertas rechazadas) y a los admins. Nunca lanza.
  private emitirActualizada(
    solicitud: Pick<Solicitud, 'id' | 'clienteUsername' | 'trabajadorAsignado'>,
    estado: string,
    extras: Array<string | null | undefined> = [],
  ): void {
    const payload = { solicitudId: solicitud.id, estado };
    const destinatarios = new Set<string>();
    for (const u of [solicitud.clienteUsername, solicitud.trabajadorAsignado, ...extras]) {
      if (u) destinatarios.add(u);
    }
    for (const u of destinatarios) {
      this.realtimeService.emitirA(u, 'solicitud:actualizada', payload);
    }
    this.realtimeService.emitirAAdmins('solicitud:actualizada', payload);
  }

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

  async findAll(user: JwtPayload): Promise<SolicitudConOfertas[]> {
    // El listado no trae evidencias ni fotos (pueden pesar varios MB en base64
    // por solicitud) — esas solo se piden al abrir el detalle de una en concreto.
    // El filtro por rol va en la consulta (no en memoria); el QueryBuilder de
    // entidad excluye las solicitudes con soft delete.
    const qb = this.repo
      .createQueryBuilder('s')
      .select([
        's.id',
        's.clienteUsername',
        's.clienteNombre',
        's.tipo',
        's.descripcion',
        's.presupuesto',
        's.ubicacion',
        's.estado',
        's.trabajadorAsignado',
        's.correcciones',
        's.correccionesCount',
        's.canceladaPor',
        's.canceladaRol',
        's.canceladaAt',
        's.motivoCancelacion',
        's.motivoCancelacionDetalle',
        's.createdAt',
      ])
      .orderBy('s.createdAt', 'DESC');
    if (user.role === 'cliente') {
      qb.where('s.clienteUsername = :username', { username: user.username });
    } else if (user.role === 'trabajador') {
      qb.where(
        `(s.estado = 'publicado' OR s.trabajadorAsignado = :username OR s.id IN ` +
          `(SELECT o.solicitudId FROM ofertas o WHERE o.trabajadorUsername = :username))`,
        { username: user.username },
      );
    } else if (user.role !== 'admin') {
      return [];
    }
    const solicitudes = await qb.getMany();
    // Ofertas `abandonada` y marca `abandonoPrevio`: solo para el admin y el
    // cliente dueño de cada solicitud.
    const privilegiadas = new Set(
      solicitudes
        .filter(
          (s) =>
            user.role === 'admin' ||
            (user.role === 'cliente' && s.clienteUsername === user.username),
        )
        .map((s) => s.id),
    );
    const ofertasPorSolicitud = await this.ofertasService.findBySolicitudIds(
      solicitudes.map((s) => s.id),
      privilegiadas,
    );
    return solicitudes.map((s) => ({
      ...recortarDatosCliente(user, s),
      ofertas: filtrarOfertasPara(user, s, ofertasPorSolicitud.get(s.id) ?? []),
    }));
  }

  // Lista cerrada de motivos por rol (fuente única: motivos-cancelacion.ts).
  motivosCancelacion() {
    return MOTIVOS_CANCELACION;
  }

  async findOne(id: string): Promise<Solicitud> {
    const solicitud = await this.repo.findOne({ where: { id } });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    return solicitud;
  }

  // Lectura de detalle para un usuario concreto: 404 si no puede verla
  // (indistinguible de "no existe"), datos del cliente recortados para un
  // trabajador no asignado y SIN `codigoVerificacion` para nadie (ese código
  // solo sale por GET /:id/codigo-verificacion).
  async findOneVisible(
    id: string,
    user: JwtPayload,
  ): Promise<Omit<Solicitud, 'codigoVerificacion'>> {
    const solicitud = await this.repo.findOne({ where: { id } });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    const requiereOferta =
      user.role === 'trabajador' &&
      solicitud.estado !== 'publicado' &&
      solicitud.trabajadorAsignado !== user.username;
    const tieneOferta = requiereOferta
      ? await this.ofertasService.tieneOfertaDe(id, user.username)
      : false;
    if (!puedeVerSolicitud(user, solicitud, tieneOferta)) {
      throw new NotFoundException('Solicitud no encontrada');
    }
    const { codigoVerificacion: _codigo, ...resto } = recortarDatosCliente(
      user,
      solicitud,
    );
    return resto;
  }

  async obtenerCodigoVerificacion(
    id: string,
    username: string,
  ): Promise<{ codigo: string; documentoFallback?: string }> {
    const solicitud = await this.findOne(id);
    if (
      username !== solicitud.clienteUsername &&
      username !== solicitud.trabajadorAsignado
    ) {
      throw new ForbiddenException('No tienes acceso al código de esta solicitud');
    }
    if (!solicitud.codigoVerificacion) {
      throw new ConflictException(
        'Esta solicitud todavía no tiene código de verificación',
      );
    }
    let documentoFallback: string | undefined;
    if (solicitud.trabajadorAsignado) {
      const trabajador = await this.usersService.findByUsername(
        solicitud.trabajadorAsignado,
      );
      if (trabajador?.documento) {
        documentoFallback = trabajador.documento.slice(-3);
      }
    }
    return { codigo: solicitud.codigoVerificacion, documentoFallback };
  }

  crear(
    dto: CreateSolicitudDto,
    cliente: { username: string; name: string },
  ): Promise<Solicitud> {
    const solicitud = this.repo.create({
      ...dto,
      estado: dto.estado ?? 'borrador',
      clienteUsername: cliente.username,
      clienteNombre: cliente.name,
    });
    return this.repo.save(solicitud);
  }

  async publicar(id: string, clienteUsername: string): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (solicitud.clienteUsername !== clienteUsername) {
      throw new ForbiddenException('No eres el dueño de esta solicitud');
    }
    if (solicitud.estado !== 'borrador') {
      throw new ConflictException('Esta solicitud no está en borrador');
    }
    solicitud.estado = 'publicado';
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);
    return guardada;
  }

  async aprobar(id: string, clienteUsername: string): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (solicitud.clienteUsername !== clienteUsername) {
      throw new ForbiddenException('No eres el dueño de esta solicitud');
    }
    if (solicitud.estado !== 'revision') {
      throw new ConflictException('Este trabajo no está en revisión');
    }
    solicitud.estado = 'finalizado';
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);

    // Camino normal (sin disputa): el cliente aprueba el trabajo
    // entregado, así que el pago retenido pasa a liberado — solo cambio
    // de estado interno, sin llamar a Bold (el dinero ya estaba en la
    // cuenta de ObraRed desde que se aprobó el cobro).
    await this.liberarPagoPorFinalizacion(guardada.id);
    if (guardada.trabajadorAsignado) {
      await this.notificar(
        guardada.trabajadorAsignado,
        'solicitud_finalizada',
        'Tu trabajo fue marcado como finalizado',
        guardada.id,
        'solicitud',
        guardada.id,
      );
    }

    return guardada;
  }

  private async liberarPagoPorFinalizacion(solicitudId: string): Promise<void> {
    const pago = await this.pagosService.findBySolicitud(solicitudId);
    if (!pago) {
      this.logger.warn(
        `No hay un pago asociado a la solicitud ${solicitudId} para liberar al finalizar`,
      );
      return;
    }
    if (ESTADOS_PAGO_EN_CONCILIACION.includes(pago.estado)) {
      this.logger.warn(
        `El pago ${pago.id} está en conciliación (${pago.estado}): no se libera al finalizar`,
      );
      return;
    }
    await this.pagosService.marcarEstado(pago.id, 'liberado');
  }

  // Edición de contenido (spec 2026-12-30-edicion-solicitudes): cliente dueño o
  // admin; solo `borrador` o `publicado` sin ofertas. No toca `estado` ni `id`.
  async actualizar(
    id: string,
    dto: UpdateSolicitudDto,
    user: JwtPayload,
  ): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (user.role !== 'admin' && !(user.role === 'cliente' && solicitud.clienteUsername === user.username)) {
      throw new ForbiddenException('No puedes editar esta solicitud');
    }
    if (solicitud.estado === 'cancelado') {
      throw new ConflictException('Esta solicitud fue cancelada y es de solo lectura');
    }
    if (solicitud.estado !== 'borrador' && solicitud.estado !== 'publicado') {
      throw new ConflictException(
        'Solo se pueden editar solicitudes en borrador o publicadas',
      );
    }
    if (
      solicitud.estado === 'publicado' &&
      (await this.ofertasService.contarPorSolicitud(id)) > 0
    ) {
      throw new ConflictException(
        'Esta solicitud ya recibió ofertas y no se puede editar',
      );
    }
    if (dto.tipo !== undefined) solicitud.tipo = dto.tipo;
    if (dto.descripcion !== undefined) solicitud.descripcion = dto.descripcion;
    if (dto.presupuesto !== undefined) solicitud.presupuesto = dto.presupuesto;
    if (dto.ubicacion !== undefined) solicitud.ubicacion = dto.ubicacion;
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);
    if (user.role === 'admin') {
      await this.notificar(
        solicitud.clienteUsername,
        'solicitud_editada_admin',
        'Un administrador editó tu solicitud',
        solicitud.id,
      );
    }
    // El código solo sale por GET /:id/codigo-verificacion.
    const respuesta: Solicitud = { ...guardada };
    delete respuesta.codigoVerificacion;
    return respuesta;
  }

  // Borrado físico: solo `borrador` o `publicado` SIN ofertas, por el cliente
  // dueño o un admin. Con ofertas el camino es PATCH /:id/cancelar.
  async eliminar(id: string, user: JwtPayload): Promise<void> {
    const solicitud = await this.findOne(id);
    if (user.role !== 'admin' && solicitud.clienteUsername !== user.username) {
      throw new ForbiddenException('No eres el dueño de esta solicitud');
    }
    if (solicitud.estado !== 'borrador' && solicitud.estado !== 'publicado') {
      throw new ConflictException(
        'Solo se pueden eliminar solicitudes en borrador o publicadas',
      );
    }
    if (solicitud.trabajadorAsignado) {
      throw new ConflictException('Ya hay un trabajador asignado a esta solicitud');
    }
    if ((await this.ofertasService.contarPorSolicitud(id)) > 0) {
      throw new ConflictException(
        'Esta solicitud tiene ofertas: usa cancelar en lugar de eliminar',
      );
    }
    await this.repo.remove(solicitud);
  }

  // Cancelación según la matriz del spec (2026-12-22-cancelacion-solicitud §1).
  // Devuelve null cuando la solicitud desaparece (borrado físico o soft delete,
  // el controller responde 204) o la Solicitud en estado `cancelado` (200).
  async cancelar(
    id: string,
    user: JwtPayload,
    dto: CancelarSolicitudDto,
  ): Promise<Solicitud | null> {
    if (user.role !== 'cliente' && user.role !== 'admin') {
      throw new ForbiddenException('No puedes cancelar esta solicitud');
    }
    const rol = user.role;
    const motivo = validarMotivo(rol, dto.motivo, dto.detalle);

    const resultado = await this.dataSource.transaction(async (manager) => {
      const solicitud = await manager.findOne(Solicitud, { where: { id } });
      if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
      if (rol === 'cliente' && solicitud.clienteUsername !== user.username) {
        throw new ForbiddenException('No eres el dueño de esta solicitud');
      }
      if (
        solicitud.estado === 'finalizado' ||
        solicitud.estado === 'cancelado' ||
        solicitud.estado === 'disputa'
      ) {
        throw new ConflictException(
          solicitud.estado === 'disputa'
            ? 'Una solicitud en disputa solo se cierra resolviendo la disputa'
            : 'Esta solicitud ya no se puede cancelar',
        );
      }
      if (
        rol === 'cliente' &&
        (solicitud.estado === 'revision' || solicitud.estado === 'corrigiendo')
      ) {
        throw new ForbiddenException(
          'Con el trabajo en revisión solo puedes aprobarlo, pedir una corrección o abrir una disputa',
        );
      }

      const datosCancelacion = {
        canceladaPor: user.username,
        canceladaRol: rol,
        canceladaAt: new Date(),
        motivoCancelacion: motivo.codigo,
        motivoCancelacionDetalle: motivo.detalle,
      };

      if (solicitud.estado === 'borrador' || solicitud.estado === 'publicado') {
        const totalOfertas = await manager.count(Oferta, {
          where: { solicitudId: id },
        });
        if (totalOfertas === 0) {
          // Sin ofertas: mismo borrado físico que DELETE, sin notificar a nadie.
          await manager.remove(solicitud);
          return { tipo: 'fisico' as const, solicitud };
        }
        const rechazadas = await this.ofertasService.rechazarPendientes(manager, id);
        const pagosMovidos =
          await this.pagosService.moverAConciliacionPorCancelacion(manager, id);
        await manager.update(Solicitud, { id }, datosCancelacion);
        await manager.softDelete(Solicitud, { id });
        return { tipo: 'soft' as const, solicitud, rechazadas, pagosMovidos };
      }

      // ejecucion / revision / corrigiendo: la solicitud queda `cancelado`
      // (visible, solo lectura) y la oferta aceptada se queda aceptada.
      const pagosMovidos = await this.pagosService.moverAConciliacionPorCancelacion(
        manager,
        id,
      );
      Object.assign(solicitud, datosCancelacion, { estado: 'cancelado' });
      const guardada = await manager.save(solicitud);
      return {
        tipo: 'cancelado' as const,
        solicitud: guardada,
        rechazadas: [] as Oferta[],
        pagosMovidos,
      };
    });

    if (resultado.tipo === 'fisico') {
      this.emitirActualizada(resultado.solicitud, 'cancelado');
      return null;
    }
    this.emitirActualizada(
      resultado.solicitud,
      'cancelado',
      resultado.rechazadas.map((o) => o.trabajadorUsername),
    );
    if (resultado.pagosMovidos > 0) {
      await this.pagosService.emitirEstadosPagosDeSolicitud(resultado.solicitud.id);
    }

    await this.notificarCancelacion(
      resultado.solicitud,
      user,
      motivo.descripcion,
      resultado.rechazadas,
      resultado.pagosMovidos > 0,
    );
    return resultado.tipo === 'cancelado' ? resultado.solicitud : null;
  }

  private async notificarCancelacion(
    solicitud: Solicitud,
    actor: JwtPayload,
    motivo: string,
    rechazadas: Oferta[],
    hayPagoEnConciliacion: boolean,
  ): Promise<void> {
    const quien = actor.role === 'admin' ? 'el equipo de ObraRed' : 'el cliente';
    const notaPago = hayPagoEnConciliacion
      ? ' El dinero del pago lo revisa el equipo de ObraRed a mano (sin reembolso automático).'
      : '';

    if (solicitud.trabajadorAsignado && solicitud.trabajadorAsignado !== actor.username) {
      await this.notificar(
        solicitud.trabajadorAsignado,
        'solicitud_cancelada',
        `La solicitud en la que trabajabas fue cancelada por ${quien}. Motivo: ${motivo}`,
        solicitud.id,
        'solicitud',
        solicitud.id,
      );
    }
    for (const oferta of rechazadas) {
      if (oferta.trabajadorUsername === actor.username) continue;
      await this.notificar(
        oferta.trabajadorUsername,
        'oferta_rechazada_por_cancelacion',
        `Tu oferta fue rechazada porque la solicitud fue cancelada por ${quien}. Motivo: ${motivo}`,
        solicitud.id,
        'solicitud',
        solicitud.id,
      );
    }
    if (actor.role === 'admin' && solicitud.clienteUsername !== actor.username) {
      await this.notificar(
        solicitud.clienteUsername,
        'solicitud_cancelada',
        `Tu solicitud fue cancelada por el equipo de ObraRed. Motivo: ${motivo}.${notaPago}`,
        solicitud.id,
        'solicitud',
        solicitud.id,
      );
    }
    await this.notificacionesService.notificarAdmins(
      'solicitud_cancelada_admin',
      `Una solicitud fue cancelada por ${
        actor.role === 'admin' ? `el admin ${actor.username}` : `el cliente ${actor.username}`
      }. Motivo: ${motivo}.${hayPagoEnConciliacion ? ' Hay un pago pendiente de conciliación manual.' : ''}`,
      solicitud.id,
      'solicitud',
      solicitud.id,
      actor.username,
    );
  }

  // Abandono por el trabajador asignado (solo en `ejecucion`): la solicitud
  // vuelve a `publicado`, la oferta aceptada pasa a `abandonada`, sus
  // evidencias se re-vinculan a esa oferta y el pago va a conciliación manual.
  async abandonar(
    id: string,
    user: JwtPayload,
    dto: CancelarSolicitudDto,
  ): Promise<Solicitud> {
    const motivo = validarMotivo('trabajador', dto.motivo, dto.detalle);

    const { solicitud, pagosMovidos } = await this.dataSource.transaction(
      async (manager) => {
        const actual = await manager.findOne(Solicitud, { where: { id } });
        if (!actual) throw new NotFoundException('Solicitud no encontrada');
        if (actual.trabajadorAsignado !== user.username) {
          throw new ForbiddenException('No estás asignado a este trabajo');
        }
        if (actual.estado !== 'ejecucion') {
          throw new ConflictException('Solo puedes abandonar un trabajo en ejecución');
        }

        const oferta = await this.ofertasService.marcarAbandonada(manager, id, {
          motivo: motivo.codigo,
          detalle: motivo.detalle,
          evidenciaNota: actual.evidenciaNota ?? null,
        });
        if (!oferta) {
          throw new ConflictException(
            'No se encontró la oferta aceptada de esta solicitud',
          );
        }
        // Las fotos/videos del intento abandonado quedan como prueba para la
        // conciliación, ligados a la oferta (no a la solicitud).
        for (const etapa of ['antes', 'durante', 'despues']) {
          await manager.update(
            File,
            { object: `evidencia-${etapa}`, objectId: id },
            { object: `abandonada-${etapa}`, objectId: oferta.id },
          );
        }
        const pagosMovidos = await this.pagosService.moverAConciliacionPorCancelacion(
          manager,
          id,
          'abandono',
        );

        actual.estado = 'publicado';
        actual.trabajadorAsignado = null;
        actual.codigoVerificacion = null;
        actual.correcciones = [];
        actual.correccionesCount = 0;
        actual.evidenciaNota = null;
        const guardada = await manager.save(actual);
        return { solicitud: guardada, pagosMovidos };
      },
    );

    this.emitirActualizada(solicitud, solicitud.estado, [user.username]);
    if (pagosMovidos > 0) {
      await this.pagosService.emitirEstadosPagosDeSolicitud(solicitud.id);
    }

    const notaPago =
      pagosMovidos > 0
        ? ' y tu pago queda en revisión del equipo de ObraRed (sin reembolso automático)'
        : '';
    await this.notificar(
      solicitud.clienteUsername,
      'solicitud_abandonada',
      `El trabajador abandonó tu solicitud. Motivo: ${motivo.descripcion}. Tu solicitud volvió a publicarse${notaPago}.`,
      solicitud.id,
      'solicitud',
      solicitud.id,
    );
    await this.notificacionesService.notificarAdmins(
      'solicitud_abandonada_admin',
      `El trabajador ${user.username} abandonó una solicitud. Motivo: ${motivo.descripcion}.${
        pagosMovidos > 0 ? ' Hay un pago pendiente de conciliación manual.' : ''
      }`,
      solicitud.id,
      'solicitud',
      solicitud.id,
      user.username,
    );
    return solicitud;
  }

  async subirEvidencias(
    id: string,
    dto: SubirEvidenciasDto,
    trabajadorUsername: string,
  ): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (solicitud.trabajadorAsignado !== trabajadorUsername) {
      throw new ForbiddenException('No estás asignado a este trabajo');
    }
    if (solicitud.estado !== 'ejecucion' && solicitud.estado !== 'corrigiendo') {
      throw new ConflictException('Este trabajo no está en ejecución');
    }
    solicitud.evidenciaNota = dto.nota;
    solicitud.estado = 'revision';
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);
    return guardada;
  }

  async subirEvidenciaDisputa(id: string, username: string): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (
      username !== solicitud.clienteUsername &&
      username !== solicitud.trabajadorAsignado
    ) {
      throw new ForbiddenException('No eres parte de esta solicitud');
    }
    if (solicitud.estado !== 'disputa') {
      throw new ConflictException('Esta solicitud no está en disputa');
    }
    // Las fotos en sí se suben por separado vía POST /files (object:
    // "evidencia-disputa"); este método solo confirma que el usuario puede
    // hacerlo.
    return solicitud;
  }

  async solicitarCorreccion(
    id: string,
    dto: SolicitarCorreccionDto,
    clienteUsername: string,
  ): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (solicitud.clienteUsername !== clienteUsername) {
      throw new ForbiddenException('No eres el dueño de esta solicitud');
    }
    if (solicitud.estado !== 'revision') {
      throw new ConflictException('Este trabajo no está en revisión');
    }
    solicitud.correcciones = [...(solicitud.correcciones ?? []), dto.comentario];
    if (solicitud.correccionesCount === 0) {
      solicitud.correccionesCount = 1;
      solicitud.estado = 'corrigiendo';
    } else {
      solicitud.estado = 'disputa';
    }
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);

    if (guardada.estado === 'disputa') {
      await this.notificarDisputa(guardada);
    }

    return guardada;
  }

  async abrirDisputa(
    id: string,
    dto: AbrirDisputaDto,
    trabajadorUsername: string,
  ): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (trabajadorUsername !== solicitud.trabajadorAsignado) {
      throw new ForbiddenException('No estás asignado a este trabajo');
    }
    if (
      solicitud.estado !== 'ejecucion' &&
      solicitud.estado !== 'revision' &&
      solicitud.estado !== 'corrigiendo'
    ) {
      throw new ConflictException('No se puede abrir una disputa desde este estado');
    }
    solicitud.correcciones = [...(solicitud.correcciones ?? []), dto.comentario];
    solicitud.estado = 'disputa';
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);

    await this.notificarDisputa(guardada);

    return guardada;
  }

  async resolverDisputa(
    id: string,
    resolucion: 'reanudar' | 'trabajador' | 'cliente' | 'mitad',
  ): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    if (solicitud.estado !== 'disputa') {
      throw new ConflictException('Esta solicitud no está en disputa');
    }

    if (resolucion === 'reanudar') {
      solicitud.estado = 'ejecucion';
    } else {
      solicitud.estado = 'finalizado';
      solicitud.resolucionDisputa = resolucion;
    }
    const guardada = await this.repo.save(solicitud);
    this.emitirActualizada(guardada, guardada.estado);

    if (resolucion !== 'reanudar') {
      await this.resolverPagoDeDisputa(guardada.id, resolucion);
    }

    const { mensajeCliente, mensajeTrabajador } =
      mensajesResolucionDisputa(resolucion);

    await this.notificar(
      guardada.clienteUsername,
      'disputa_resuelta',
      mensajeCliente,
      guardada.id,
      'solicitud',
      guardada.id,
    );
    if (guardada.trabajadorAsignado) {
      await this.notificar(
        guardada.trabajadorAsignado,
        'disputa_resuelta',
        mensajeTrabajador,
        guardada.id,
        'solicitud',
        guardada.id,
      );
    }

    return guardada;
  }

  // Bold no reembolsa montos parciales (confirmado contra su esquema de
  // /v1/payment/refund/v2, sin campo de monto) — por eso 'mitad' nunca llama
  // al provider, solo marca el pago para reconciliación manual del equipo.
  private async resolverPagoDeDisputa(
    solicitudId: string,
    resolucion: 'trabajador' | 'cliente' | 'mitad',
  ): Promise<void> {
    const pago = await this.pagosService.findBySolicitud(solicitudId);
    if (!pago) {
      this.logger.warn(
        `No hay un pago asociado a la solicitud ${solicitudId} para resolver la disputa`,
      );
      return;
    }

    // Un pago ya en conciliación (o conciliado) lo cierra un admin a mano: la
    // disputa no lo pisa.
    if (ESTADOS_PAGO_EN_CONCILIACION.includes(pago.estado)) {
      this.logger.warn(
        `El pago ${pago.id} está en conciliación (${pago.estado}): la resolución de la disputa no lo modifica`,
      );
      return;
    }

    if (resolucion === 'cliente') {
      if (pago.metodo === 'boton') {
        // Botón de pagos liquida directo a la cuenta de ObraRed — no hay
        // reembolso documentado contra Bold para este producto. El dinero
        // se devuelve a mano desde el panel de Bold.
        await this.pagosService.marcarParaConciliacion(pago, 'disputa_cliente', {
          desde: [pago.estado],
        });
      } else {
        await this.pagosService.reembolsar(
          pago.id,
          'Disputa resuelta a favor del cliente',
        );
      }
    } else if (resolucion === 'mitad') {
      await this.pagosService.marcarParaConciliacion(pago, 'disputa_mitad', {
        desde: [pago.estado],
      });
    } else {
      await this.pagosService.marcarEstado(pago.id, 'liberado');
    }
  }

  private async notificarDisputa(solicitud: Solicitud): Promise<void> {
    await this.notificar(
      solicitud.clienteUsername,
      'solicitud_en_disputa',
      'Tu solicitud entró en disputa',
      solicitud.id,
      'solicitud',
      solicitud.id,
    );
    if (solicitud.trabajadorAsignado) {
      await this.notificar(
        solicitud.trabajadorAsignado,
        'solicitud_en_disputa',
        'La solicitud en la que trabajas entró en disputa',
        solicitud.id,
        'solicitud',
        solicitud.id,
      );
    }
  }
}
