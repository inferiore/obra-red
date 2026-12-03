import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { PagosService } from './pagos.service';
import { Pago } from './pago.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { PAYMENT_PROVIDER } from './payment-provider.interface';

describe('PagosService', () => {
  let service: PagosService;
  let pagosRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let ofertasRepo: { findOne: jest.Mock };
  let solicitudesRepo: { findOne: jest.Mock };
  let paymentProvider: {
    crearIntento: jest.Mock;
    ejecutarPago: jest.Mock;
    consultarEstado: jest.Mock;
    reembolsar: jest.Mock;
    verificarFirmaWebhook: jest.Mock;
  };
  let ofertasService: { aceptar: jest.Mock };
  let notificacionesService: { crear: jest.Mock };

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
    };
    ofertasRepo = { findOne: jest.fn() };
    solicitudesRepo = { findOne: jest.fn() };
    paymentProvider = {
      crearIntento: jest.fn().mockResolvedValue({ boldPaymentIntentId: 'pi_1' }),
      ejecutarPago: jest.fn().mockResolvedValue({ boldReferenceId: 'ref_1' }),
      consultarEstado: jest.fn(),
      reembolsar: jest.fn().mockResolvedValue({ refundId: 'rf_1' }),
      verificarFirmaWebhook: jest.fn().mockReturnValue(true),
    };
    ofertasService = { aceptar: jest.fn().mockResolvedValue(undefined) };
    notificacionesService = { crear: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PagosService,
        { provide: getRepositoryToken(Pago), useValue: pagosRepo },
        { provide: getRepositoryToken(Oferta), useValue: ofertasRepo },
        { provide: getRepositoryToken(Solicitud), useValue: solicitudesRepo },
        { provide: PAYMENT_PROVIDER, useValue: paymentProvider },
        { provide: OfertasService, useValue: ofertasService },
        { provide: NotificacionesService, useValue: notificacionesService },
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

    it('lanza UnauthorizedException si la firma es inválida', async () => {
      paymentProvider.verificarFirmaWebhook.mockReturnValue(false);

      await expect(
        service.procesarWebhook(rawBody, 'firma-mala', { type: 'SALE_APPROVED' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(pagosRepo.findOne).not.toHaveBeenCalled();
    });

    it('ignora silenciosamente un evento SALE_APPROVED para un payment_id desconocido', async () => {
      pagosRepo.findOne.mockResolvedValue(null);

      await expect(
        service.procesarWebhook(rawBody, 'firma-buena', {
          type: 'SALE_APPROVED',
          data: { payment_id: 'ref-desconocida' },
        }),
      ).resolves.toBeUndefined();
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

      expect(pagosRepo.save).toHaveBeenCalledWith(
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
      ).resolves.toBeUndefined();

      expect(ofertasService.aceptar).toHaveBeenCalledWith('oferta-1');
      expect(pagosRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado: 'pendiente_reconciliacion_manual' }),
      );
      expect(pagosRepo.save).not.toHaveBeenCalledWith(
        expect.objectContaining({ estado: 'retenido' }),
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

      expect(pagosRepo.save).toHaveBeenCalledWith(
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
      expect(pagosRepo.save).not.toHaveBeenCalled();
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

      expect(pagosRepo.save).not.toHaveBeenCalled();
      expect(ofertasService.aceptar).not.toHaveBeenCalled();
    });
  });
});
