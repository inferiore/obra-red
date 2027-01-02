import {
  BadGatewayException,
  BadRequestException,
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
import {
  OrigenConciliacion,
  Pago,
  PagoEstado,
  ResultadoConciliacion,
} from './pago.entity';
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
import { ConciliarPagoDto } from './dto/conciliar-pago.dto';
import { calcularTarifaServicio } from './tarifa-servicio.util';
import { esCandidatoSinConfirmar } from './candidato-sin-confirmar.util';
import { verificarFirmaHmac } from './verificar-firma-hmac.util';
import { RealtimeService } from '../realtime/realtime.service';
import type { ResultadoBoldEvento } from './bold-evento.entity';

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
  'conciliado',
];

// Estados desde los que un conflicto de webhook puede reabrir la conciliación:
// todos menos `conciliado`, que se maneja aparte.
const ESTADOS_CONFLICTO_WEBHOOK: PagoEstado[] = [
  'pendiente',
  'sin_confirmar',
  'aprobado',
  'rechazado',
  'retenido',
  'liberado',
  'reembolsado',
  'pendiente_reconciliacion_manual',
];

export type CobroConfirmado = 'si' | 'no' | 'desconocido';

export interface PagoPorConciliar {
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
  solicitudEliminada: boolean;
  clienteUsername: string | null;
  trabajadorUsername: string | null;
  createdAt: Date;
  updatedAt: Date;
  origenConciliacion: OrigenConciliacion | null;
  estadoAntesConciliacion: PagoEstado | null;
  cobroConfirmado: CobroConfirmado;
  contexto: {
    resolucionDisputa: string | null;
    canceladaPor: string | null;
    canceladaRol: string | null;
    motivoCancelacion: string | null;
    motivoCancelacionDetalle: string | null;
    motivoAbandono: string | null;
    motivoAbandonoDetalle: string | null;
    eventoWebhookTrasCancelacion: string | null;
    conflictoWebhook: string | null;
    resolucionManual: string | null;
    resueltoManualmentePor: string | null;
  };
}

// ¿Bold confirmó el cobro? Los eventos de webhook registrados mandan; después
// el estado previo. Un pago `pendiente`/`sin_confirmar` sin evento queda
// `desconocido` (el admin debe mirar en Bold).
export function derivarCobroConfirmado(pago: Pago): CobroConfirmado {
  const eventos = [pago.eventoWebhookTrasCancelacion, pago.conflictoWebhook];
  if (eventos.includes('SALE_APPROVED')) return 'si';
  if (eventos.includes('SALE_REJECTED')) return 'no';
  if (pago.origenConciliacion === 'fallo_aceptar') return 'si';
  if (pago.estadoAntesConciliacion === 'retenido') return 'si';
  return 'desconocido';
}

const formatoCop = (n: number) => `$${n.toLocaleString('es-CO')}`;

// Respuesta de GET /pagos/:id/bold (solo lectura, admin).
export interface DatosBoldPago {
  pagoId: string;
  encontrado: boolean;
  referencia: string;
  estadoBold: string | null;
  // Qué resolución coincide con lo que dice Bold; null = aún no hay desenlace.
  sugerencia: 'aprobado' | 'rechazado' | null;
  montoEsperado: number;
  montoBold: number | null;
  montoCoincide: boolean | null;
  metodoPago: string | null;
  fecha: string | null;
  transaccionId: string | null;
}

// Estados de Bold (Botón: payment_status; API: status). En proceso / sin
// transacción no sugieren nada: el admin debe esperar.
export function sugerenciaDesdeEstadoBold(
  estado: string | null | undefined,
): 'aprobado' | 'rechazado' | null {
  const e = (estado ?? '').toUpperCase();
  if (e === 'APPROVED') return 'aprobado';
  if (['REJECTED', 'FAILED', 'VOIDED'].includes(e)) return 'rechazado';
  return null;
}

export interface OpcionesMarcarConciliacion {
  // Estados desde los que se acepta el cambio (UPDATE condicional).
  desde: PagoEstado[];
  // Estado que se registra como "de dónde venía" (por defecto pago.estado).
  estadoAntes?: PagoEstado;
  manager?: EntityManager;
  extra?: Partial<Pago>;
}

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
    private readonly realtimeService: RealtimeService,
  ) {}

  // Punto único de emisión de `pago:estado`: se llama tras cada cambio de
  // Pago.estado ya confirmado en BD (nunca dentro de una transacción abierta).
  // Lee el estado actual de la BD, así no emite un valor desactualizado. Va al
  // cliente dueño de la solicitud y a los admins; payload mínimo (ids + estado).
  // Nunca lanza.
  async emitirEstadoPago(pagoId: string): Promise<void> {
    try {
      const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
      if (!pago) return;
      const solicitud = await this.solicitudesRepo.findOne({
        where: { id: pago.solicitudId },
        withDeleted: true,
      });
      const payload = {
        pagoId: pago.id,
        solicitudId: pago.solicitudId,
        estado: pago.estado,
      };
      if (solicitud?.clienteUsername) {
        this.realtimeService.emitirA(solicitud.clienteUsername, 'pago:estado', payload);
      }
      this.realtimeService.emitirAAdmins('pago:estado', payload);
    } catch (err) {
      this.logger.error(
        `No se pudo emitir pago:estado del pago ${pagoId}`,
        err instanceof Error ? err.stack : err,
      );
    }
  }

  // Tras una cancelación/abandono (cuyos pagos se movieron dentro de la
  // transacción, antes del commit): emite el estado actual de los pagos de la
  // solicitud que quedaron en conciliación.
  async emitirEstadosPagosDeSolicitud(solicitudId: string): Promise<void> {
    try {
      const pagos = await this.pagosRepo.find({
        where: { solicitudId, estado: 'pendiente_reconciliacion_manual' },
      });
      for (const pago of pagos) await this.emitirEstadoPago(pago.id);
    } catch (err) {
      this.logger.error(
        `No se pudo emitir pago:estado de la solicitud ${solicitudId}`,
        err instanceof Error ? err.stack : err,
      );
    }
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
    origenConciliacion: OrigenConciliacion | null;
    estadoAntesConciliacion: PagoEstado | null;
    conciliadoPor: string | null;
    conciliadoEn: Date | null;
    resultadoConciliacion: ResultadoConciliacion | null;
    montoDevueltoCliente: number | null;
    montoPagadoTrabajador: number | null;
    montoRetenidoObraRed: number | null;
    referenciaConciliacion: string | null;
    notaConciliacion: string | null;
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
      origenConciliacion: pago.origenConciliacion ?? null,
      estadoAntesConciliacion: pago.estadoAntesConciliacion ?? null,
      conciliadoPor: pago.conciliadoPor ?? null,
      conciliadoEn: pago.conciliadoEn ?? null,
      resultadoConciliacion: pago.resultadoConciliacion ?? null,
      montoDevueltoCliente: pago.montoDevueltoCliente ?? null,
      montoPagadoTrabajador: pago.montoPagadoTrabajador ?? null,
      montoRetenidoObraRed: pago.montoRetenidoObraRed ?? null,
      referenciaConciliacion: pago.referenciaConciliacion ?? null,
      notaConciliacion: pago.notaConciliacion ?? null,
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
    const guardado = await this.pagosRepo.save(pago);
    await this.emitirEstadoPago(pago.id);
    return guardado;
  }

  // Único punto que pasa un pago a pendiente_reconciliacion_manual: fija el
  // origen (solo si no tenía uno, se conserva el primero) y el estado previo
  // (idem). UPDATE condicional por estado; devuelve true si cambió la fila.
  async marcarParaConciliacion(
    pago: Pago,
    origen: OrigenConciliacion,
    opciones: OpcionesMarcarConciliacion,
  ): Promise<boolean> {
    const criterio = { id: pago.id, estado: In<PagoEstado>(opciones.desde) };
    const cambios = {
      estado: 'pendiente_reconciliacion_manual' as const,
      origenConciliacion: pago.origenConciliacion ?? origen,
      estadoAntesConciliacion:
        pago.estadoAntesConciliacion ?? opciones.estadoAntes ?? pago.estado,
      ...(opciones.extra ?? {}),
    };
    const res = opciones.manager
      ? await opciones.manager.update(Pago, criterio, cambios)
      : await this.pagosRepo.update(criterio, cambios);
    const cambio = res.affected === 1;
    // Con `manager` el UPDATE está dentro de una transacción aún abierta: el
    // llamador emite después del commit (ver emitirEstadosPagosDeSolicitud).
    if (cambio && !opciones.manager) await this.emitirEstadoPago(pago.id);
    return cambio;
  }

  // Cancelación/abandono: todo dinero cobrado o posiblemente cobrado pasa a
  // conciliación manual (nunca se reembolsa automáticamente). Dentro de la
  // transacción de la cancelación: solo toca pagos que siguen en curso o
  // retenidos. Devuelve cuántos pagos movió.
  async moverAConciliacionPorCancelacion(
    manager: EntityManager,
    solicitudId: string,
    origen: 'cancelacion' | 'abandono' = 'cancelacion',
  ): Promise<number> {
    const pagos = await manager.find(Pago, {
      where: {
        solicitudId,
        estado: In<PagoEstado>(['pendiente', 'sin_confirmar', 'retenido']),
      },
    });
    let movidos = 0;
    for (const pago of pagos) {
      const ok = await this.marcarParaConciliacion(pago, origen, {
        desde: [pago.estado],
        manager,
      });
      if (ok) movidos++;
    }
    return movidos;
  }

  async marcarEstado(pagoId: string, estado: PagoEstado): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');
    pago.estado = estado;
    const guardado = await this.pagosRepo.save(pago);
    await this.emitirEstadoPago(pago.id);
    return guardado;
  }

  // Fuente de verdad del estado del pago: Bold llama este endpoint
  // directamente (sin JWT, autenticado solo por firma). Debe responder 200
  // rápido siempre que la firma sea válida, aunque el evento no aplique.
  async procesarWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    payload: any,
  ): Promise<{ resultado: ResultadoBoldEvento; pagoId: string | null }> {
    // Dos llaves posibles (API Pagos en Línea o Botón de pagos, cada una
    // firmando con la suya) — basta con que una valide. Si ninguna lo hace,
    // 401 igual que hoy.
    const firmaValida =
      !!rawBody &&
      !!signatureHeader &&
      (this.paymentProvider.verificarFirmaWebhook(rawBody, signatureHeader) ||
        this.botonPagoAdapter.verificarFirmaWebhook(rawBody, signatureHeader));
    // Modo pruebas de Bold: los webhooks de prueba ("Probar el webhook") se
    // firman con una llave VACÍA. Solo se aceptan con BOLD_MODO_PRUEBAS=true
    // exacto — con eso encendido cualquiera puede firmar un webhook, así que
    // jamás debe estar activo cuando se cobre dinero real.
    const firmaModoPruebas =
      !firmaValida &&
      this.configService.get<string>('BOLD_MODO_PRUEBAS') === 'true' &&
      !!rawBody &&
      !!signatureHeader &&
      verificarFirmaHmac(rawBody, signatureHeader, '');
    if (!firmaValida && !firmaModoPruebas) {
      throw new UnauthorizedException('Firma de webhook inválida');
    }
    if (firmaModoPruebas) {
      this.logger.warn(
        'Webhook de Bold aceptado con firma de MODO PRUEBAS (llave vacía): BOLD_MODO_PRUEBAS=true',
      );
    }

    const tipo: string | undefined = payload?.type;
    const paymentId: string | undefined = payload?.data?.payment_id;
    const ordenId: string | undefined = payload?.data?.metadata?.reference;

    if (!paymentId && !ordenId) {
      this.logger.warn(`Webhook de Bold sin payment_id/reference identificable (type=${tipo})`);
      return { resultado: 'sin_identificador', pagoId: null };
    }

    // Botón de pagos: primero por el ordenId que nosotros fijamos al crear el
    // Pago (llega como metadata.reference) — es único por pago. Va antes que
    // payment_id porque los webhooks de prueba de Bold traen siempre
    // payment_id "XXXX": buscar primero por él mezclaría pagos distintos.
    let pago = ordenId ? await this.pagosRepo.findOne({ where: { ordenId } }) : null;
    if (pago && paymentId && !pago.boldReferenceId) {
      // Se guarda el payment_id real de Bold para trazabilidad.
      pago.boldReferenceId = paymentId;
    }
    // API Pagos en Línea: se localiza por el payment_id de Bold.
    if (!pago && paymentId) {
      pago = await this.pagosRepo.findOne({ where: { boldReferenceId: paymentId } });
    }

    if (!pago) {
      this.logger.warn(
        `Webhook de Bold para un pago desconocido (payment_id=${paymentId}, reference=${ordenId})`,
      );
      return { resultado: 'pago_desconocido', pagoId: null };
    }
    // Pago ya conciliado por un admin: coherente → se ignora; contradictorio
    // → se reabre la conciliación.
    const pagoId = pago.id;
    if (pago.estado === 'conciliado') {
      await this.manejarWebhookSobreConciliado(pago, tipo, paymentId);
      return { resultado: 'conciliado', pagoId };
    }
    // Solicitud cancelada o con soft delete: el webhook nunca reactiva nada.
    // Va antes del chequeo de terminales porque el pago de una solicitud
    // cancelada ya está en pendiente_reconciliacion_manual (terminal).
    if (await this.solicitudCancelada(pago.solicitudId)) {
      await this.manejarWebhookSolicitudCancelada(pago, tipo, paymentId);
      return { resultado: 'solicitud_cancelada', pagoId };
    }
    if (pago.resueltoManualmentePor) {
      await this.manejarWebhookTrasResolucionManual(pago, tipo, paymentId);
      return { resultado: 'tras_resolucion_manual', pagoId };
    }
    if (ESTADOS_TERMINALES.includes(pago.estado)) {
      // Idempotencia: ya se procesó un evento terminal para este pago.
      return { resultado: 'ya_terminal', pagoId };
    }

    if (tipo !== 'SALE_APPROVED' && tipo !== 'SALE_REJECTED') {
      this.logger.log(`Webhook de Bold ignorado (type=${tipo})`);
      return { resultado: 'tipo_ignorado', pagoId };
    }

    const { gano } = await this.aplicarResultado(
      pago,
      tipo === 'SALE_APPROVED' ? 'aprobado' : 'rechazado',
    );
    if (!gano) {
      // Perdió la carrera contra otro webhook o contra una resolución manual:
      // se recarga y se aplican las reglas de "ya resuelto".
      const actual = await this.pagosRepo.findOne({ where: { id: pago.id } });
      if (actual?.estado === 'conciliado') {
        await this.manejarWebhookSobreConciliado(actual, tipo, paymentId);
      } else if (actual?.resueltoManualmentePor) {
        await this.manejarWebhookTrasResolucionManual(actual, tipo, paymentId);
      } else if (actual && (await this.solicitudCancelada(actual.solicitudId))) {
        // La cancelación se confirmó entre la lectura y el reclamo del pago.
        await this.manejarWebhookSolicitudCancelada(actual, tipo, paymentId);
      }
      return { resultado: 'carrera_perdida', pagoId };
    }
    return { resultado: 'aplicado', pagoId };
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
    const estadoPrevio = pago.estado;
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
        await this.marcarParaConciliacion(pago, 'fallo_aceptar', {
          desde: ['retenido'],
          estadoAntes: estadoPrevio,
        });
        pago.estado = 'pendiente_reconciliacion_manual';
        await this.avisarSiSolicitudCancelada(pago);
        return { gano: true, pago };
      }
    }

    await this.emitirEstadoPago(pago.id);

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
    if (['rechazado', 'liberado', 'reembolsado', 'conciliado'].includes(pago.estado)) return;

    const boldReferenceId = pago.boldReferenceId ?? paymentId;
    const reclamo = await this.pagosRepo.update(
      { id: pago.id, eventoWebhookTrasCancelacion: IsNull() },
      {
        eventoWebhookTrasCancelacion: tipo,
        ...(boldReferenceId ? { boldReferenceId } : {}),
      },
    );
    if (reclamo.affected !== 1) return; // ya registrado y avisado

    await this.marcarParaConciliacion(pago, 'webhook_tras_cancelacion', {
      desde: ['pendiente', 'sin_confirmar'],
    });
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
    const marcado = await this.marcarParaConciliacion(pago, 'conflicto_webhook', {
      desde: ESTADOS_CONFLICTO_WEBHOOK,
      extra: {
        conflictoWebhook: tipo,
        ...(paymentId && !pago.boldReferenceId ? { boldReferenceId: paymentId } : {}),
      },
    });
    if (!marcado) return; // p. ej. se concilió entre la lectura y este UPDATE
    await this.notificacionesService.notificarAdmins(
      'pago_conflicto_webhook_admin',
      `Bold envió ${tipo} para un pago que ya se resolvió manualmente como ${pago.resolucionManual}. Requiere reconciliación manual en Pagos sin confirmar.`,
      pago.solicitudId,
      'pago',
      pago.id,
    );
  }

  // Webhook sobre un pago `conciliado`. Solo contradice lo registrado un
  // SALE_APPROVED sobre un `sin_cobro` (Bold sí cobró): el pago vuelve a
  // conciliación, se guarda el evento en conflictoWebhook y se avisa a los
  // admins una sola vez. Los campos de la conciliación previa se conservan
  // hasta que se registre la nueva. Siempre responde OK a Bold.
  private async manejarWebhookSobreConciliado(
    pago: Pago,
    tipo: string | undefined,
    paymentId: string | undefined,
  ): Promise<void> {
    if (tipo !== 'SALE_APPROVED' || pago.resultadoConciliacion !== 'sin_cobro') {
      return; // coherente con lo registrado, o evento irrelevante
    }
    if (pago.conflictoWebhook) return; // ya reabierto y avisado antes

    this.logger.error(
      `Webhook ${tipo} contradice la conciliación sin_cobro de ${pago.conciliadoPor} del ${pago.conciliadoEn?.toISOString?.() ?? pago.conciliadoEn} (pagoId=${pago.id}, nota='${pago.notaConciliacion}', referencia='${pago.referenciaConciliacion ?? ''}')`,
    );
    const res = await this.pagosRepo.update(
      { id: pago.id, estado: 'conciliado' },
      {
        estado: 'pendiente_reconciliacion_manual',
        conflictoWebhook: tipo,
        ...(paymentId && !pago.boldReferenceId ? { boldReferenceId: paymentId } : {}),
      },
    );
    if (res.affected !== 1) return;
    await this.emitirEstadoPago(pago.id);
    await this.notificacionesService.notificarAdmins(
      'pago_conflicto_webhook_admin',
      'Bold envió SALE_APPROVED para un pago que se concilió como "sin cobro". El pago volvió a Por conciliar.',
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
        await this.emitirEstadoPago(pago.id);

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

  // Botón "Obtener datos de Bold" de /admin/pagos: solo lectura. Consulta a
  // Bold por la referencia del pago y sugiere el desenlace, pero nunca lo
  // aplica — el admin decide con resolver-manual / conciliar.
  async obtenerDatosBold(pagoId: string): Promise<DatosBoldPago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');

    const consultar = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        this.logger.error(`Consulta a Bold del pago ${pago.id} falló: ${(err as Error).message}`);
        throw new BadGatewayException(
          'No se pudo consultar a Bold. Intenta de nuevo en un momento.',
        );
      }
    };
    const vacio = {
      pagoId: pago.id,
      montoEsperado: pago.monto,
      encontrado: false,
      estadoBold: null,
      sugerencia: null,
      montoBold: null,
      montoCoincide: null,
      metodoPago: null,
      fecha: null,
      transaccionId: null,
    };

    if (pago.metodo === 'boton' && pago.ordenId) {
      const ordenId = pago.ordenId;
      const tx = await consultar(() => this.botonPagoAdapter.consultarTransaccion(ordenId));
      if (!tx) return { ...vacio, referencia: ordenId };
      return {
        ...vacio,
        encontrado: true,
        referencia: tx.referencia,
        estadoBold: tx.estado,
        sugerencia: sugerenciaDesdeEstadoBold(tx.estado),
        montoBold: tx.monto,
        montoCoincide: tx.monto === null ? null : tx.monto === pago.monto,
        metodoPago: tx.metodoPago,
        fecha: tx.fecha,
        transaccionId: tx.transaccionId,
      };
    }

    if (pago.boldReferenceId) {
      const ref = pago.boldReferenceId;
      const estado = await consultar(() => this.paymentProvider.consultarEstado(ref));
      return {
        ...vacio,
        encontrado: true,
        referencia: ref,
        estadoBold: estado ?? null,
        sugerencia: sugerenciaDesdeEstadoBold(estado),
        transaccionId: ref,
      };
    }

    throw new ConflictException('Este pago no tiene referencia en Bold para consultar');
  }

  // Pagos en pendiente_reconciliacion_manual, del más viejo al más nuevo, con
  // el contexto para conciliar contra Bold. Ofertas y solicitudes (incluidas
  // las de soft delete) se cargan en lote: 3 consultas sin importar el volumen.
  async listarPorConciliar(): Promise<PagoPorConciliar[]> {
    const pagos = await this.pagosRepo.find({
      where: { estado: 'pendiente_reconciliacion_manual' },
      order: { createdAt: 'ASC' },
    });
    if (pagos.length === 0) return [];

    const ofertas = await this.ofertasRepo.find({
      where: { id: In([...new Set(pagos.map((p) => p.ofertaId))]) },
    });
    const solicitudes = await this.solicitudesRepo.find({
      where: { id: In([...new Set(pagos.map((p) => p.solicitudId))]) },
      withDeleted: true,
    });
    const ofertaPorId = new Map(ofertas.map((o) => [o.id, o]));
    const solicitudPorId = new Map(solicitudes.map((s) => [s.id, s]));

    return pagos.map((p) => {
      const oferta = ofertaPorId.get(p.ofertaId);
      const solicitud = solicitudPorId.get(p.solicitudId);
      return {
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
        solicitudEliminada: !!solicitud?.deletedAt,
        clienteUsername: solicitud?.clienteUsername ?? null,
        trabajadorUsername: oferta?.trabajadorUsername ?? null,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        origenConciliacion: p.origenConciliacion ?? null,
        estadoAntesConciliacion: p.estadoAntesConciliacion ?? null,
        cobroConfirmado: derivarCobroConfirmado(p),
        contexto: {
          resolucionDisputa: solicitud?.resolucionDisputa ?? null,
          canceladaPor: solicitud?.canceladaPor ?? null,
          canceladaRol: solicitud?.canceladaRol ?? null,
          motivoCancelacion: solicitud?.motivoCancelacion ?? null,
          motivoCancelacionDetalle: solicitud?.motivoCancelacionDetalle ?? null,
          motivoAbandono: oferta?.motivoAbandono ?? null,
          motivoAbandonoDetalle: oferta?.motivoAbandonoDetalle ?? null,
          eventoWebhookTrasCancelacion: p.eventoWebhookTrasCancelacion ?? null,
          conflictoWebhook: p.conflictoWebhook ?? null,
          resolucionManual: p.resolucionManual ?? null,
          resueltoManualmentePor: p.resueltoManualmentePor ?? null,
        },
      };
    });
  }

  // Registra la conciliación hecha a mano por un admin. La app no mueve
  // dinero: solo deja constancia de lo que se devolvió/pagó/retuvo.
  async conciliar(
    pagoId: string,
    dto: ConciliarPagoDto,
    adminUsername: string,
  ): Promise<Pago> {
    const pago = await this.pagosRepo.findOne({ where: { id: pagoId } });
    if (!pago) throw new NotFoundException('Pago no encontrado');
    if (pago.estado !== 'pendiente_reconciliacion_manual') {
      throw new ConflictException('Este pago no está pendiente de conciliación manual');
    }

    const nota = dto.nota?.trim();
    if (!nota) throw new BadRequestException('La nota es obligatoria');

    const devuelto = dto.huboCobro ? dto.montoDevueltoCliente : 0;
    const pagado = dto.huboCobro ? dto.montoPagadoTrabajador : 0;
    const retenido = dto.huboCobro ? dto.montoRetenidoObraRed : 0;
    const montos = [
      dto.montoDevueltoCliente,
      dto.montoPagadoTrabajador,
      dto.montoRetenidoObraRed,
    ];
    if (montos.some((m) => !Number.isInteger(m) || m < 0)) {
      throw new BadRequestException('Los montos deben ser enteros mayores o iguales a 0');
    }
    if (!dto.huboCobro && montos.some((m) => m !== 0)) {
      throw new BadRequestException('Si no hubo cobro, los tres montos deben ser 0');
    }
    if (dto.huboCobro && devuelto + pagado + retenido !== pago.monto) {
      throw new BadRequestException(
        `Los montos deben sumar exactamente el total cobrado (${pago.monto})`,
      );
    }
    if (dto.huboCobro && pago.monto <= 0) {
      throw new BadRequestException('El pago no tiene monto cobrado: registra "no hubo cobro"');
    }
    const referencia = dto.referencia?.trim() || null;
    if ((devuelto > 0 || pagado > 0) && !referencia) {
      throw new BadRequestException(
        'La referencia es obligatoria cuando sale dinero (devolución o pago al trabajador)',
      );
    }

    let resultado: ResultadoConciliacion;
    if (!dto.huboCobro) resultado = 'sin_cobro';
    else if (devuelto === pago.monto) resultado = 'reembolso_total';
    else if (devuelto === 0 && pagado === pago.montoBase && retenido === pago.tarifaServicio) {
      resultado = 'liberado_total';
    } else resultado = 'repartido';

    const conciliadoEn = new Date();
    const reclamo = await this.pagosRepo.update(
      { id: pago.id, estado: 'pendiente_reconciliacion_manual' },
      {
        estado: 'conciliado',
        conciliadoPor: adminUsername,
        conciliadoEn,
        resultadoConciliacion: resultado,
        montoDevueltoCliente: devuelto,
        montoPagadoTrabajador: pagado,
        montoRetenidoObraRed: retenido,
        referenciaConciliacion: referencia,
        notaConciliacion: nota,
      },
    );
    if (reclamo.affected !== 1) {
      throw new ConflictException('Este pago no está pendiente de conciliación manual');
    }
    this.logger.log(
      `Pago ${pago.id} conciliado por ${adminUsername}: ${resultado} (cliente=${devuelto}, trabajador=${pagado}, obrared=${retenido})`,
    );

    await this.emitirEstadoPago(pago.id);
    await this.notificarConciliacion(pago, resultado, devuelto, pagado);

    const actualizado = await this.pagosRepo.findOne({ where: { id: pago.id } });
    return actualizado ?? Object.assign(pago, { estado: 'conciliado', resultadoConciliacion: resultado });
  }

  // Cada parte ve solo su monto; la nota interna nunca se incluye. Un fallo
  // aquí no tumba la conciliación ya registrada.
  private async notificarConciliacion(
    pago: Pago,
    resultado: ResultadoConciliacion,
    devuelto: number,
    pagado: number,
  ): Promise<void> {
    try {
      const solicitud = await this.solicitudesRepo.findOne({
        where: { id: pago.solicitudId },
        withDeleted: true,
      });
      if (solicitud) {
        const mensaje =
          resultado === 'sin_cobro'
            ? 'Confirmamos que no se hizo ningún cobro por esta solicitud.'
            : devuelto > 0
              ? `El equipo de ObraRed concilió tu pago: te devolvimos ${formatoCop(devuelto)} a tu medio de pago.`
              : 'El equipo de ObraRed concilió tu pago: no corresponde devolución por esta solicitud.';
        await this.notificar(
          solicitud.clienteUsername,
          'pago_conciliado',
          mensaje,
          solicitud.id,
          'pago',
          pago.id,
        );
      }

      if (resultado !== 'sin_cobro' && pago.estadoAntesConciliacion === 'retenido') {
        const oferta = await this.ofertasRepo.findOne({ where: { id: pago.ofertaId } });
        if (oferta) {
          await this.notificar(
            oferta.trabajadorUsername,
            'pago_conciliado',
            pagado > 0
              ? `Se te pagaron ${formatoCop(pagado)} por esta solicitud.`
              : 'No corresponde pago por esta solicitud.',
            pago.solicitudId,
            'pago',
            pago.id,
          );
        }
      }
    } catch (err) {
      this.logger.error(
        `No se pudo notificar la conciliación del pago ${pago.id}`,
        err instanceof Error ? err.stack : err,
      );
    }
  }
}
