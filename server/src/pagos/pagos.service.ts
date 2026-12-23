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
import { Repository } from 'typeorm';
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

    return { oferta, solicitud };
  }

  async crearIntento(
    dto: CrearIntentoDto,
    clienteUsername: string,
  ): Promise<{ pagoId: string }> {
    const { oferta } = await this.validarOfertaParaPago(dto.ofertaId, clienteUsername);

    const { boldPaymentIntentId } = await this.paymentProvider.crearIntento({
      ofertaId: oferta.id,
      monto: oferta.precio,
      deviceFingerprint: dto.deviceFingerprint,
    });

    const pago = this.pagosRepo.create({
      solicitudId: oferta.solicitudId,
      ofertaId: oferta.id,
      monto: oferta.precio,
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
    const { apiKey, integritySignature } = this.botonPagoAdapter.prepararDatosBoton({
      ordenId,
      monto: oferta.precio,
    });

    const pago = this.pagosRepo.create({
      solicitudId: oferta.solicitudId,
      ofertaId: oferta.id,
      monto: oferta.precio,
      estado: 'pendiente',
      metodo: 'boton',
      ordenId,
    });
    const guardado = await this.pagosRepo.save(pago);

    return {
      pagoId: guardado.id,
      apiKey,
      orderId: ordenId,
      amount: oferta.precio,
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
    if (ESTADOS_TERMINALES.includes(pago.estado)) {
      // Idempotencia: ya se procesó un evento terminal para este pago.
      return;
    }

    if (tipo === 'SALE_APPROVED') {
      // El cobro ya ocurrió — `aceptar()` va primero y sin dejar que su
      // excepción se propague: si falla (oferta ya expiró por el tiempo que
      // tardó el webhook, oferta/solicitud ya no existe, etc.), el pago NO
      // debe quedar en 'retenido' (un estado terminal que bloquearía
      // cualquier reintento futuro vía el guard de idempotencia) sin que
      // nadie se entere. Se marca 'pendiente_reconciliacion_manual' en su
      // lugar y se responde 200 igual — Bold reintentar no arregla un
      // problema que no es suyo (la oferta ya no es aceptable).
      try {
        await this.ofertasService.aceptar(pago.ofertaId);
        pago.estado = 'retenido';
      } catch (err) {
        this.logger.error(
          `No se pudo aceptar la oferta tras un pago aprobado (pagoId=${pago.id}, ofertaId=${pago.ofertaId}): ${
            err instanceof Error ? err.message : err
          }`,
          err instanceof Error ? err.stack : undefined,
        );
        pago.estado = 'pendiente_reconciliacion_manual';
      }
      await this.pagosRepo.save(pago);

      if (pago.estado === 'retenido') {
        const solicitud = await this.solicitudesRepo.findOne({
          where: { id: pago.solicitudId },
        });
        if (solicitud) {
          await this.notificar(
            solicitud.clienteUsername,
            'pago_aprobado',
            'Tu pago fue aprobado y la oferta quedó confirmada',
            solicitud.id,
            'pago',
            pago.id,
          );
        }
      }
    } else if (tipo === 'SALE_REJECTED') {
      pago.estado = 'rechazado';
      await this.pagosRepo.save(pago);

      const solicitud = await this.solicitudesRepo.findOne({
        where: { id: pago.solicitudId },
      });
      if (solicitud) {
        await this.notificar(
          solicitud.clienteUsername,
          'pago_rechazado',
          'Tu pago fue rechazado, puedes intentarlo de nuevo',
          solicitud.id,
          'pago',
          pago.id,
        );
      }
    } else {
      this.logger.log(`Webhook de Bold ignorado (type=${tipo})`);
    }
  }
}
