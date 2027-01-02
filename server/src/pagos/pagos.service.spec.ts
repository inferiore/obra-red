import { createHmac } from 'crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { derivarCobroConfirmado, PagosService } from './pagos.service';
import { esCandidatoSinConfirmar } from './candidato-sin-confirmar.util';
import { MonitoreoPagosJob } from './monitoreo-pagos.job';
import { Pago } from './pago.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { PAYMENT_PROVIDER } from './payment-provider.interface';
import { BOTON_PAGO_ADAPTER } from './boton-pago.adapter';
import { RealtimeService } from '../realtime/realtime.service';

describe('PagosService', () => {
  let service: PagosService;
  let pagosRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    update: jest.Mock;
  };
  let ofertasRepo: { findOne: jest.Mock; find: jest.Mock };
  let solicitudesRepo: { findOne: jest.Mock; find: jest.Mock };
  let paymentProvider: {
    crearIntento: jest.Mock;
    ejecutarPago: jest.Mock;
    consultarEstado: jest.Mock;
    reembolsar: jest.Mock;
    verificarFirmaWebhook: jest.Mock;
  };
  let botonPagoAdapter: {
    prepararDatosBoton: jest.Mock;
    verificarFirmaWebhook: jest.Mock;
    consultarTransaccion: jest.Mock;
  };
  let ofertasService: { aceptar: jest.Mock };
  let notificacionesService: { crear: jest.Mock; notificarAdmins: jest.Mock };
  let configService: { get: jest.Mock };
  let realtime: { emitirA: jest.Mock; emitirAAdmins: jest.Mock };

  const diasAtras = (dias: number) => {
    const fecha = new Date();
    fecha.setDate(fecha.getDate() - dias);
    return fecha;
  };

  beforeEach(async () => {
    pagosRepo = {
      findOne: jest.fn(),
      create: jest.fn((data) => data),
      save: jest.fn((data) => Promise.resolve({ id: 'pago-1', ...data })),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    ofertasRepo = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    solicitudesRepo = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    paymentProvider = {
      crearIntento: jest.fn().mockResolvedValue({ boldPaymentIntentId: 'pi_1' }),
      ejecutarPago: jest.fn().mockResolvedValue({ boldReferenceId: 'ref_1' }),
      consultarEstado: jest.fn(),
      reembolsar: jest.fn().mockResolvedValue({ refundId: 'rf_1' }),
      verificarFirmaWebhook: jest.fn().mockReturnValue(true),
    };
    botonPagoAdapter = {
      prepararDatosBoton: jest
        .fn()
        .mockReturnValue({ apiKey: 'api-key-boton', integritySignature: 'firma-integridad' }),
      verificarFirmaWebhook: jest.fn().mockReturnValue(false),
      consultarTransaccion: jest.fn(),
    };
    ofertasService = { aceptar: jest.fn().mockResolvedValue(undefined) };
    notificacionesService = {
      crear: jest.fn().mockResolvedValue(undefined),
      notificarAdmins: jest.fn().mockResolvedValue(undefined),
    };
    configService = { get: jest.fn().mockReturnValue('true') };

    realtime = { emitirA: jest.fn(), emitirAAdmins: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PagosService,
        { provide: getRepositoryToken(Pago), useValue: pagosRepo },
        { provide: getRepositoryToken(Oferta), useValue: ofertasRepo },
        { provide: getRepositoryToken(Solicitud), useValue: solicitudesRepo },
        { provide: PAYMENT_PROVIDER, useValue: paymentProvider },
        { provide: BOTON_PAGO_ADAPTER, useValue: botonPagoAdapter },
        { provide: OfertasService, useValue: ofertasService },
        { provide: NotificacionesService, useValue: notificacionesService },
        { provide: ConfigService, useValue: configService },
        { provide: RealtimeService, useValue: realtime },
      ],
    }).compile();

    service = module.get<PagosService>(PagosService);
  });

  describe('crearIntento', () => {
    const dto = { ofertaId: 'oferta-1', deviceFingerprint: { device_type: 'DESKTOP' } };

    it('lanza NotFoundException si la oferta no existe', async () => {
      ofertasRepo.findOne.mockResolvedValue(null);

      await expect(service.crearIntento(dto, 'cliente1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('cobra precio + tarifa con el snapshot de la oferta y guarda el desglose', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 150000,
        tarifaServicioPorcentaje: 1,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.crearIntento(dto, 'cliente1');

      expect(paymentProvider.crearIntento).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 151500 }),
      );
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 151500, montoBase: 150000, tarifaServicio: 1500 }),
      );
    });

    it('redondea la tarifa hacia arriba (150050 -> 1501 / 151551)', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 150050,
        tarifaServicioPorcentaje: 1,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.crearIntento(dto, 'cliente1');

      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 151551, montoBase: 150050, tarifaServicio: 1501 }),
      );
    });

    it('una oferta pre-lanzamiento (0%) se cobra exactamente a precio', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 150000,
        tarifaServicioPorcentaje: 0,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.crearIntento(dto, 'cliente1');

      expect(paymentProvider.crearIntento).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 150000 }),
      );
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 150000, montoBase: 150000, tarifaServicio: 0 }),
      );
    });

    it('lanza ConflictException si la oferta no está pendiente', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'aceptada',
        createdAt: diasAtras(1),
      });

      await expect(service.crearIntento(dto, 'cliente1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('lanza ConflictException si la oferta ya expiró', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(10),
      });

      await expect(service.crearIntento(dto, 'cliente1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('lanza ForbiddenException si el cliente no es dueño de la solicitud', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 100000,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'otro-cliente',
      });

      await expect(service.crearIntento(dto, 'cliente1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(paymentProvider.crearIntento).not.toHaveBeenCalled();
    });

    it('crea el intento en Bold y guarda el Pago en pendiente con el monto de la oferta', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 100000,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      const resultado = await service.crearIntento(dto, 'cliente1');

      expect(paymentProvider.crearIntento).toHaveBeenCalledWith({
        ofertaId: 'oferta-1',
        monto: 100000,
        deviceFingerprint: dto.deviceFingerprint,
      });
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          solicitudId: 'solicitud-1',
          ofertaId: 'oferta-1',
          monto: 100000,
          estado: 'pendiente',
          boldPaymentIntentId: 'pi_1',
        }),
      );
      expect(resultado).toEqual({ pagoId: 'pago-1' });
    });
  });

  describe('crearPagoBoton', () => {
    beforeEach(() => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 230000,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });
    });

    it('lanza ConflictException y no crea el Pago si FEATURE_BOTON_PAGOS está apagado', async () => {
      configService.get.mockReturnValue('false');

      await expect(
        service.crearPagoBoton('oferta-1', 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ofertasRepo.findOne).not.toHaveBeenCalled();
      expect(pagosRepo.save).not.toHaveBeenCalled();
    });

    it('lanza ConflictException si FEATURE_BOTON_PAGOS no está configurado en absoluto', async () => {
      configService.get.mockReturnValue(undefined);

      await expect(
        service.crearPagoBoton('oferta-1', 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('lanza NotFoundException si la oferta no existe, aunque el flag esté activo', async () => {
      ofertasRepo.findOne.mockResolvedValue(null);

      await expect(
        service.crearPagoBoton('oferta-1', 'cliente1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lanza ForbiddenException si el cliente no es dueño de la solicitud', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'otro-cliente',
      });

      await expect(
        service.crearPagoBoton('oferta-1', 'cliente1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(botonPagoAdapter.prepararDatosBoton).not.toHaveBeenCalled();
    });

    it('con el flag activo, pide los datos del botón con el monto de la oferta y crea el Pago con metodo boton y un ordenId', async () => {
      const resultado = await service.crearPagoBoton('oferta-1', 'cliente1');

      expect(botonPagoAdapter.prepararDatosBoton).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 230000, ordenId: expect.any(String) }),
      );
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          solicitudId: 'solicitud-1',
          ofertaId: 'oferta-1',
          monto: 230000,
          estado: 'pendiente',
          metodo: 'boton',
          ordenId: expect.any(String),
        }),
      );
      expect(resultado).toEqual({
        pagoId: 'pago-1',
        apiKey: 'api-key-boton',
        orderId: expect.any(String),
        amount: 230000,
        currency: 'COP',
        integritySignature: 'firma-integridad',
        description: expect.any(String),
      });
      expect(paymentProvider.crearIntento).not.toHaveBeenCalled();
    });

    it('con tarifa, firma y devuelve el total (la firma va sobre el total, no sobre el precio)', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 150000,
        tarifaServicioPorcentaje: 1,
      });

      const resultado = await service.crearPagoBoton('oferta-1', 'cliente1');

      expect(botonPagoAdapter.prepararDatosBoton).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 151500 }),
      );
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 151500, montoBase: 150000, tarifaServicio: 1500 }),
      );
      expect(resultado.amount).toBe(151500);
    });

    it('una oferta pre-lanzamiento (0%) se firma y cobra a precio', async () => {
      const resultado = await service.crearPagoBoton('oferta-1', 'cliente1');

      expect(botonPagoAdapter.prepararDatosBoton).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 230000 }),
      );
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ monto: 230000, montoBase: 230000, tarifaServicio: 0 }),
      );
      expect(resultado.amount).toBe(230000);
    });

    it('el orderId respondido coincide con el ordenId guardado en el Pago', async () => {
      const resultado = await service.crearPagoBoton('oferta-1', 'cliente1');

      const pagoGuardado = pagosRepo.save.mock.calls[0][0];
      expect(resultado.orderId).toBe(pagoGuardado.ordenId);
    });
  });

  describe('ejecutarPago', () => {
    const tarjetaDto = {
      tarjeta: { numero: '4111111111111111', vencimiento: '12/30', cvv: '123', titular: 'Juan' },
      deviceFingerprint: {},
    };

    it('lanza NotFoundException si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(
        service.ejecutarPago('pago-1', tarjetaDto, 'cliente1', '127.0.0.1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lanza NotFoundException si el pago no pertenece al cliente que llama', async () => {
      pagosRepo.findOne.mockResolvedValue({
        id: 'pago-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldPaymentIntentId: 'pi_1',
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'otro-cliente',
      });

      await expect(
        service.ejecutarPago('pago-1', tarjetaDto, 'cliente1', '127.0.0.1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(paymentProvider.ejecutarPago).not.toHaveBeenCalled();
    });

    it('lanza ConflictException si el pago ya fue procesado', async () => {
      pagosRepo.findOne.mockResolvedValue({
        id: 'pago-1',
        solicitudId: 'solicitud-1',
        estado: 'retenido',
        boldPaymentIntentId: 'pi_1',
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await expect(
        service.ejecutarPago('pago-1', tarjetaDto, 'cliente1', '127.0.0.1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('ejecuta el pago en Bold, completa el ip y guarda boldReferenceId sin cambiar el estado', async () => {
      const pago = {
        id: 'pago-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldPaymentIntentId: 'pi_1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      const resultado = await service.ejecutarPago(
        'pago-1',
        tarjetaDto,
        'cliente1',
        '200.1.2.3',
      );

      expect(paymentProvider.ejecutarPago).toHaveBeenCalledWith({
        boldPaymentIntentId: 'pi_1',
        tarjeta: tarjetaDto.tarjeta,
        deviceFingerprint: tarjetaDto.deviceFingerprint,
        ip: '200.1.2.3',
      });
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ boldReferenceId: 'ref_1', estado: 'pendiente' }),
      );
      expect(resultado).toEqual({ ok: true });
    });
  });

  describe('consultarEstado', () => {
    it('devuelve el estado solo desde la base de datos, sin llamar al provider', async () => {
      pagosRepo.findOne.mockResolvedValue({
        id: 'pago-1',
        solicitudId: 'solicitud-1',
        estado: 'retenido',
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      const resultado = await service.consultarEstado('pago-1', 'cliente1');

      expect(resultado).toEqual({ estado: 'retenido' });
      expect(paymentProvider.consultarEstado).not.toHaveBeenCalled();
    });
  });

  describe('reembolsar', () => {
    it('lanza NotFoundException si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(service.reembolsar('pago-1', 'motivo')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('lanza ConflictException si el pago no tiene boldReferenceId', async () => {
      pagosRepo.findOne.mockResolvedValue({ id: 'pago-1', boldReferenceId: null });

      await expect(service.reembolsar('pago-1', 'motivo')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('llama al provider y marca el pago como reembolsado', async () => {
      pagosRepo.findOne.mockResolvedValue({ id: 'pago-1', boldReferenceId: 'ref_1' });

      const resultado = await service.reembolsar('pago-1', 'motivo');

      expect(paymentProvider.reembolsar).toHaveBeenCalledWith({
        boldReferenceId: 'ref_1',
        motivo: 'motivo',
      });
      expect(resultado.estado).toBe('reembolsado');
    });
  });

  describe('marcarEstado', () => {
    it('lanza NotFoundException si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(service.marcarEstado('pago-1', 'liberado')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('actualiza el estado sin llamar al provider', async () => {
      pagosRepo.findOne.mockResolvedValue({ id: 'pago-1', estado: 'retenido' });

      const resultado = await service.marcarEstado('pago-1', 'liberado');

      expect(resultado.estado).toBe('liberado');
      expect(paymentProvider.reembolsar).not.toHaveBeenCalled();
    });
  });

  describe('procesarWebhook', () => {
    const rawBody = Buffer.from('{}');

    it('lanza UnauthorizedException si la firma no valida contra ninguna de las dos llaves', async () => {
      paymentProvider.verificarFirmaWebhook.mockReturnValue(false);
      botonPagoAdapter.verificarFirmaWebhook.mockReturnValue(false);

      await expect(
        service.procesarWebhook(rawBody, 'firma-mala', { type: 'SALE_APPROVED' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(pagosRepo.findOne).not.toHaveBeenCalled();
    });

    it('acepta el webhook si la firma valida con la llave de Botón de pagos, aunque la de API Pagos en Línea no valide', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        metodo: 'boton',
        ordenId: 'orden-1',
        boldReferenceId: 'ref-1',
      };
      paymentProvider.verificarFirmaWebhook.mockReturnValue(false);
      botonPagoAdapter.verificarFirmaWebhook.mockReturnValue(true);
      pagosRepo.findOne.mockResolvedValue(pago);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.procesarWebhook(rawBody, 'firma-boton-valida', {
        type: 'SALE_APPROVED',
        data: { payment_id: 'ref-1' },
      });

      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        expect.objectContaining({ estado: 'retenido' }),
      );
    });

    it('localiza el Pago primero por ordenId (metadata.reference) y guarda el payment_id real para trazabilidad', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        metodo: 'boton',
        ordenId: 'orden-abc',
        boldReferenceId: undefined,
      };
      botonPagoAdapter.verificarFirmaWebhook.mockReturnValue(true);
      pagosRepo.findOne.mockResolvedValueOnce(pago); // por ordenId
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.procesarWebhook(rawBody, 'firma-boton-valida', {
        type: 'SALE_APPROVED',
        data: { payment_id: 'payment-id-real-de-bold', metadata: { reference: 'orden-abc' } },
      });

      expect(pagosRepo.findOne).toHaveBeenNthCalledWith(1, {
        where: { ordenId: 'orden-abc' },
      });
      expect(pagosRepo.findOne).not.toHaveBeenCalledWith({
        where: { boldReferenceId: 'payment-id-real-de-bold' },
      });
      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        expect.objectContaining({
          boldReferenceId: 'payment-id-real-de-bold',
          estado: 'retenido',
        }),
      );
    });

    it('si la referencia no corresponde a ningún Pago, busca por payment_id (API Pagos en Línea)', async () => {
      pagosRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      await service.procesarWebhook(rawBody, 'firma', {
        type: 'SALE_APPROVED',
        data: { payment_id: 'pid-1', metadata: { reference: 'ref-ajena' } },
      });
      expect(pagosRepo.findOne).toHaveBeenNthCalledWith(1, { where: { ordenId: 'ref-ajena' } });
      expect(pagosRepo.findOne).toHaveBeenNthCalledWith(2, { where: { boldReferenceId: 'pid-1' } });
    });

    describe('BOLD_MODO_PRUEBAS (webhooks de prueba firmados con llave vacía)', () => {
      const cuerpo = Buffer.from(
        JSON.stringify({ type: 'SALE_APPROVED', data: { payment_id: 'XXXX' } }),
      );
      const firmaVacia = createHmac('sha256', '').update(cuerpo.toString('base64')).digest('hex');

      beforeEach(() => {
        paymentProvider.verificarFirmaWebhook.mockReturnValue(false);
        botonPagoAdapter.verificarFirmaWebhook.mockReturnValue(false);
      });

      it('con BOLD_MODO_PRUEBAS=true acepta la firma con llave vacía', async () => {
        configService.get.mockImplementation((k: string) =>
          k === 'BOLD_MODO_PRUEBAS' ? 'true' : undefined,
        );
        pagosRepo.findOne.mockResolvedValue(null);
        await expect(
          service.procesarWebhook(cuerpo, firmaVacia, { type: 'SALE_APPROVED', data: { payment_id: 'XXXX' } }),
        ).resolves.toEqual({ resultado: 'pago_desconocido', pagoId: null });
      });

      it.each([undefined, 'false', 'TRUE', '1'])(
        'con BOLD_MODO_PRUEBAS=%p la rechaza con 401',
        async (valor) => {
          configService.get.mockImplementation((k: string) =>
            k === 'BOLD_MODO_PRUEBAS' ? valor : undefined,
          );
          await expect(
            service.procesarWebhook(cuerpo, firmaVacia, { type: 'SALE_APPROVED' }),
          ).rejects.toBeInstanceOf(UnauthorizedException);
        },
      );

      it('en modo pruebas una firma cualquiera sigue siendo rechazada', async () => {
        configService.get.mockImplementation((k: string) =>
          k === 'BOLD_MODO_PRUEBAS' ? 'true' : undefined,
        );
        await expect(
          service.procesarWebhook(cuerpo, 'firma-inventada', { type: 'SALE_APPROVED' }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      });
    });

    it('ignora silenciosamente un evento sin payment_id ni metadata.reference', async () => {
      botonPagoAdapter.verificarFirmaWebhook.mockReturnValue(true);

      await expect(
        service.procesarWebhook(rawBody, 'firma-boton-valida', {
          type: 'SALE_APPROVED',
          data: {},
        }),
      ).resolves.toEqual({ resultado: 'sin_identificador', pagoId: null });
      expect(pagosRepo.findOne).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('ignora silenciosamente un evento SALE_APPROVED para un payment_id desconocido', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(
        service.procesarWebhook(rawBody, 'firma-buena', {
          type: 'SALE_APPROVED',
          data: { payment_id: 'ref-desconocida' },
        }),
      ).resolves.toEqual({ resultado: 'pago_desconocido', pagoId: null });
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('SALE_APPROVED marca el pago retenido, acepta la oferta y notifica al cliente', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldReferenceId: 'ref-1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.procesarWebhook(rawBody, 'firma-buena', {
        type: 'SALE_APPROVED',
        data: { payment_id: 'ref-1' },
      });

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        expect.objectContaining({ estado: 'retenido' }),
      );
      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'pago_aprobado',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('SALE_APPROVED: si ofertasService.aceptar() rechaza, el pago queda en pendiente_reconciliacion_manual (no retenido) y no se propaga el error', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldReferenceId: 'ref-1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });
      ofertasService.aceptar.mockRejectedValue(
        new Error('Esta oferta ya expiró y no puede aceptarse'),
      );

      await expect(
        service.procesarWebhook(rawBody, 'firma-buena', {
          type: 'SALE_APPROVED',
          data: { payment_id: 'ref-1' },
        }),
      ).resolves.toEqual({ resultado: 'aplicado', pagoId: 'pago-1' });

      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
        expect.objectContaining({
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'fallo_aceptar',
          estadoAntesConciliacion: 'pendiente',
        }),
      );
      // El cobro sí ocurrió, pero la oferta nunca quedó confirmada — no
      // corresponde notificar "pago aprobado, oferta confirmada".
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('SALE_REJECTED marca el pago rechazado, NO acepta la oferta, y notifica al cliente', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldReferenceId: 'ref-1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });

      await service.procesarWebhook(rawBody, 'firma-buena', {
        type: 'SALE_REJECTED',
        data: { payment_id: 'ref-1' },
      });

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        expect.objectContaining({ estado: 'rechazado' }),
      );
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'pago_rechazado',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('es idempotente: un SALE_APPROVED repetido sobre un pago ya retenido no vuelve a aceptar la oferta', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'retenido',
        boldReferenceId: 'ref-1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);

      await service.procesarWebhook(rawBody, 'firma-buena', {
        type: 'SALE_APPROVED',
        data: { payment_id: 'ref-1' },
      });

      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('ignora un tipo de evento desconocido sin tocar el pago', async () => {
      const pago = {
        id: 'pago-1',
        ofertaId: 'oferta-1',
        solicitudId: 'solicitud-1',
        estado: 'pendiente',
        boldReferenceId: 'ref-1',
      };
      pagosRepo.findOne.mockResolvedValue(pago);

      await service.procesarWebhook(rawBody, 'firma-buena', {
        type: 'VOID_APPROVED',
        data: { payment_id: 'ref-1' },
      });

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });
  });
  // ---------------------------------------------------------------------
  // Monitoreo de pagos sin confirmar
  // ---------------------------------------------------------------------
  const haceMin = (min: number) => new Date(Date.now() - min * 60 * 1000);
  const mkPago = (over: Record<string, any> = {}) => ({
    id: 'pago-1',
    solicitudId: 'solicitud-1',
    ofertaId: 'oferta-1',
    monto: 100000,
    estado: 'pendiente',
    metodo: 'api_pagos_en_linea',
    boldReferenceId: 'ref-1',
    createdAt: haceMin(20),
    ...over,
  });

  describe('esCandidatoSinConfirmar', () => {
    const ahora = new Date();
    const c = (pago: any, otros: any[] = []) =>
      esCandidatoSinConfirmar(pago as any, [pago, ...otros] as any, ahora);

    it('api con boldReferenceId y más de 10 min es candidato', () => {
      expect(c(mkPago())).toBe(true);
    });
    it('no es candidato con menos de 10 min', () => {
      expect(c(mkPago({ createdAt: haceMin(5) }))).toBe(false);
    });
    it('api sin boldReferenceId es un intento abandonado', () => {
      expect(c(mkPago({ boldReferenceId: undefined }))).toBe(false);
    });
    it('no es candidato si no está pendiente', () => {
      expect(c(mkPago({ estado: 'sin_confirmar' }))).toBe(false);
      expect(c(mkPago({ estado: 'retenido' }))).toBe(false);
    });
    it('boton: solo el pendiente más reciente de la oferta', () => {
      const viejo = mkPago({ id: 'a', metodo: 'boton', boldReferenceId: undefined, createdAt: haceMin(40) });
      const nuevo = mkPago({ id: 'b', metodo: 'boton', boldReferenceId: undefined, createdAt: haceMin(20) });
      expect(c(viejo, [nuevo])).toBe(false);
      expect(c(nuevo, [viejo])).toBe(true);
    });
    it('con otro pago retenido en la oferta se ignora, salvo que tenga boldReferenceId', () => {
      const retenido = mkPago({ id: 'r', estado: 'retenido' });
      expect(
        c(mkPago({ metodo: 'boton', boldReferenceId: undefined }), [retenido]),
      ).toBe(false);
      expect(c(mkPago({ id: 'x', boldReferenceId: 'ref-x' }), [retenido])).toBe(true);
    });
  });

  describe('validarOfertaParaPago: bloqueo por pago sin_confirmar', () => {
    const preparar = () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 100000,
      });
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));
    };
    const mensaje =
      'Ya hay un pago en verificación para esta oferta. Espera a que lo confirmemos antes de intentarlo de nuevo.';

    it('crearIntento responde 409 con el mensaje exacto y no llama a Bold', async () => {
      preparar();
      await expect(
        service.crearIntento({ ofertaId: 'oferta-1', deviceFingerprint: {} } as any, 'cliente1'),
      ).rejects.toThrow(mensaje);
      expect(paymentProvider.crearIntento).not.toHaveBeenCalled();
    });

    it('crearPagoBoton responde 409 y no crea el Pago', async () => {
      preparar();
      await expect(service.crearPagoBoton('oferta-1', 'cliente1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(pagosRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('marcarPagosSinConfirmar', () => {
    beforeEach(() => {
      solicitudesRepo.find.mockResolvedValue([
        { id: 'solicitud-1', clienteUsername: 'cliente1' },
      ]);
      ofertasRepo.find.mockResolvedValue([
        { id: 'oferta-1', trabajadorUsername: 'trabajador1' },
      ]);
    });

    it('marca el candidato y notifica a admins, cliente y trabajador una vez', async () => {
      const pago = mkPago();
      pagosRepo.find.mockResolvedValue([pago]);

      const n = await service.marcarPagosSinConfirmar();

      expect(n).toBe(1);
      expect(pagosRepo.update).toHaveBeenCalledWith(
        { id: 'pago-1', estado: 'pendiente' },
        { estado: 'sin_confirmar' },
      );
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledTimes(1);
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_sin_confirmar_admin',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'pago_sin_confirmar',
        expect.stringContaining('No lo reintentes'),
        'solicitud-1',
        'pago',
        'pago-1',
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'pago_sin_confirmar',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('no marca ni notifica pagos no candidatos', async () => {
      pagosRepo.find.mockResolvedValue([
        mkPago({ boldReferenceId: undefined }),
        mkPago({ id: 'reciente', createdAt: haceMin(2) }),
      ]);

      expect(await service.marcarPagosSinConfirmar()).toBe(0);
      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('si otro proceso ya lo cambió (affected 0) no notifica', async () => {
      pagosRepo.find.mockResolvedValue([mkPago()]);
      pagosRepo.update.mockResolvedValue({ affected: 0 });

      expect(await service.marcarPagosSinConfirmar()).toBe(0);
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('no vuelve a marcar un pago ya sin_confirmar (la consulta solo trae pendientes)', async () => {
      pagosRepo.find.mockResolvedValue([]);
      expect(await service.marcarPagosSinConfirmar()).toBe(0);
      expect(pagosRepo.find).toHaveBeenCalledWith({ where: { estado: 'pendiente' } });
    });
  });

  describe('MonitoreoPagosJob', () => {
    it('con el flag apagado o ausente no hace nada', async () => {
      const marcar = jest.fn();
      for (const valor of [undefined, 'false', 'TRUE', '1']) {
        const cfg = { get: jest.fn().mockReturnValue(valor) };
        await new MonitoreoPagosJob({ marcarPagosSinConfirmar: marcar } as any, cfg as any).ejecutar();
      }
      expect(marcar).not.toHaveBeenCalled();
    });

    it('con MONITOREO_PAGOS_ACTIVO=true delega en el service y no propaga errores', async () => {
      const cfg = { get: jest.fn().mockReturnValue('true') };
      const marcar = jest.fn().mockRejectedValue(new Error('boom'));
      await expect(
        new MonitoreoPagosJob({ marcarPagosSinConfirmar: marcar } as any, cfg as any).ejecutar(),
      ).resolves.toBeUndefined();
      expect(cfg.get).toHaveBeenCalledWith('MONITOREO_PAGOS_ACTIVO');
      expect(marcar).toHaveBeenCalled();
    });
  });

  describe('listarPorResolver', () => {
    it('devuelve sin_confirmar + pendientes candidatos, más viejo primero, con cliente y trabajador', async () => {
      const sinConf = mkPago({ id: 'a', estado: 'sin_confirmar', createdAt: haceMin(60) });
      const cand = mkPago({ id: 'b', createdAt: haceMin(30) });
      const abandonado = mkPago({ id: 'c', boldReferenceId: undefined, createdAt: haceMin(90) });
      pagosRepo.find.mockImplementation(({ where }: any) => {
        if (where.estado === 'sin_confirmar') return Promise.resolve([sinConf]);
        if (where.estado === 'pendiente') return Promise.resolve([cand, abandonado]);
        return Promise.resolve([sinConf, cand, abandonado]);
      });
      ofertasRepo.find.mockResolvedValue([{ id: 'oferta-1', trabajadorUsername: 'trabajador1' }]);
      solicitudesRepo.find.mockResolvedValue([{ id: 'solicitud-1', clienteUsername: 'cliente1' }]);

      const res = await service.listarPorResolver();

      expect(res.map((r) => r.id)).toEqual(['a', 'b']);
      expect(Object.keys(res[0]).sort()).toEqual(
        [
          'boldReferenceId', 'clienteUsername', 'createdAt', 'estado', 'id', 'metodo',
          'monto', 'montoBase', 'ofertaId', 'ordenId', 'solicitudId', 'tarifaServicio',
          'trabajadorUsername',
        ].sort(),
      );
      expect(res[0]).toMatchObject({ clienteUsername: 'cliente1', trabajadorUsername: 'trabajador1' });
      expect(ofertasRepo.find).toHaveBeenCalledTimes(1);
      expect(solicitudesRepo.find).toHaveBeenCalledTimes(1);
    });
  });

  describe('desgloseAdminPorSolicitud', () => {
    it('devuelve el desglose del pago de la solicitud', async () => {
      pagosRepo.findOne.mockResolvedValue(
        mkPago({ id: 'p1', monto: 151500, montoBase: 150000, tarifaServicio: 1500 }),
      );

      const res = await service.desgloseAdminPorSolicitud('solicitud-1');

      expect(res).toEqual({
        id: 'p1',
        estado: 'pendiente',
        metodo: 'api_pagos_en_linea',
        monto: 151500,
        montoBase: 150000,
        tarifaServicio: 1500,
        origenConciliacion: null,
        estadoAntesConciliacion: null,
        conciliadoPor: null,
        conciliadoEn: null,
        resultadoConciliacion: null,
        montoDevueltoCliente: null,
        montoPagadoTrabajador: null,
        montoRetenidoObraRed: null,
        referenciaConciliacion: null,
        notaConciliacion: null,
      });
    });

    it('devuelve null si la solicitud no tiene pago', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      expect(await service.desgloseAdminPorSolicitud('solicitud-1')).toBeNull();
    });
  });

  describe('resolverManual', () => {
    beforeEach(() => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });
    });

    it('404 si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);
      await expect(service.resolverManual('x', 'aprobado', 'admin1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('409 sin efectos si el pago no es sin_confirmar ni candidato', async () => {
      for (const pago of [
        mkPago({ estado: 'retenido' }),
        mkPago({ createdAt: haceMin(2) }),
        mkPago({ boldReferenceId: undefined }),
      ]) {
        pagosRepo.findOne.mockResolvedValue(pago);
        pagosRepo.find.mockResolvedValue([pago]);
        await expect(
          service.resolverManual('pago-1', 'aprobado', 'admin1'),
        ).rejects.toBeInstanceOf(ConflictException);
      }
      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('aprobado: reclama a retenido con auditoría, acepta la oferta y notifica pago_aprobado', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));

      const res = await service.resolverManual('pago-1', 'aprobado', 'admin1');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        { id: 'pago-1', estado: expect.anything() },
        expect.objectContaining({
          estado: 'retenido',
          resueltoManualmentePor: 'admin1',
          resolucionManual: 'aprobado',
          resueltoManualmenteEn: expect.any(Date),
        }),
      );
      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1', 'pago_aprobado', expect.any(String), 'solicitud-1', 'pago', 'pago-1',
      );
      expect(res.estado).toBe('retenido');
    });

    it('aprobado sobre un pendiente candidato también funciona', async () => {
      const pago = mkPago();
      pagosRepo.findOne.mockResolvedValue(pago);
      pagosRepo.find.mockResolvedValue([pago]);

      const res = await service.resolverManual('pago-1', 'aprobado', 'admin1');
      expect(res.estado).toBe('retenido');
    });

    it('aprobado: si aceptar falla queda pendiente_reconciliacion_manual con la auditoría', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));
      ofertasService.aceptar.mockRejectedValue(new Error('expirada'));

      const res = await service.resolverManual('pago-1', 'aprobado', 'admin1');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
        expect.objectContaining({
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'fallo_aceptar',
          estadoAntesConciliacion: 'sin_confirmar',
        }),
      );
      expect(res.estado).toBe('pendiente_reconciliacion_manual');
      expect(res.resolucionManual).toBe('aprobado');
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('rechazado: reclama a rechazado, no acepta oferta y notifica pago_rechazado', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));

      const res = await service.resolverManual('pago-1', 'rechazado', 'admin1');

      expect(res).toMatchObject({ estado: 'rechazado', resolucionManual: 'rechazado' });
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1', 'pago_rechazado', expect.any(String), 'solicitud-1', 'pago', 'pago-1',
      );
    });

    it('carrera perdida (affected 0): 409 y sin efectos secundarios', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));
      pagosRepo.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.resolverManual('pago-1', 'aprobado', 'admin1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });
  });

  describe('procesarWebhook sobre pagos sin_confirmar / resueltos manualmente', () => {
    const rawBody = Buffer.from('{}');
    const hook = (type: string, payment_id = 'ref-1') =>
      service.procesarWebhook(rawBody, 'firma', { type, data: { payment_id } });

    beforeEach(() => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
      });
    });

    it('un pago sin_confirmar se resuelve igual que uno pendiente', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));

      await hook('SALE_APPROVED');

      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ estado: 'retenido' }),
      );
    });

    it('manual aprobado + SALE_APPROVED: idempotente, 200, guarda boldReferenceId si faltaba', async () => {
      pagosRepo.findOne.mockResolvedValue(
        mkPago({
          estado: 'retenido',
          boldReferenceId: undefined,
          resueltoManualmentePor: 'admin1',
          resolucionManual: 'aprobado',
        }),
      );

      await hook('SALE_APPROVED', 'ref-nuevo');

      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(pagosRepo.update).toHaveBeenCalledWith(
        { id: 'pago-1' },
        { boldReferenceId: 'ref-nuevo' },
      );
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('manual rechazado + SALE_REJECTED: se ignora sin tocar nada', async () => {
      pagosRepo.findOne.mockResolvedValue(
        mkPago({ estado: 'rechazado', resueltoManualmentePor: 'admin1', resolucionManual: 'rechazado' }),
      );

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it.each([
      ['aprobado', 'SALE_REJECTED', 'retenido'],
      ['rechazado', 'SALE_APPROVED', 'rechazado'],
    ])(
      'manual %s + %s contradice: pendiente_reconciliacion_manual, conflictoWebhook, aviso a admins, sin aceptar ni revertir',
      async (resolucion, tipo, estado) => {
        pagosRepo.findOne.mockResolvedValue(
          mkPago({ estado, resueltoManualmentePor: 'admin1', resolucionManual: resolucion }),
        );

        await expect(hook(tipo)).resolves.toEqual({ resultado: 'tras_resolucion_manual', pagoId: 'pago-1' });

        expect(pagosRepo.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
          expect.objectContaining({
            estado: 'pendiente_reconciliacion_manual',
            conflictoWebhook: tipo,
            origenConciliacion: 'conflicto_webhook',
            estadoAntesConciliacion: estado,
          }),
        );
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'pago_conflicto_webhook_admin',
          expect.any(String),
          'solicitud-1',
          'pago',
          'pago-1',
        );
        expect(ofertasService.aceptar).not.toHaveBeenCalled();
      },
    );

    it('un webhook contradictorio repetido no vuelve a avisar', async () => {
      pagosRepo.findOne.mockResolvedValue(
        mkPago({
          estado: 'pendiente_reconciliacion_manual',
          resueltoManualmentePor: 'admin1',
          resolucionManual: 'aprobado',
          conflictoWebhook: 'SALE_REJECTED',
        }),
      );

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('si el webhook pierde la carrera contra una resolución manual, recarga y aplica las reglas de conflicto', async () => {
      pagosRepo.findOne
        .mockResolvedValueOnce(mkPago({ estado: 'sin_confirmar' })) // lectura inicial
        .mockResolvedValueOnce(
          mkPago({ estado: 'retenido', resueltoManualmentePor: 'admin1', resolucionManual: 'aprobado' }),
        ); // recarga
      pagosRepo.update.mockResolvedValueOnce({ affected: 0 }); // reclamo perdido

      await hook('SALE_REJECTED');

      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_conflicto_webhook_admin',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });
  });

  describe('webhook tardío sobre solicitud cancelada o con soft delete', () => {
    const rawBody = Buffer.from('{}');
    const hook = (type: string, payment_id = 'ref-1') =>
      service.procesarWebhook(rawBody, 'firma', { type, data: { payment_id } });

    const solicitudCancelada = { id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'cancelado' };
    const solicitudSoftDeleted = {
      id: 'solicitud-1',
      clienteUsername: 'cliente1',
      estado: 'publicado',
      deletedAt: new Date(),
    };

    it.each([
      ['cancelado', solicitudCancelada],
      ['soft-deleted', solicitudSoftDeleted],
    ])('carga la solicitud con withDeleted (%s)', async (_n, solicitud) => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente_reconciliacion_manual' }));
      solicitudesRepo.findOne.mockResolvedValue(solicitud);

      await hook('SALE_APPROVED');

      expect(solicitudesRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'solicitud-1' },
        withDeleted: true,
      });
    });

    it.each([
      ['cancelado', solicitudCancelada],
      ['soft-deleted', solicitudSoftDeleted],
    ])(
      '%s + SALE_APPROVED: nunca acepta, registra el evento, avisa a admins que Bold cobró y responde OK',
      async (_n, solicitud) => {
        pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente_reconciliacion_manual', boldReferenceId: undefined }));
        solicitudesRepo.findOne.mockResolvedValue(solicitud);

        await expect(hook('SALE_APPROVED', 'ref-nuevo')).resolves.toEqual({ resultado: 'solicitud_cancelada', pagoId: 'pago-1' });

        expect(ofertasService.aceptar).not.toHaveBeenCalled();
        expect(pagosRepo.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'pago-1' }),
          { eventoWebhookTrasCancelacion: 'SALE_APPROVED', boldReferenceId: 'ref-nuevo' },
        );
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'pago_solicitud_cancelada_admin',
          expect.stringContaining('Bold cobró un pago de una solicitud cancelada: hay que reembolsar a mano'),
          'solicitud-1',
          'pago',
          'pago-1',
        );
        expect(notificacionesService.crear).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['cancelado', solicitudCancelada],
      ['soft-deleted', solicitudSoftDeleted],
    ])('%s + SALE_REJECTED: avisa que no hubo cobro y no acepta', async (_n, solicitud) => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente_reconciliacion_manual' }));
      solicitudesRepo.findOne.mockResolvedValue(solicitud);

      await hook('SALE_REJECTED');

      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_solicitud_cancelada_admin',
        expect.stringContaining('no hubo cobro, se puede cerrar sin reembolso'),
        'solicitud-1',
        'pago',
        'pago-1',
      );
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ eventoWebhookTrasCancelacion: 'SALE_REJECTED' }),
      );
    });

    it('un pago aún pendiente/sin_confirmar pasa a pendiente_reconciliacion_manual con update condicional', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'sin_confirmar' }));
      solicitudesRepo.findOne.mockResolvedValue(solicitudCancelada);

      await hook('SALE_APPROVED');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
        {
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'webhook_tras_cancelacion',
          estadoAntesConciliacion: 'sin_confirmar',
        },
      );
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('idempotente: si el evento ya estaba registrado (update no afecta filas) no vuelve a avisar', async () => {
      pagosRepo.findOne.mockResolvedValue(
        mkPago({ estado: 'pendiente_reconciliacion_manual', eventoWebhookTrasCancelacion: 'SALE_APPROVED' }),
      );
      solicitudesRepo.findOne.mockResolvedValue(solicitudCancelada);
      pagosRepo.update.mockResolvedValue({ affected: 0 });

      await hook('SALE_APPROVED');

      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('un pago ya rechazado/liberado no se concilia por la cancelación', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'rechazado' }));
      solicitudesRepo.findOne.mockResolvedValue(solicitudCancelada);

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('eventos que no son SALE_* se ignoran', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente_reconciliacion_manual' }));
      solicitudesRepo.findOne.mockResolvedValue(solicitudCancelada);

      await hook('OTRO');

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('perder el reclamo del pago porque la cancelación ganó la carrera: aplica la rama de solicitud cancelada', async () => {
      pagosRepo.findOne
        .mockResolvedValueOnce(mkPago({ estado: 'pendiente' })) // lectura inicial
        .mockResolvedValueOnce(mkPago({ estado: 'pendiente_reconciliacion_manual' })); // recarga
      solicitudesRepo.findOne
        .mockResolvedValueOnce({ id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' }) // aún vigente
        .mockResolvedValueOnce(solicitudCancelada); // tras perder el reclamo
      pagosRepo.update.mockResolvedValueOnce({ affected: 0 }); // reclamo perdido

      await hook('SALE_APPROVED');

      expect(ofertasService.aceptar).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_solicitud_cancelada_admin',
        expect.stringContaining('Bold cobró'),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('fallback de aplicarResultado: si aceptar falla porque la solicitud quedó cancelada, queda en manual, registra el evento y avisa a admins', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente' }));
      solicitudesRepo.findOne
        .mockResolvedValueOnce({ id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' }) // chequeo previo
        .mockResolvedValueOnce({ id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' }) // emitirEstadoPago (marcarParaConciliacion)
        .mockResolvedValueOnce(solicitudSoftDeleted); // tras fallar aceptar
      ofertasService.aceptar.mockRejectedValue(new NotFoundException('Solicitud no encontrada'));

      await hook('SALE_APPROVED');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
        expect.objectContaining({
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'fallo_aceptar',
          estadoAntesConciliacion: 'pendiente',
        }),
      );
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        { eventoWebhookTrasCancelacion: 'SALE_APPROVED' },
      );
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_solicitud_cancelada_admin',
        expect.stringContaining('Bold cobró'),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('fallback de aplicarResultado por otra causa (oferta expirada): no avisa como solicitud cancelada', async () => {
      pagosRepo.findOne.mockResolvedValue(mkPago({ estado: 'pendiente' }));
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' });
      ofertasService.aceptar.mockRejectedValue(new ConflictException('expiró'));

      await hook('SALE_APPROVED');

      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });
  });

  describe('validarOfertaParaPago: solicitud cancelada', () => {
    it('crearIntento y crearPagoBoton responden 409 si la solicitud está cancelada', async () => {
      ofertasRepo.findOne.mockResolvedValue({
        id: 'oferta-1',
        estado: 'pendiente',
        createdAt: diasAtras(1),
        solicitudId: 'solicitud-1',
        precio: 100000,
      });
      pagosRepo.findOne.mockResolvedValue(null);
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'cancelado',
      });

      await expect(
        service.crearIntento({ ofertaId: 'oferta-1', deviceFingerprint: {} } as any, 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(service.crearPagoBoton('oferta-1', 'cliente1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(paymentProvider.crearIntento).not.toHaveBeenCalled();
      expect(pagosRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('moverAConciliacionPorCancelacion', () => {
    const mkManager = (pagos: any[], affected = 1) => ({
      find: jest.fn().mockResolvedValue(pagos),
      update: jest.fn().mockResolvedValue({ affected }),
    });

    it('busca pagos pendiente/sin_confirmar/retenido, registra origen y estado previo y devuelve cuántos movió', async () => {
      const manager = mkManager([mkPago({ estado: 'retenido' })]);

      const n = await service.moverAConciliacionPorCancelacion(manager as any, 'solicitud-1');

      expect(n).toBe(1);
      expect(manager.find).toHaveBeenCalledWith(
        Pago,
        expect.objectContaining({ where: expect.objectContaining({ solicitudId: 'solicitud-1' }) }),
      );
      expect(manager.update).toHaveBeenCalledWith(
        Pago,
        expect.objectContaining({ id: 'pago-1', estado: expect.anything() }),
        {
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'cancelacion',
          estadoAntesConciliacion: 'retenido',
        },
      );
    });

    it('registra el origen abandono cuando se le pide', async () => {
      const manager = mkManager([mkPago({ estado: 'retenido' })]);

      await service.moverAConciliacionPorCancelacion(manager as any, 'solicitud-1', 'abandono');

      expect(manager.update).toHaveBeenCalledWith(
        Pago,
        expect.anything(),
        expect.objectContaining({ origenConciliacion: 'abandono' }),
      );
    });

    it('conserva el origen y el estado previo si el pago ya los tenía', async () => {
      const manager = mkManager([
        mkPago({ estado: 'pendiente', origenConciliacion: 'fallo_aceptar', estadoAntesConciliacion: 'sin_confirmar' }),
      ]);

      await service.moverAConciliacionPorCancelacion(manager as any, 'solicitud-1');

      expect(manager.update).toHaveBeenCalledWith(
        Pago,
        expect.anything(),
        expect.objectContaining({
          origenConciliacion: 'fallo_aceptar',
          estadoAntesConciliacion: 'sin_confirmar',
        }),
      );
    });

    it('devuelve 0 si no había ningún pago en esos estados', async () => {
      const manager = mkManager([]);

      await expect(service.moverAConciliacionPorCancelacion(manager as any, 's')).resolves.toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('no cuenta un pago cuyo UPDATE condicional no afectó fila', async () => {
      const manager = mkManager([mkPago({ estado: 'pendiente' })], 0);

      await expect(service.moverAConciliacionPorCancelacion(manager as any, 's')).resolves.toBe(0);
    });
  });

  describe('marcarParaConciliacion', () => {
    it('fija origen y estado previo desde el pago cuando no los tenía', async () => {
      const ok = await service.marcarParaConciliacion(mkPago({ estado: 'retenido' }) as any, 'disputa_mitad', {
        desde: ['retenido'],
      });

      expect(ok).toBe(true);
      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'pago-1' }),
        {
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'disputa_mitad',
          estadoAntesConciliacion: 'retenido',
        },
      );
    });

    it('devuelve false si el UPDATE condicional no afecta fila', async () => {
      pagosRepo.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.marcarParaConciliacion(mkPago() as any, 'cancelacion', { desde: ['pendiente'] }),
      ).resolves.toBe(false);
    });
  });

  // ---------------------------------------------------------------------
  // Conciliación manual
  // ---------------------------------------------------------------------
  describe('listarPorConciliar', () => {
    it('devuelve [] sin consultar ofertas ni solicitudes si no hay pagos', async () => {
      pagosRepo.find.mockResolvedValue([]);

      await expect(service.listarPorConciliar()).resolves.toEqual([]);
      expect(ofertasRepo.find).not.toHaveBeenCalled();
      expect(solicitudesRepo.find).not.toHaveBeenCalled();
    });

    it('lista por createdAt ascendente, carga contexto en lote (withDeleted) y deriva cobroConfirmado', async () => {
      pagosRepo.find.mockResolvedValue([
        mkPago({
          id: 'p1',
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'cancelacion',
          estadoAntesConciliacion: 'retenido',
          montoBase: 99000,
          tarifaServicio: 1000,
          updatedAt: new Date(),
        }),
        mkPago({
          id: 'p2',
          solicitudId: 'solicitud-2',
          ofertaId: 'oferta-2',
          estado: 'pendiente_reconciliacion_manual',
          origenConciliacion: 'abandono',
          estadoAntesConciliacion: 'pendiente',
        }),
      ]);
      ofertasRepo.find.mockResolvedValue([
        { id: 'oferta-1', trabajadorUsername: 'trab1' },
        { id: 'oferta-2', trabajadorUsername: 'trab2', motivoAbandono: 'enfermedad', motivoAbandonoDetalle: 'x' },
      ]);
      solicitudesRepo.find.mockResolvedValue([
        { id: 'solicitud-1', clienteUsername: 'cli1', canceladaPor: 'cli1', canceladaRol: 'cliente', motivoCancelacion: 'cambio_de_planes', deletedAt: new Date() },
        { id: 'solicitud-2', clienteUsername: 'cli2', resolucionDisputa: 'mitad' },
      ]);

      const res = await service.listarPorConciliar();

      expect(pagosRepo.find).toHaveBeenCalledWith({
        where: { estado: 'pendiente_reconciliacion_manual' },
        order: { createdAt: 'ASC' },
      });
      expect(solicitudesRepo.find).toHaveBeenCalledTimes(1);
      expect(solicitudesRepo.find).toHaveBeenCalledWith(expect.objectContaining({ withDeleted: true }));
      expect(ofertasRepo.find).toHaveBeenCalledTimes(1);
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({
        id: 'p1',
        solicitudEliminada: true,
        clienteUsername: 'cli1',
        trabajadorUsername: 'trab1',
        origenConciliacion: 'cancelacion',
        cobroConfirmado: 'si',
        contexto: expect.objectContaining({ canceladaPor: 'cli1', canceladaRol: 'cliente' }),
      });
      expect(res[1]).toMatchObject({
        id: 'p2',
        solicitudEliminada: false,
        trabajadorUsername: 'trab2',
        cobroConfirmado: 'desconocido',
        contexto: expect.objectContaining({ motivoAbandono: 'enfermedad', resolucionDisputa: 'mitad' }),
      });
    });
  });

  describe('derivarCobroConfirmado', () => {
    it.each([
      [{ estadoAntesConciliacion: 'retenido' }, 'si'],
      [{ origenConciliacion: 'fallo_aceptar', estadoAntesConciliacion: 'pendiente' }, 'si'],
      [{ estadoAntesConciliacion: 'pendiente', eventoWebhookTrasCancelacion: 'SALE_APPROVED' }, 'si'],
      [{ estadoAntesConciliacion: 'pendiente', eventoWebhookTrasCancelacion: 'SALE_REJECTED' }, 'no'],
      [{ estadoAntesConciliacion: 'retenido', conflictoWebhook: 'SALE_REJECTED' }, 'no'],
      [{ estadoAntesConciliacion: 'rechazado', conflictoWebhook: 'SALE_APPROVED' }, 'si'],
      [{ estadoAntesConciliacion: 'pendiente' }, 'desconocido'],
      [{ estadoAntesConciliacion: 'sin_confirmar' }, 'desconocido'],
      [{}, 'desconocido'],
    ])('%j -> %s', (campos, esperado) => {
      expect(derivarCobroConfirmado(mkPago(campos) as any)).toBe(esperado);
    });
  });

  describe('conciliar', () => {
    const enConciliacion = (over: Record<string, any> = {}) =>
      mkPago({
        monto: 101000,
        montoBase: 100000,
        tarifaServicio: 1000,
        estado: 'pendiente_reconciliacion_manual',
        estadoAntesConciliacion: 'retenido',
        origenConciliacion: 'disputa_mitad',
        ...over,
      });
    const dto = (over: Record<string, any> = {}) => ({
      huboCobro: true,
      montoDevueltoCliente: 50500,
      montoPagadoTrabajador: 50000,
      montoRetenidoObraRed: 500,
      referencia: 'REF-1',
      nota: 'Devolución parcial',
      ...over,
    });

    beforeEach(() => {
      pagosRepo.findOne.mockResolvedValue(enConciliacion());
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'cliente1' });
      ofertasRepo.findOne.mockResolvedValue({ id: 'oferta-1', trabajadorUsername: 'trab1' });
    });

    it('404 si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(service.conciliar('x', dto() as any, 'admin1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each(['pendiente', 'sin_confirmar', 'retenido', 'conciliado', 'liberado'])(
      '409 sin efectos si el pago está en %s',
      async (estado) => {
        pagosRepo.findOne.mockResolvedValue(enConciliacion({ estado }));

        await expect(service.conciliar('pago-1', dto() as any, 'admin1')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(pagosRepo.update).not.toHaveBeenCalled();
        expect(notificacionesService.crear).not.toHaveBeenCalled();
      },
    );

    it('409 si pierde la carrera (el UPDATE condicional no afecta fila) y no notifica', async () => {
      pagosRepo.update.mockResolvedValue({ affected: 0 });

      await expect(service.conciliar('pago-1', dto() as any, 'admin1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it.each([
      ['no suma el total', { montoRetenidoObraRed: 400 }],
      ['suma de más', { montoRetenidoObraRed: 600 }],
      ['monto negativo', { montoDevueltoCliente: -1, montoPagadoTrabajador: 51500 }],
      ['monto no entero', { montoDevueltoCliente: 50500.5, montoPagadoTrabajador: 49999.5 }],
      ['sin nota', { nota: '   ' }],
      ['sin referencia con dinero que sale', { referencia: undefined }],
      ['referencia en blanco con dinero que sale', { referencia: '  ' }],
      ['sin cobro con montos distintos de 0', { huboCobro: false }],
    ])('400 sin efectos: %s', async (_n, over) => {
      await expect(service.conciliar('pago-1', dto(over) as any, 'admin1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('reparto: reclama con UPDATE condicional, guarda auditoría y resultado repartido', async () => {
      const res = await service.conciliar('pago-1', dto() as any, 'admin1');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        { id: 'pago-1', estado: 'pendiente_reconciliacion_manual' },
        expect.objectContaining({
          estado: 'conciliado',
          conciliadoPor: 'admin1',
          conciliadoEn: expect.any(Date),
          resultadoConciliacion: 'repartido',
          montoDevueltoCliente: 50500,
          montoPagadoTrabajador: 50000,
          montoRetenidoObraRed: 500,
          referenciaConciliacion: 'REF-1',
          notaConciliacion: 'Devolución parcial',
        }),
      );
      expect(res).toBeDefined();
    });

    it('reembolso total al cliente', async () => {
      await service.conciliar(
        'pago-1',
        dto({ montoDevueltoCliente: 101000, montoPagadoTrabajador: 0, montoRetenidoObraRed: 0 }) as any,
        'admin1',
      );

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resultadoConciliacion: 'reembolso_total' }),
      );
    });

    it('liberado total: montoBase al trabajador, tarifa a ObraRed, sin referencia de devolución', async () => {
      await service.conciliar(
        'pago-1',
        dto({ montoDevueltoCliente: 0, montoPagadoTrabajador: 100000, montoRetenidoObraRed: 1000 }) as any,
        'admin1',
      );

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resultadoConciliacion: 'liberado_total' }),
      );
    });

    it('todo retenido por ObraRed no exige referencia (no sale dinero)', async () => {
      await service.conciliar(
        'pago-1',
        dto({
          montoDevueltoCliente: 0,
          montoPagadoTrabajador: 0,
          montoRetenidoObraRed: 101000,
          referencia: undefined,
        }) as any,
        'admin1',
      );

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resultadoConciliacion: 'repartido', referenciaConciliacion: null }),
      );
    });

    it('sin cobro: montos en 0, sin referencia, solo notifica al cliente', async () => {
      await service.conciliar(
        'pago-1',
        dto({
          huboCobro: false,
          montoDevueltoCliente: 0,
          montoPagadoTrabajador: 0,
          montoRetenidoObraRed: 0,
          referencia: undefined,
        }) as any,
        'admin1',
      );

      expect(pagosRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          resultadoConciliacion: 'sin_cobro',
          montoDevueltoCliente: 0,
          montoPagadoTrabajador: 0,
          montoRetenidoObraRed: 0,
        }),
      );
      expect(notificacionesService.crear).toHaveBeenCalledTimes(1);
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'pago_conciliado',
        'Confirmamos que no se hizo ningún cobro por esta solicitud.',
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('notifica al cliente y al trabajador (si venía de retenido), cada uno con su monto y sin la nota', async () => {
      await service.conciliar('pago-1', dto() as any, 'admin1');

      expect(notificacionesService.crear).toHaveBeenCalledTimes(2);
      const [cliente, trabajador] = notificacionesService.crear.mock.calls;
      expect(cliente[0]).toBe('cliente1');
      expect(cliente[1]).toBe('pago_conciliado');
      expect(cliente[2]).toMatch(/devolvimos \$50[.,]500/);
      expect(cliente[2]).not.toMatch(/50[.,]000/);
      expect(trabajador[0]).toBe('trab1');
      expect(trabajador[2]).toMatch(/pagaron \$50[.,]000/);
      expect(trabajador[2]).not.toMatch(/50[.,]500/);
      for (const c of [cliente, trabajador]) expect(c[2]).not.toContain('Devolución parcial');
    });

    it('no notifica al trabajador si el pago nunca estuvo retenido', async () => {
      pagosRepo.findOne.mockResolvedValue(enConciliacion({ estadoAntesConciliacion: 'sin_confirmar' }));

      await service.conciliar('pago-1', dto() as any, 'admin1');

      expect(notificacionesService.crear).toHaveBeenCalledTimes(1);
      expect(notificacionesService.crear.mock.calls[0][0]).toBe('cliente1');
    });

    it('trabajador sin pago recibe "No corresponde pago"', async () => {
      await service.conciliar(
        'pago-1',
        dto({ montoDevueltoCliente: 101000, montoPagadoTrabajador: 0, montoRetenidoObraRed: 0 }) as any,
        'admin1',
      );

      expect(notificacionesService.crear.mock.calls[1][2]).toBe('No corresponde pago por esta solicitud.');
    });

    it('un fallo al notificar no tumba la conciliación', async () => {
      notificacionesService.crear.mockRejectedValue(new Error('boom'));

      await expect(service.conciliar('pago-1', dto() as any, 'admin1')).resolves.toBeDefined();
    });
  });

  describe('webhook sobre pagos conciliados y guardas', () => {
    const rawBody = Buffer.from('{}');
    const hook = (type: string) =>
      service.procesarWebhook(rawBody, 'firma', { type, data: { payment_id: 'ref-1' } });
    const conciliado = (over: Record<string, any> = {}) =>
      mkPago({
        estado: 'conciliado',
        resultadoConciliacion: 'reembolso_total',
        conciliadoPor: 'admin1',
        conciliadoEn: new Date(),
        notaConciliacion: 'n',
        ...over,
      });

    it.each(['SALE_APPROVED', 'SALE_REJECTED'])(
      '%s coherente (pago con cobro conciliado o evento irrelevante) se ignora',
      async (tipo) => {
        pagosRepo.findOne.mockResolvedValue(conciliado());
        solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'c', estado: 'ejecucion' });

        await expect(hook(tipo)).resolves.toEqual({ resultado: 'conciliado', pagoId: 'pago-1' });

        expect(pagosRepo.update).not.toHaveBeenCalled();
        expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
        expect(ofertasService.aceptar).not.toHaveBeenCalled();
      },
    );

    it('SALE_REJECTED sobre sin_cobro es coherente y se ignora', async () => {
      pagosRepo.findOne.mockResolvedValue(conciliado({ resultadoConciliacion: 'sin_cobro' }));

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
    });

    it('conciliado también se ignora si la solicitud está cancelada', async () => {
      pagosRepo.findOne.mockResolvedValue(conciliado());
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'c', estado: 'cancelado' });

      await hook('SALE_APPROVED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('SALE_APPROVED sobre sin_cobro reabre la conciliación, registra conflictoWebhook y avisa a admins', async () => {
      pagosRepo.findOne.mockResolvedValue(conciliado({ resultadoConciliacion: 'sin_cobro' }));

      await hook('SALE_APPROVED');

      expect(pagosRepo.update).toHaveBeenCalledWith(
        { id: 'pago-1', estado: 'conciliado' },
        expect.objectContaining({
          estado: 'pendiente_reconciliacion_manual',
          conflictoWebhook: 'SALE_APPROVED',
        }),
      );
      // Conserva los campos de la conciliación anterior hasta la nueva.
      const cambios = pagosRepo.update.mock.calls[0][1];
      expect(cambios).not.toHaveProperty('conciliadoPor');
      expect(cambios).not.toHaveProperty('resultadoConciliacion');
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledTimes(1);
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'pago_conflicto_webhook_admin',
        expect.any(String),
        'solicitud-1',
        'pago',
        'pago-1',
      );
    });

    it('no avisa dos veces: si ya hay conflictoWebhook o pierde la carrera', async () => {
      pagosRepo.findOne.mockResolvedValue(
        conciliado({ resultadoConciliacion: 'sin_cobro', conflictoWebhook: 'SALE_APPROVED' }),
      );
      await hook('SALE_APPROVED');
      expect(pagosRepo.update).not.toHaveBeenCalled();

      pagosRepo.findOne.mockResolvedValue(conciliado({ resultadoConciliacion: 'sin_cobro' }));
      pagosRepo.update.mockResolvedValue({ affected: 0 });
      await hook('SALE_APPROVED');
      expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
    });

    it('un webhook que contradice la resolución manual pero llega con el pago ya conciliado no lo pisa', async () => {
      pagosRepo.findOne.mockResolvedValue(
        conciliado({ resueltoManualmentePor: 'admin1', resolucionManual: 'aprobado' }),
      );

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
    });

    it('un webhook tardío sobre una solicitud cancelada con pago conciliado no reescribe el estado', async () => {
      pagosRepo.findOne.mockResolvedValue(conciliado());
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'c', estado: 'cancelado' });

      await hook('SALE_REJECTED');

      expect(pagosRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('tiempo real (pago:estado)', () => {
    const pagoEn = (estado: string) => ({
      id: 'pago-1',
      solicitudId: 'solicitud-1',
      ofertaId: 'oferta-1',
      estado,
    });

    beforeEach(() => {
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', clienteUsername: 'cliente1' });
    });

    it('emitirEstadoPago envía ids + estado al cliente del pago y a admins', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoEn('retenido'));

      await service.emitirEstadoPago('pago-1');

      const payload = { pagoId: 'pago-1', solicitudId: 'solicitud-1', estado: 'retenido' };
      expect(realtime.emitirA).toHaveBeenCalledTimes(1);
      expect(realtime.emitirA).toHaveBeenCalledWith('cliente1', 'pago:estado', payload);
      expect(realtime.emitirAAdmins).toHaveBeenCalledWith('pago:estado', payload);
    });

    it('emitirEstadoPago nunca lanza (error de BD)', async () => {
      pagosRepo.findOne.mockRejectedValue(new Error('db'));

      await expect(service.emitirEstadoPago('pago-1')).resolves.toBeUndefined();
      expect(realtime.emitirA).not.toHaveBeenCalled();
    });

    it('marcarEstado emite el nuevo estado', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoEn('retenido'));
      pagosRepo.save.mockImplementation((p) => {
        pagosRepo.findOne.mockResolvedValue({ ...p });
        return Promise.resolve(p);
      });

      await service.marcarEstado('pago-1', 'liberado');

      expect(realtime.emitirA).toHaveBeenCalledWith('cliente1', 'pago:estado', {
        pagoId: 'pago-1',
        solicitudId: 'solicitud-1',
        estado: 'liberado',
      });
    });

    it('el webhook SALE_REJECTED emite pago:estado rechazado', async () => {
      pagosRepo.findOne
        .mockResolvedValueOnce(pagoEn('pendiente'))
        .mockResolvedValue(pagoEn('rechazado'));
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      });

      await service.procesarWebhook(Buffer.from('{}'), 'firma', {
        type: 'SALE_REJECTED',
        data: { payment_id: 'ref-1' },
      });

      expect(realtime.emitirA).toHaveBeenCalledWith(
        'cliente1',
        'pago:estado',
        expect.objectContaining({ estado: 'rechazado' }),
      );
    });

    it('marcarParaConciliacion con manager (transacción abierta) no emite', async () => {
      const manager = { update: jest.fn().mockResolvedValue({ affected: 1 }) };

      const ok = await service.marcarParaConciliacion(pagoEn('retenido') as any, 'cancelacion', {
        desde: ['retenido'],
        manager: manager as any,
      });

      expect(ok).toBe(true);
      expect(realtime.emitirA).not.toHaveBeenCalled();
    });
  });
  describe('obtenerDatosBold', () => {
    const pagoBoton = {
      id: 'pago-b',
      metodo: 'boton',
      ordenId: 'orden-1',
      monto: 262600,
      estado: 'sin_confirmar',
    };
    const tx = (extra: Record<string, unknown>) => ({
      estado: 'APPROVED',
      monto: 262600,
      metodoPago: 'PSE',
      fecha: '2026-12-31 17:32:50-05:00',
      transaccionId: 'T_1',
      referencia: 'orden-1',
      ...extra,
    });

    it('404 si el pago no existe', async () => {
      pagosRepo.findOne.mockResolvedValue(null);
      await expect(service.obtenerDatosBold('x')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('Botón APPROVED: sugiere aprobado, compara monto y no modifica nada', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoBoton);
      botonPagoAdapter.consultarTransaccion.mockResolvedValue(tx({}));

      const datos = await service.obtenerDatosBold('pago-b');

      expect(botonPagoAdapter.consultarTransaccion).toHaveBeenCalledWith('orden-1');
      expect(datos).toMatchObject({
        encontrado: true,
        estadoBold: 'APPROVED',
        sugerencia: 'aprobado',
        montoEsperado: 262600,
        montoCoincide: true,
        metodoPago: 'PSE',
        transaccionId: 'T_1',
      });
      expect(pagosRepo.update).not.toHaveBeenCalled();
      expect(pagosRepo.save).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });

    it('Botón REJECTED sugiere rechazado y marca monto distinto', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoBoton);
      botonPagoAdapter.consultarTransaccion.mockResolvedValue(
        tx({ estado: 'REJECTED', monto: 1000 }),
      );
      const datos = await service.obtenerDatosBold('pago-b');
      expect(datos.sugerencia).toBe('rechazado');
      expect(datos.montoCoincide).toBe(false);
    });

    it('PROCESSING no sugiere nada', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoBoton);
      botonPagoAdapter.consultarTransaccion.mockResolvedValue(tx({ estado: 'PROCESSING' }));
      expect((await service.obtenerDatosBold('pago-b')).sugerencia).toBeNull();
    });

    it('Botón sin transacción en Bold: encontrado=false, sin sugerencia', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoBoton);
      botonPagoAdapter.consultarTransaccion.mockResolvedValue(null);
      const datos = await service.obtenerDatosBold('pago-b');
      expect(datos).toMatchObject({ encontrado: false, sugerencia: null, referencia: 'orden-1' });
    });

    it('si Bold falla responde 502', async () => {
      pagosRepo.findOne.mockResolvedValue(pagoBoton);
      botonPagoAdapter.consultarTransaccion.mockRejectedValue(new Error('500'));
      await expect(service.obtenerDatosBold('pago-b')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });

    it('pago por API usa consultarEstado con boldReferenceId', async () => {
      pagosRepo.findOne.mockResolvedValue({
        id: 'pago-a',
        metodo: 'api_pagos_en_linea',
        boldReferenceId: 'ref_9',
        monto: 5000,
      });
      paymentProvider.consultarEstado.mockResolvedValue('APPROVED');
      const datos = await service.obtenerDatosBold('pago-a');
      expect(paymentProvider.consultarEstado).toHaveBeenCalledWith('ref_9');
      expect(datos.sugerencia).toBe('aprobado');
    });

    it('409 si el pago no tiene referencia en Bold', async () => {
      pagosRepo.findOne.mockResolvedValue({ id: 'p', metodo: 'api_pagos_en_linea', monto: 1 });
      await expect(service.obtenerDatosBold('p')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
