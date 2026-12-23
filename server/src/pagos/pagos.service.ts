import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { Pago, PagoEstado } from './pago.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { estaExpirada, OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { PAYMENT_PROVIDER } from './payment-provider.interface';
import type { PaymentProvider } from './payment-provider.interface';
import { BOTON_PAGO_ADAPTER } from './boton-pago.adapter';
import type { BotonPagoAdapterInterface } from './boton-pago.adapter';
import { CrearIntentoDto } from './dto/crear-intento.dto';
import { EjecutarPagoDto } from './dto/ejecutar-pago.dto';
import { calcularTarifaServicio } from './tarifa-servicio.util';
import { esCandidatoSinConfirmar } from './candidato-sin-confirmar.util';

export interface PagoPorResolver {
  id: string;
  metodo: Pago['metodo'];
  estado: PagoEstado;
  monto: number;
  montoBase: number;
  tarifaServicio: number;
  ordenId: string | null;
  boldReferenceId: string | null;
  ofertaId: string;
  solicitudId: string;
  clienteUsername: string | null;
  trabajadorUsername: string | null;
  createdAt: Date;
}

interface AuditoriaManual {
  resueltoManualmentePor: string;
  resueltoManualmenteEn: Date;
  resolucionManual: 'aprobado' | 'rechazado';
}

// Estados en los que un pago ya tuvo un desenlace definitivo — un evento de
// webhook repetido sobre un pago en uno de estos estados se ignora (idempotencia).
const ESTADOS_TERMINALES: PagoEstado[] = [
  'retenido',
  'rechazado',
  'liberado',
  'reembolsado',
  'pendiente_reconciliacion_manual',
];

@Injectable()
export class PagosService {
  private readonly logger = new Logger(PagosService.name);

  constructor(
    @InjectRepository(Pago) private readonly pagosRepo: Repository<Pago>,
    @InjectRepository(Oferta) private readonly ofertasRepo: Repository<Oferta>,
    @InjectRepository(Solicitud)
    private readonly solicitudesRepo: Repository<Solicitud>,
    @Inject(PAYMENT_PROVIDER) private readonly paymentProvider: PaymentProvider,
    @Inject(BOTON_PAGO_ADAPTER)
    private readonly botonPagoAdapter: BotonPagoAdapterInterface,
    private readonly ofertasService: OfertasService,
    private readonly notificacionesService: NotificacionesService,
    private readonly configService: ConfigService,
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

  // Validación común a cualquier producto de Bold antes de crear un Pago:
  // la oferta existe, está pendiente y no expiró, y quien paga es el dueño
  // de la solicitud. Reusada por crearIntento y crearPagoBoton para no
  // duplicar este bloque.
  private async validarOfertaParaPago(
    ofertaId: string,
    clienteUsername: string,
  ): Promise<{ oferta: Oferta; solicitud: Solicitud }> {
    const oferta = await this.ofertasRepo.findOne({ where: { id: ofertaId } });
    if (!oferta) throw new NotFoundException('Oferta no encontrada');
    if (oferta.estado !== 'pendiente') {
      throw new ConflictException('Esta oferta ya no está disponible para pagar');
    }
    const enVerificacion = await this.pagosRepo.findOne({
      where: { ofertaId, estado: 'sin_confirmar' },
    });
    if (enVerificacion) {
      throw new ConflictException(
        'Ya hay un pago en verificación para esta oferta. Espera a que lo confirmemos antes de intentarlo de nuevo.',
      );
    }
    if (estaExpirada(oferta.createdAt)) {
      throw new ConflictException('Esta oferta ya expiró y no puede pagarse');
    }

    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: oferta.solicitudId },
    });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');
    if (solicitud.clienteUsername !== clienteUsername) {
      throw new ForbiddenException('No tienes acceso a esta solicitud');
    }
    if (solicitud.estado === 'cancelado') {
      throw new ConflictException('Esta solicitud fue cancelada y no admite pagos');
    }

    return { oferta, solicitud };
  }

  async crearIntento(
    dto: CrearIntentoDto,
    clienteUsername: string,
  ): Promise<{ pagoId: string }> {
    const { oferta } = await this.validarOfertaParaPago(dto.ofertaId, clienteUsername);

    const { montoBase, tarifaServicio, total } = calcularTarifaServicio(
      oferta.precio,
      oferta.tarifaServicioPorcentaje ?? 0,
    );

    const { boldPaymentIntentId } = await this.paymentProvider.crearIntento({
      ofertaId: oferta.id,
      monto: total,
      deviceFingerprint: dto.deviceFingerprint,
    });

    const pago = this.pagosRepo.create({
      solicitudId: oferta.solicitudId,
      ofertaId: oferta.id,
      monto: total,
      montoBase,
      tarifaServicio,
      estado: 'pendiente',
      boldPaymentIntentId,
    });
    const guardado = await this.pagosRepo.save(pago);

    return { pagoId: guardado.id };
  }

  // "Botón de pagos" (producto alternativo de Bold, detrás de
  // FEATURE_BOTON_PAGOS): a diferencia de crearIntento, Bold cobra en su
  // propia UI embebida — este método solo prepara los datos para renderizar
  // ese botón y deja el Pago en 'pendiente' a la espera del webhook.
  async crearPagoBoton(
    ofertaId: string,
    clienteUsername: string,
  ): Promise<{
    pagoId: string;
    apiKey: string;
    orderId: string;
    amount: number;
    currency: 'COP';
    integritySignature: string;
    description: string;
  }> {
    if (this.configService.get<string>('FEATURE_BOTON_PAGOS') !== 'true') {
      throw new ConflictException('Botón de pagos no está disponible');
    }

    const { oferta } = await this.validarOfertaParaPago(ofertaId, clienteUsername);

    // String aleatorio, no derivado del uuid del Pago (evita problemas de
    // encoding con los guiones del UUID contra el campo "alfanumérico" de
    // Bold) — es la única correlación de vuelta a nuestro Pago desde el
    // webhook, que llega como `data.metadata.reference`.
    const ordenId = randomBytes(16).toString('hex');
    const { montoBase, tarifaServicio, total } = calcularTarifaServicio(
      oferta.precio,
      oferta.tarifaServicioPorcentaje ?? 0,
    );
    const { apiKey, integritySignature } = this.botonPagoAdapter.prepararDatosBoton({
      ordenId,
      monto: total,
    });

    const pago = this.pagosRepo.create({
      solicitudId: oferta.solicitudId,
      ofertaId: oferta.id,
      monto: total,
      montoBase,
      tarifaServicio,
      estado: 'pendiente',
      metodo: 'boton',
      ordenId,
    });
    const guardado = await this.pagosRepo.save(pago);

    return {
      pagoId: guardado.id,
      apiKey,
      orderId: ordenId,
      amount: total,
      currency: 'COP',
      integritySignature,
      description: `Oferta ${oferta.id}`,
    };
  }

  // No se expone la razón exacta por la que un pago no es accesible (no
  // existe vs. no es suyo) para no filtrar la existencia de pagos ajenos.
  private async obtenerPagoDeCliente(
    pagoId: string,
    clienteUsername: string,
  ): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');
    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: pago.solicitudId },
    });
    if (!solicitud || solicitud.clienteUsername !== clienteUsername) {
      throw new NotFoundException('Pago no encontrado');
    }
    return pago;
  }

  async ejecutarPago(
    pagoId: string,
    dto: EjecutarPagoDto,
    clienteUsername: string,
    ip: string,
  ): Promise<{ ok: true }> {
    const pago = await this.obtenerPagoDeCliente(pagoId, clienteUsername);
    if (pago.estado !== 'pendiente') {
      throw new ConflictException('Este pago ya fue procesado');
    }
    if (!pago.boldPaymentIntentId) {
      throw new ConflictException('Este pago no tiene un intento de pago asociado');
    }

    const { boldReferenceId } = await this.paymentProvider.ejecutarPago({
      boldPaymentIntentId: pago.boldPaymentIntentId,
      tarjeta: dto.tarjeta,
      deviceFingerprint: dto.deviceFingerprint,
      ip,
    });
    // dto.tarjeta se descarta aquí — no se guarda en `pago` ni se loggea en
    // ningún punto de este método.

    pago.boldReferenceId = boldReferenceId;
    await this.pagosRepo.save(pago);

    return { ok: true };
  }

  async consultarEstado(
    pagoId: string,
    clienteUsername: string,
  ): Promise<{ estado: PagoEstado }> {
    const pago = await this.obtenerPagoDeCliente(pagoId, clienteUsername);
    return { estado: pago.estado };
  }

  async findBySolicitud(solicitudId: string): Promise<Pago | null> {
    return this.pagosRepo.findOne({
      where: { solicitudId },
      order: { createdAt: 'DESC' },
    });
  }

  // Desglose del pago de una solicitud para la vista admin de disputas.
  async desgloseAdminPorSolicitud(solicitudId: string): Promise<{
    id: string;
    estado: PagoEstado;
    metodo: Pago['metodo'];
    monto: number;
    montoBase: number;
    tarifaServicio: number;
  } | null> {
    const pago = await this.findBySolicitud(solicitudId);
    if (!pago) return null;
    return {
      id: pago.id,
      estado: pago.estado,
      metodo: pago.metodo,
      monto: pago.monto,
      montoBase: pago.montoBase,
      tarifaServicio: pago.tarifaServicio,
    };
  }

  async reembolsar(pagoId: string, motivo: string): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');
    if (!pago.boldReferenceId) {
      throw new ConflictException(
        'Este pago no tiene una referencia de Bold para reembolsar',
      );
    }

    await this.paymentProvider.reembolsar({
      boldReferenceId: pago.boldReferenceId,
      motivo,
    });
    pago.estado = 'reembolsado';
    return this.pagosRepo.save(pago);
  }

  // Cancelación/abandono: todo dinero cobrado o posiblemente cobrado pasa a
  // conciliación manual (nunca se reembolsa automáticamente). UPDATE
  // condicional dentro de la transacción de la cancelación: solo toca pagos
  // que siguen en curso o retenidos. Devuelve cuántos pagos movió.
  async moverAConciliacionPorCancelacion(
    manager: EntityManager,
    solicitudId: string,
  ): Promise<number> {
    const res = await manager.update(
      Pago,
      {
        solicitudId,
        estado: In<PagoEstado>(['pendiente', 'sin_confirmar', 'retenido']),
      },
      { estado: 'pendiente_reconciliacion_manual' },
    );
    return res.affected ?? 0;
  }

  async marcarEstado(pagoId: string, estado: PagoEstado): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');
    pago.estado = estado;
    return this.pagosRepo.save(pago);
  }

  // Fuente de verdad del estado del pago: Bold llama este endpoint
  // directamente (sin JWT, autenticado solo por firma). Debe responder 200
  // rápido siempre que la firma sea válida, aunque el evento no aplique.
  async procesarWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    payload: any,
  ): Promise<void> {
    // Dos llaves posibles (API Pagos en Línea o Botón de pagos, cada una
    // firmando con la suya) — basta con que una valide. Si ninguna lo hace,
    // 401 igual que hoy.
    const firmaValida =
      !!rawBody &&
      !!signatureHeader &&
      (this.paymentProvider.verificarFirmaWebhook(rawBody, signatureHeader) ||
        this.botonPagoAdapter.verificarFirmaWebhook(rawBody, signatureHeader));
    if (!firmaValida) {
      throw new UnauthorizedException('Firma de webhook inválida');
    }

    const tipo: string | undefined = payload?.type;
    const paymentId: string | undefined = payload?.data?.payment_id;
    const ordenId: string | undefined = payload?.data?.metadata?.reference;

    if (!paymentId && !ordenId) {
      this.logger.warn(`Webhook de Bold sin payment_id/reference identificable (type=${tipo})`);
      return;
    }

    let pago = paymentId
      ? await this.pagosRepo.findOne({ where: { boldReferenceId: paymentId } })
      : null;

    // Botón de pagos: el payment_id real de Bold no se conoce de antemano,
    // así que se localiza por el ordenId que nosotros fijamos al crear el
    // Pago (llega como metadata.reference). Si se encuentra por esta vía,
    // se guarda boldReferenceId para trazabilidad antes de seguir.
    if (!pago && ordenId) {
      pago = await this.pagosRepo.findOne({ where: { ordenId } });
      if (pago && paymentId) {
        pago.boldReferenceId = paymentId;
      }
    }

    if (!pago) {
      this.logger.warn(
        `Webhook de Bold para un pago desconocido (payment_id=${paymentId}, reference=${ordenId})`,
      );
      return;
    }
    // Solicitud cancelada o con soft delete: el webhook nunca reactiva nada.
    // Va antes del chequeo de terminales porque el pago de una solicitud
    // cancelada ya está en pendiente_reconciliacion_manual (terminal).
    if (await this.solicitudCancelada(pago.solicitudId)) {
      await this.manejarWebhookSolicitudCancelada(pago, tipo, paymentId);
      return;
    }
    if (pago.resueltoManualmentePor) {
      await this.manejarWebhookTrasResolucionManual(pago, tipo, paymentId);
      return;
    }
    if (ESTADOS_TERMINALES.includes(pago.estado)) {
      // Idempotencia: ya se procesó un evento terminal para este pago.
      return;
    }

    if (tipo !== 'SALE_APPROVED' && tipo !== 'SALE_REJECTED') {
      this.logger.log(`Webhook de Bold ignorado (type=${tipo})`);
      return;
    }

    const { gano } = await this.aplicarResultado(
      pago,
      tipo === 'SALE_APPROVED' ? 'aprobado' : 'rechazado',
    );
    if (!gano) {
      // Perdió la carrera contra otro webhook o contra una resolución manual:
      // se recarga y se aplican las reglas de "ya resuelto".
      const actual = await this.pagosRepo.findOne({ where: { id: pago.id } });
      if (actual?.resueltoManualmentePor) {
        await this.manejarWebhookTrasResolucionManual(actual, tipo, paymentId);
      } else if (actual && (await this.solicitudCancelada(actual.solicitudId))) {
        // La cancelación se confirmó entre la lectura y el reclamo del pago.
        await this.manejarWebhookSolicitudCancelada(actual, tipo, paymentId);
      }
    }
  }

  // Lógica única de SALE_APPROVED / SALE_REJECTED, usada por el webhook y por
  // la resolución manual de un admin. El "reclamo" es un UPDATE condicional
  // (solo si el pago sigue en pendiente/sin_confirmar) y se mira `affected`:
  // solo un camino puede ganar; el otro recibe gano=false y no hace nada.
  private async aplicarResultado(
    pago: Pago,
    resultado: 'aprobado' | 'rechazado',
    auditoria?: AuditoriaManual,
  ): Promise<{ gano: boolean; pago: Pago }> {
    const estadoReclamo: PagoEstado = resultado === 'aprobado' ? 'retenido' : 'rechazado';
    const cambios: Partial<Pago> = {
      estado: estadoReclamo,
      ...(pago.boldReferenceId ? { boldReferenceId: pago.boldReferenceId } : {}),
      ...(auditoria ?? {}),
    };
    const reclamo = await this.pagosRepo.update(
      { id: pago.id, estado: In<PagoEstado>(['pendiente', 'sin_confirmar']) },
      cambios,
    );
    if (reclamo.affected !== 1) return { gano: false, pago };
    Object.assign(pago, cambios);

    if (resultado === 'aprobado') {
      // El cobro ya ocurrió — `aceptar()` no deja propagar su excepción: si
      // falla (oferta expirada por la demora, oferta/solicitud inexistente,
      // etc.) el pago pasa a 'pendiente_reconciliacion_manual' y no se
      // notifica "oferta confirmada". Se responde OK igual — reintentar no
      // arregla un problema que no es de Bold.
      try {
        await this.ofertasService.aceptar(pago.ofertaId);
      } catch (err) {
        this.logger.error(
          `No se pudo aceptar la oferta tras un pago aprobado (pagoId=${pago.id}, ofertaId=${pago.ofertaId}): ${
            err instanceof Error ? err.message : err
          }`,
          err instanceof Error ? err.stack : undefined,
        );
        await this.pagosRepo.update(
          { id: pago.id },
          { estado: 'pendiente_reconciliacion_manual' },
        );
        pago.estado = 'pendiente_reconciliacion_manual';
        await this.avisarSiSolicitudCancelada(pago);
        return { gano: true, pago };
      }
    }

    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: pago.solicitudId },
    });
    if (solicitud) {
      if (resultado === 'aprobado') {
        await this.notificar(
          solicitud.clienteUsername,
          'pago_aprobado',
          'Tu pago fue aprobado y la oferta quedó confirmada',
          solicitud.id,
          'pago',
          pago.id,
        );
      } else {
        await this.notificar(
          solicitud.clienteUsername,
          'pago_rechazado',
          'Tu pago fue rechazado, puedes intentarlo de nuevo',
          solicitud.id,
          'pago',
          pago.id,
        );
      }
    }
    return { gano: true, pago };
  }

  // true si la solicitud está `cancelado` o con soft delete (por eso
  // withDeleted: el findOne normal no la vería).
  private async solicitudCancelada(solicitudId: string): Promise<boolean> {
    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: solicitudId },
      withDeleted: true,
    });
    return !!solicitud && (solicitud.estado === 'cancelado' || !!solicitud.deletedAt);
  }

  // Webhook (SALE_APPROVED / SALE_REJECTED) sobre un pago cuya solicitud está
  // cancelada o con soft delete. No toca oferta ni solicitud: deja el pago en
  // conciliación manual, registra el evento recibido y avisa a los admins una
  // sola vez (el UPDATE condicional sobre eventoWebhookTrasCancelacion es la
  // guarda de idempotencia). Siempre responde OK a Bold.
  private async manejarWebhookSolicitudCancelada(
    pago: Pago,
    tipo: string | undefined,
    paymentId: string | undefined,
  ): Promise<void> {
    if (tipo !== 'SALE_APPROVED' && tipo !== 'SALE_REJECTED') {
      this.logger.log(`Webhook de Bold ignorado (type=${tipo})`);
      return;
    }
    // Pagos que ya tuvieron un desenlace propio (rechazado/liberado/reembolsado)
    // no tienen nada que conciliar por la cancelación.
    if (['rechazado', 'liberado', 'reembolsado'].includes(pago.estado)) return;

    const boldReferenceId = pago.boldReferenceId ?? paymentId;
    const reclamo = await this.pagosRepo.update(
      { id: pago.id, eventoWebhookTrasCancelacion: IsNull() },
      {
        eventoWebhookTrasCancelacion: tipo,
        ...(boldReferenceId ? { boldReferenceId } : {}),
      },
    );
    if (reclamo.affected !== 1) return; // ya registrado y avisado

    await this.pagosRepo.update(
      { id: pago.id, estado: In<PagoEstado>(['pendiente', 'sin_confirmar']) },
      { estado: 'pendiente_reconciliacion_manual' },
    );
    await this.notificarAdminsPagoCancelada(pago, tipo === 'SALE_APPROVED');
  }

  private async notificarAdminsPagoCancelada(
    pago: Pago,
    cobrado: boolean,
  ): Promise<void> {
    await this.notificacionesService.notificarAdmins(
      'pago_solicitud_cancelada_admin',
      cobrado
        ? 'Bold cobró un pago de una solicitud cancelada: hay que reembolsar a mano.'
        : 'Bold rechazó un pago de una solicitud cancelada: no hubo cobro, se puede cerrar sin reembolso.',
      pago.solicitudId,
      'pago',
      pago.id,
    );
  }

  // Fallback de aplicarResultado: si aceptar() falló porque la solicitud quedó
  // cancelada (o con soft delete) en medio de la aprobación, el cobro es real
  // y hay que avisar a los admins, igual que con un webhook tardío.
  private async avisarSiSolicitudCancelada(pago: Pago): Promise<void> {
    try {
      if (!(await this.solicitudCancelada(pago.solicitudId))) return;
      const reclamo = await this.pagosRepo.update(
        { id: pago.id, eventoWebhookTrasCancelacion: IsNull() },
        { eventoWebhookTrasCancelacion: 'SALE_APPROVED' },
      );
      if (reclamo.affected !== 1) return;
      await this.notificarAdminsPagoCancelada(pago, true);
    } catch (err) {
      this.logger.error(
        `No se pudo avisar a los admins del pago ${pago.id} sobre una solicitud cancelada`,
        err instanceof Error ? err.stack : err,
      );
    }
  }

  // Webhook sobre un pago que un admin ya resolvió a mano: si coincide se
  // ignora (idempotente); si contradice se marca para reconciliación manual y
  // se avisa a los admins, sin tocar oferta/solicitud. Siempre responde OK.
  private async manejarWebhookTrasResolucionManual(
    pago: Pago,
    tipo: string | undefined,
    paymentId: string | undefined,
  ): Promise<void> {
    if (tipo !== 'SALE_APPROVED' && tipo !== 'SALE_REJECTED') {
      this.logger.log(`Webhook de Bold ignorado (type=${tipo})`);
      return;
    }
    const coincide =
      (tipo === 'SALE_APPROVED' && pago.resolucionManual === 'aprobado') ||
      (tipo === 'SALE_REJECTED' && pago.resolucionManual === 'rechazado');

    if (coincide) {
      if (paymentId && !pago.boldReferenceId) {
        await this.pagosRepo.update({ id: pago.id }, { boldReferenceId: paymentId });
      }
      return;
    }

    if (pago.conflictoWebhook) return; // conflicto ya registrado y avisado

    this.logger.error(
      `Webhook ${tipo} contradice la resolución manual '${pago.resolucionManual}' hecha por ${pago.resueltoManualmentePor} (pagoId=${pago.id}, ofertaId=${pago.ofertaId})`,
    );
    await this.pagosRepo.update(
      { id: pago.id },
      {
        estado: 'pendiente_reconciliacion_manual',
        conflictoWebhook: tipo,
        ...(paymentId && !pago.boldReferenceId ? { boldReferenceId: paymentId } : {}),
      },
    );
    await this.notificacionesService.notificarAdmins(
      'pago_conflicto_webhook_admin',
      `Bold envió ${tipo} para un pago que ya se resolvió manualmente como ${pago.resolucionManual}. Requiere reconciliación manual en Pagos sin confirmar.`,
      pago.solicitudId,
      'pago',
      pago.id,
    );
  }

  // Pagos `pendiente` que cumplen las reglas de candidato (misma función pura
  // que usan el listado y resolver-manual). Los pendientes son pocos, así que
  // se filtra en memoria en vez de comparar fechas en SQL (formato de fecha de
  // SQLite vs. Date de JS).
  private async cargarCandidatos(
    ahora: Date,
  ): Promise<{ candidatos: Pago[] }> {
    const pendientes = await this.pagosRepo.find({ where: { estado: 'pendiente' } });
    if (pendientes.length === 0) return { candidatos: [] };

    const ofertaIds = [...new Set(pendientes.map((p) => p.ofertaId))];
    const delasOfertas = await this.pagosRepo.find({
      where: { ofertaId: In(ofertaIds) },
    });
    const porOferta = new Map<string, Pago[]>();
    for (const p of delasOfertas) {
      const lista = porOferta.get(p.ofertaId) ?? [];
      lista.push(p);
      porOferta.set(p.ofertaId, lista);
    }
    const candidatos = pendientes.filter((p) =>
      esCandidatoSinConfirmar(p, porOferta.get(p.ofertaId) ?? [p], ahora),
    );
    return { candidatos };
  }

  // Detector (lo invoca MonitoreoPagosJob). Nunca decide el desenlace del
  // cobro: solo marca sin_confirmar y notifica, una sola vez por pago (el
  // UPDATE condicional pendiente -> sin_confirmar es lo que evita repetir).
  async marcarPagosSinConfirmar(ahora: Date = new Date()): Promise<number> {
    const { candidatos } = await this.cargarCandidatos(ahora);
    if (candidatos.length === 0) return 0;

    const ofertas = await this.ofertasRepo.find({
      where: { id: In([...new Set(candidatos.map((p) => p.ofertaId))]) },
    });
    const solicitudes = await this.solicitudesRepo.find({
      where: { id: In([...new Set(candidatos.map((p) => p.solicitudId))]) },
    });
    const trabajadorPorOferta = new Map(ofertas.map((o) => [o.id, o.trabajadorUsername]));
    const clientePorSolicitud = new Map(
      solicitudes.map((s) => [s.id, s.clienteUsername]),
    );

    let marcados = 0;
    for (const pago of candidatos) {
      try {
        const res = await this.pagosRepo.update(
          { id: pago.id, estado: 'pendiente' },
          { estado: 'sin_confirmar' },
        );
        if (res.affected !== 1) continue;
        marcados++;

        await this.notificacionesService.notificarAdmins(
          'pago_sin_confirmar_admin',
          'Un pago lleva más de 10 minutos sin confirmación de Bold. Revísalo en Pagos sin confirmar.',
          pago.solicitudId,
          'pago',
          pago.id,
        );
        const cliente = clientePorSolicitud.get(pago.solicitudId);
        if (cliente) {
          await this.notificar(
            cliente,
            'pago_sin_confirmar',
            'Estamos verificando tu pago con la pasarela. No lo reintentes para evitar un doble cobro; te avisaremos cuando se confirme.',
            pago.solicitudId,
            'pago',
            pago.id,
          );
        }
        const trabajador = trabajadorPorOferta.get(pago.ofertaId);
        if (trabajador) {
          await this.notificar(
            trabajador,
            'pago_sin_confirmar',
            'El pago del cliente para tu oferta está en verificación; te avisaremos cuando se confirme.',
            pago.solicitudId,
            'pago',
            pago.id,
          );
        }
      } catch (err) {
        this.logger.error(
          `No se pudo marcar el pago ${pago.id} como sin_confirmar`,
          err instanceof Error ? err.stack : err,
        );
      }
    }
    return marcados;
  }

  async listarPorResolver(): Promise<PagoPorResolver[]> {
    const ahora = new Date();
    const sinConfirmar = await this.pagosRepo.find({ where: { estado: 'sin_confirmar' } });
    const { candidatos } = await this.cargarCandidatos(ahora);
    const pagos = [...sinConfirmar, ...candidatos].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    if (pagos.length === 0) return [];

    const ofertas = await this.ofertasRepo.find({
      where: { id: In([...new Set(pagos.map((p) => p.ofertaId))]) },
    });
    const solicitudes = await this.solicitudesRepo.find({
      where: { id: In([...new Set(pagos.map((p) => p.solicitudId))]) },
    });
    const trabajadorPorOferta = new Map(ofertas.map((o) => [o.id, o.trabajadorUsername]));
    const clientePorSolicitud = new Map(
      solicitudes.map((s) => [s.id, s.clienteUsername]),
    );

    return pagos.map((p) => ({
      id: p.id,
      metodo: p.metodo,
      estado: p.estado,
      monto: p.monto,
      montoBase: p.montoBase,
      tarifaServicio: p.tarifaServicio,
      ordenId: p.ordenId ?? null,
      boldReferenceId: p.boldReferenceId ?? null,
      ofertaId: p.ofertaId,
      solicitudId: p.solicitudId,
      clienteUsername: clientePorSolicitud.get(p.solicitudId) ?? null,
      trabajadorUsername: trabajadorPorOferta.get(p.ofertaId) ?? null,
      createdAt: p.createdAt,
    }));
  }

  async resolverManual(
    pagoId: string,
    resultado: 'aprobado' | 'rechazado',
    adminUsername: string,
  ): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');

    const noResoluble = new ConflictException(
      'Este pago no está pendiente de resolución manual',
    );
    if (pago.estado === 'pendiente') {
      const delaOferta = await this.pagosRepo.find({ where: { ofertaId: pago.ofertaId } });
      if (!esCandidatoSinConfirmar(pago, delaOferta, new Date())) throw noResoluble;
    } else if (pago.estado !== 'sin_confirmar') {
      throw noResoluble;
    }

    const { gano, pago: actualizado } = await this.aplicarResultado(pago, resultado, {
      resueltoManualmentePor: adminUsername,
      resueltoManualmenteEn: new Date(),
      resolucionManual: resultado,
    });
    if (!gano) throw noResoluble;
    return actualizado;
  }
}
