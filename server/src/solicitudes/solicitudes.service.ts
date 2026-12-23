import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Solicitud } from './solicitud.entity';
import { CreateSolicitudDto } from './dto/create-solicitud.dto';
import { UpdateEstadoDto } from './dto/update-estado.dto';
import { UpdateSolicitudDto } from './dto/update-solicitud.dto';
import { SubirEvidenciasDto } from './dto/subir-evidencias.dto';
import { SolicitarCorreccionDto } from './dto/solicitar-correccion.dto';
import { AbrirDisputaDto } from './dto/abrir-disputa.dto';
import { OfertaEnriquecida, OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { UsersService } from '../users/users.service';
import { PagosService } from '../pagos/pagos.service';
import { generarCodigoVerificacion } from './verificacion-codigo.util';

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

@Injectable()
export class SolicitudesService {
  private readonly logger = new Logger(SolicitudesService.name);

  constructor(
    @InjectRepository(Solicitud) private readonly repo: Repository<Solicitud>,
    private readonly ofertasService: OfertasService,
    private readonly notificacionesService: NotificacionesService,
    private readonly usersService: UsersService,
    private readonly pagosService: PagosService,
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

  async findAll(): Promise<SolicitudConOfertas[]> {
    // El listado no trae evidencias ni fotos (pueden pesar varios MB en base64
    // por solicitud) — esas solo se piden al abrir el detalle de una en concreto.
    const solicitudes = await this.repo.find({
      order: { createdAt: 'DESC' },
      select: [
        'id',
        'clienteUsername',
        'clienteNombre',
        'tipo',
        'descripcion',
        'presupuesto',
        'ubicacion',
        'estado',
        'trabajadorAsignado',
        'correcciones',
        'correccionesCount',
        'createdAt',
      ],
    });
    const ofertasPorSolicitud = await this.ofertasService.findBySolicitudIds(
      solicitudes.map((s) => s.id),
    );
    return solicitudes.map((s) => ({
      ...s,
      ofertas: ofertasPorSolicitud.get(s.id) ?? [],
    }));
  }

  async findOne(id: string): Promise<Solicitud> {
    const solicitud = await this.repo.findOne({ where: { id } });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    return solicitud;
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

  async actualizarEstado(id: string, dto: UpdateEstadoDto): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    solicitud.estado = dto.estado;
    if (dto.trabajadorUsername)
      solicitud.trabajadorAsignado = dto.trabajadorUsername;
    // El código es estático por solicitud: se genera una sola vez al entrar
    // en ejecución y no debe rotar si el estado vuelve a pasar por aquí.
    if (dto.estado === 'ejecucion' && !solicitud.codigoVerificacion) {
      solicitud.codigoVerificacion = generarCodigoVerificacion();
    }
    const guardada = await this.repo.save(solicitud);

    if (dto.estado === 'ejecucion') {
      await this.notificar(
        guardada.clienteUsername,
        'solicitud_en_ejecucion',
        'Tu solicitud pasó a ejecución',
        guardada.id,
        'solicitud',
        guardada.id,
      );
    } else if (dto.estado === 'finalizado') {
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
    await this.pagosService.marcarEstado(pago.id, 'liberado');
  }

  async actualizar(id: string, dto: UpdateSolicitudDto): Promise<Solicitud> {
    const solicitud = await this.findOne(id);
    const merge = this.repo.merge(solicitud, dto);
    return this.repo.save(merge);
  }

  async eliminar(id: string, clienteUsername: string): Promise<void> {
    const solicitud = await this.findOne(id);
    if (solicitud.clienteUsername !== clienteUsername) {
      throw new ForbiddenException('No eres el dueño de esta solicitud');
    }
    if (solicitud.trabajadorAsignado) {
      throw new ConflictException('Ya hay un trabajador asignado a esta solicitud');
    }
    if (await this.ofertasService.existeAceptada(id)) {
      throw new ConflictException('Ya existe una oferta aceptada para esta solicitud');
    }
    await this.ofertasService.eliminarPorSolicitud(id);
    await this.repo.remove(solicitud);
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
    return this.repo.save(solicitud);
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

    if (resolucion === 'cliente') {
      if (pago.metodo === 'boton') {
        // Botón de pagos liquida directo a la cuenta de ObraRed — no hay
        // reembolso documentado contra Bold para este producto. El dinero
        // se devuelve a mano desde el panel de Bold.
        await this.pagosService.marcarEstado(
          pago.id,
          'pendiente_reconciliacion_manual',
        );
      } else {
        await this.pagosService.reembolsar(
          pago.id,
          'Disputa resuelta a favor del cliente',
        );
      }
    } else if (resolucion === 'mitad') {
      await this.pagosService.marcarEstado(
        pago.id,
        'pendiente_reconciliacion_manual',
      );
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
