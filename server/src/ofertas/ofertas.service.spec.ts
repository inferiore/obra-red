import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { OfertasService } from './ofertas.service';
import { Oferta } from './oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { UsersService } from '../users/users.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { CreateOfertaDto } from './dto/create-oferta.dto';
import { RealtimeService } from '../realtime/realtime.service';

describe('OfertasService', () => {
  let service: OfertasService;
  let ofertasRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    count: jest.Mock;
    delete: jest.Mock;
  };
  let solicitudesRepo: { findOne: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let notificacionesService: { crear: jest.Mock };
  let usersService: { findByUsernames: jest.Mock };
  let configService: { get: jest.Mock };
  let realtime: { emitirA: jest.Mock; emitirAAdmins: jest.Mock };

  const dto: CreateOfertaDto = {
    solicitudId: 'solicitud-1',
    precio: 100000,
    mensaje: 'Puedo hacerlo',
    fechaInicio: '2026-09-15',
  };
  const trabajadorUsername = 'trabajador1';
  const trabajadorLector = { username: 'trabajador9', role: 'trabajador' };
  const adminLector = { username: 'adm', role: 'admin' };

  beforeEach(async () => {
    ofertasRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn((data) => data),
      save: jest.fn((data) => Promise.resolve({ id: 'oferta-1', ...data })),
      count: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    solicitudesRepo = {
      findOne: jest.fn(),
    };
    dataSource = { transaction: jest.fn() };
    notificacionesService = { crear: jest.fn().mockResolvedValue(undefined) };
    usersService = { findByUsernames: jest.fn().mockResolvedValue(new Map()) };
    configService = { get: jest.fn().mockReturnValue('1') };

    realtime = { emitirA: jest.fn(), emitirAAdmins: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OfertasService,
        { provide: getRepositoryToken(Oferta), useValue: ofertasRepo },
        { provide: getRepositoryToken(Solicitud), useValue: solicitudesRepo },
        { provide: UsersService, useValue: usersService },
        { provide: DataSource, useValue: dataSource },
        { provide: NotificacionesService, useValue: notificacionesService },
        { provide: ConfigService, useValue: configService },
        { provide: RealtimeService, useValue: realtime },
      ],
    }).compile();

    service = module.get<OfertasService>(OfertasService);
  });

  describe('crear', () => {
    it('lanza NotFoundException si la solicitud no existe', async () => {
      solicitudesRepo.findOne.mockResolvedValue(null);

      await expect(service.crear(dto, trabajadorUsername)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lanza ConflictException si la solicitud no está publicada', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        estado: 'ejecucion',
      });

      await expect(service.crear(dto, trabajadorUsername)).rejects.toThrow(
        ConflictException,
      );
      expect(ofertasRepo.findOne).not.toHaveBeenCalled();
    });

    it('lanza ConflictException si el trabajador ya tiene una oferta pendiente vigente en la solicitud', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        estado: 'publicado',
      });
      ofertasRepo.find.mockResolvedValue([
        {
          id: 'oferta-existente',
          solicitudId: 'solicitud-1',
          trabajadorUsername,
          estado: 'pendiente',
          createdAt: new Date(),
        },
      ]);

      await expect(service.crear(dto, trabajadorUsername)).rejects.toThrow(
        ConflictException,
      );
      expect(ofertasRepo.find).toHaveBeenCalledWith({
        where: {
          solicitudId: dto.solicitudId,
          trabajadorUsername,
          estado: 'pendiente',
        },
      });
      expect(ofertasRepo.save).not.toHaveBeenCalled();
    });

    it('permite crear una nueva oferta si la única previa del trabajador está rechazada', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        estado: 'publicado',
      });
      // La consulta filtra por estado: 'pendiente', así que una oferta rechazada
      // no debe aparecer aquí — el mock refleja ese comportamiento devolviendo [].
      ofertasRepo.find.mockResolvedValue([]);

      const resultado = await service.crear(dto, trabajadorUsername);

      expect(resultado).toMatchObject({
        ...dto,
        trabajadorUsername,
      });
      expect(ofertasRepo.save).toHaveBeenCalled();
    });

    it('permite crear una nueva oferta si la única previa del trabajador sigue "pendiente" pero ya expiró', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        estado: 'publicado',
      });
      const hace5Dias = new Date();
      hace5Dias.setDate(hace5Dias.getDate() - 5);
      ofertasRepo.find.mockResolvedValue([
        {
          id: 'oferta-expirada',
          solicitudId: 'solicitud-1',
          trabajadorUsername,
          estado: 'pendiente',
          createdAt: hace5Dias,
        },
      ]);

      const resultado = await service.crear(dto, trabajadorUsername);

      expect(resultado).toMatchObject({
        ...dto,
        trabajadorUsername,
      });
      expect(ofertasRepo.save).toHaveBeenCalled();
    });

    it('guarda el snapshot del porcentaje de tarifa vigente al crear', async () => {
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', estado: 'publicado' });
      ofertasRepo.find.mockResolvedValue([]);
      configService.get.mockReturnValue('1.5');

      await service.crear(dto, trabajadorUsername);

      expect(ofertasRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ tarifaServicioPorcentaje: 1.5 }),
      );
    });

    it('usa 1 si TARIFA_SERVICIO_PORCENTAJE falta', async () => {
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', estado: 'publicado' });
      ofertasRepo.find.mockResolvedValue([]);
      configService.get.mockReturnValue(undefined);

      await service.crear(dto, trabajadorUsername);

      expect(ofertasRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ tarifaServicioPorcentaje: 1 }),
      );
    });

    it('notifica al cliente que recibió una nueva oferta', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        estado: 'publicado',
        clienteUsername: 'cliente1',
      });
      ofertasRepo.findOne.mockResolvedValue(null);

      await service.crear(dto, trabajadorUsername);

      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'nueva_oferta',
        expect.any(String),
        dto.solicitudId,
        'oferta',
        'oferta-1',
      );
    });
  });

  describe('aceptar', () => {
    const ofertaId = 'oferta-1';

    const diasAtras = (dias: number) => {
      const fecha = new Date();
      fecha.setDate(fecha.getDate() - dias);
      return fecha;
    };

    // Construye un `manager` transaccional falso que responde según la entidad
    // consultada (Oferta vs Solicitud), reflejando cómo `aceptar()` usa
    // `manager.findOne`/`update`/`save` dentro de `dataSource.transaction`.
    const mockManager = (oferta: any, solicitud: any) => ({
      findOne: jest.fn((entity, options) => {
        if (entity === Oferta) return Promise.resolve(oferta);
        if (entity === Solicitud) return Promise.resolve(solicitud);
        return Promise.resolve(null);
      }),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((data) => Promise.resolve(data)),
    });

    it('lanza NotFoundException si la oferta no existe', async () => {
      dataSource.transaction.mockImplementation((cb) => cb(mockManager(null, null)));

      await expect(service.aceptar(ofertaId)).rejects.toThrow(NotFoundException);
    });

    it('lanza ConflictException si la oferta ya expiró', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(10),
      };
      dataSource.transaction.mockImplementation((cb) =>
        cb(mockManager(oferta, { id: 'solicitud-1' })),
      );

      await expect(service.aceptar(ofertaId)).rejects.toThrow(ConflictException);
    });

    it('lanza NotFoundException si la solicitud de la oferta no existe', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      dataSource.transaction.mockImplementation((cb) => cb(mockManager(oferta, null)));

      await expect(service.aceptar(ofertaId)).rejects.toThrow(NotFoundException);
    });

    it('acepta la oferta, rechaza las hermanas y pasa la solicitud a ejecución', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const solicitud = {
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      };
      const manager = mockManager(oferta, solicitud);
      dataSource.transaction.mockImplementation((cb) => cb(manager));

      const resultado = await service.aceptar(ofertaId);

      expect(manager.update).toHaveBeenCalledWith(
        Oferta,
        { solicitudId: oferta.solicitudId, id: expect.anything(), estado: 'pendiente' },
        { estado: 'rechazada' },
      );
      expect(manager.update).toHaveBeenCalledWith(
        Oferta,
        { id: ofertaId },
        { estado: 'aceptada' },
      );
      expect(resultado.estado).toBe('ejecucion');
      expect(resultado.trabajadorAsignado).toBe('trabajador1');
      expect(resultado.codigoVerificacion).toMatch(/^\d{4}$/);
      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }),
      );
    });

    it('lanza ConflictException y no modifica nada si la solicitud está cancelada', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const manager = mockManager(oferta, { id: 'solicitud-1', estado: 'cancelado' });
      dataSource.transaction.mockImplementation((cb) => cb(manager));

      await expect(service.aceptar(ofertaId)).rejects.toThrow(ConflictException);
      expect(manager.update).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('solo rechaza hermanas pendiente: no pisa una oferta abandonada', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const manager = mockManager(oferta, { id: 'solicitud-1', clienteUsername: 'c', estado: 'publicado' });
      dataSource.transaction.mockImplementation((cb) => cb(manager));

      await service.aceptar(ofertaId);

      const llamadaRechazo = manager.update.mock.calls.find(
        ([, , cambios]) => cambios.estado === 'rechazada',
      );
      expect(llamadaRechazo?.[1]).toMatchObject({ estado: 'pendiente' });
    });

    it('no regenera el código de verificación si la solicitud ya tenía uno', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const solicitud = {
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
        codigoVerificacion: '9999',
      };
      dataSource.transaction.mockImplementation((cb) =>
        cb(mockManager(oferta, solicitud)),
      );

      const resultado = await service.aceptar(ofertaId);

      expect(resultado.codigoVerificacion).toBe('9999');
    });

    it('notifica al trabajador y al cliente tras aceptar la oferta', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const solicitud = {
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      };
      dataSource.transaction.mockImplementation((cb) =>
        cb(mockManager(oferta, solicitud)),
      );

      await service.aceptar(ofertaId);

      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'oferta_aceptada',
        expect.any(String),
        'solicitud-1',
        'oferta',
        ofertaId,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'solicitud_en_ejecucion',
        expect.any(String),
        'solicitud-1',
        'solicitud',
        'solicitud-1',
      );
    });

    it('no propaga el error si la notificación falla (resiliencia)', async () => {
      const oferta = {
        id: ofertaId,
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: diasAtras(1),
      };
      const solicitud = {
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      };
      dataSource.transaction.mockImplementation((cb) =>
        cb(mockManager(oferta, solicitud)),
      );
      notificacionesService.crear.mockRejectedValue(new Error('boom'));

      await expect(service.aceptar(ofertaId)).resolves.toMatchObject({
        estado: 'ejecucion',
      });
    });
  });

  describe('findBySolicitud', () => {
    beforeEach(() => {
      solicitudesRepo.findOne.mockResolvedValue({ id: 'solicitud-1', estado: 'publicado' });
    });

    it('lanza 404 si la solicitud no existe o está soft-deleted', async () => {
      solicitudesRepo.findOne.mockResolvedValue(null);

      await expect(
        service.findBySolicitud('solicitud-borrada', adminLector),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ofertasRepo.find).not.toHaveBeenCalled();
    });

    const diasAtras = (dias: number) => {
      const fecha = new Date();
      fecha.setDate(fecha.getDate() - dias);
      return fecha;
    };

    it('excluye las ofertas expiradas (más de 3 días) del resultado', async () => {
      const ofertaExpirada = {
        id: 'oferta-vieja',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        precio: 50000,
        mensaje: 'vieja',
        estado: 'pendiente',
        createdAt: diasAtras(10),
      };
      const ofertaVigente = {
        id: 'oferta-nueva',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador2',
        precio: 60000,
        mensaje: 'nueva',
        estado: 'pendiente',
        createdAt: diasAtras(1),
      };
      ofertasRepo.find.mockResolvedValue([ofertaExpirada, ofertaVigente]);

      const resultado = await service.findBySolicitud('solicitud-1', adminLector);

      expect(resultado).toHaveLength(1);
      expect(resultado[0].id).toBe('oferta-nueva');
      expect(resultado.find((o) => o.id === 'oferta-vieja')).toBeUndefined();
      expect(usersService.findByUsernames).toHaveBeenCalledWith(['trabajador2']);
    });

    it('devuelve una oferta reciente sin marcarla como expirada', async () => {
      const ofertaVigente = {
        id: 'oferta-nueva',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador2',
        precio: 60000,
        mensaje: 'nueva',
        estado: 'pendiente',
        createdAt: diasAtras(1),
      };
      ofertasRepo.find.mockResolvedValue([ofertaVigente]);

      const resultado = await service.findBySolicitud('solicitud-1', adminLector);

      expect(resultado).toHaveLength(1);
      expect(resultado[0]).not.toHaveProperty('expirada');
    });

    it('enriquece con tarifaServicioPorcentaje, tarifaServicio y totalCliente del snapshot', async () => {
      ofertasRepo.find.mockResolvedValue([
        {
          id: 'o1', solicitudId: 'solicitud-1', trabajadorUsername: 't', precio: 150050,
          tarifaServicioPorcentaje: 1, mensaje: 'm', estado: 'pendiente', createdAt: diasAtras(1),
        },
        {
          id: 'o2', solicitudId: 'solicitud-1', trabajadorUsername: 't', precio: 150000,
          tarifaServicioPorcentaje: 0, mensaje: 'm', estado: 'pendiente', createdAt: diasAtras(1),
        },
      ]);

      const resultado = await service.findBySolicitud('solicitud-1', adminLector);

      expect(resultado[0]).toMatchObject({
        precio: 150050, tarifaServicioPorcentaje: 1, tarifaServicio: 1501, totalCliente: 151551,
      });
      expect(resultado[1]).toMatchObject({
        precio: 150000, tarifaServicioPorcentaje: 0, tarifaServicio: 0, totalCliente: 150000,
      });
    });
  });

  describe('abandonada: visibilidad y abandonoPrevio', () => {
    const diasAtras = (dias: number) => {
      const fecha = new Date();
      fecha.setDate(fecha.getDate() - dias);
      return fecha;
    };
    const oferta = (id: string, trabajador: string, estado: string, dias = 1) => ({
      id,
      solicitudId: 'solicitud-1',
      trabajadorUsername: trabajador,
      precio: 100000,
      mensaje: 'm',
      estado,
      createdAt: diasAtras(dias),
      ...(estado === 'abandonada'
        ? {
            motivoAbandono: 'motivo_personal',
            motivoAbandonoDetalle: null,
            abandonadaAt: new Date(),
            evidenciaNota: 'nota',
          }
        : {}),
    });

    beforeEach(() => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      });
      // Abandonada vieja (expirada por antigüedad) + nueva oferta del mismo trabajador.
      ofertasRepo.find.mockResolvedValue([
        oferta('o-aband', 'trabajador1', 'abandonada', 20),
        oferta('o-nueva', 'trabajador1', 'pendiente'),
        oferta('o-otro', 'trabajador2', 'pendiente'),
      ]);
    });

    it('el cliente dueño ve la abandonada (aunque sea antigua) y abandonoPrevio solo en la nueva oferta del mismo trabajador', async () => {
      const r = await service.findBySolicitud('solicitud-1', { username: 'cliente1', role: 'cliente' });

      expect(r.map((o) => o.id)).toEqual(['o-aband', 'o-nueva', 'o-otro']);
      expect(r.find((o) => o.id === 'o-nueva')?.abandonoPrevio).toBe(true);
      expect(r.find((o) => o.id === 'o-otro')?.abandonoPrevio).toBe(false);
      expect(r.find((o) => o.id === 'o-aband')).toMatchObject({
        abandonoPrevio: false,
        motivoAbandono: 'motivo_personal',
        evidenciaNota: 'nota',
      });
    });

    it('el admin ve las abandonadas y la marca', async () => {
      const r = await service.findBySolicitud('solicitud-1', { username: 'adm', role: 'admin' });

      expect(r.map((o) => o.id)).toContain('o-aband');
      expect(r.find((o) => o.id === 'o-nueva')?.abandonoPrevio).toBe(true);
    });

    it('un trabajador (incluido el que abandonó) no ve abandonadas ni la marca', async () => {
      for (const username of ['trabajador1', 'trabajador9']) {
        const r = await service.findBySolicitud('solicitud-1', { username, role: 'trabajador' });
        // Solo sus propias ofertas, sin abandonadas ni marca.
        expect(r.map((o) => o.id)).toEqual(username === 'trabajador1' ? ['o-nueva'] : []);
        expect(r.every((o) => o.abandonoPrevio === false)).toBe(true);
      }
    });

    it('otro cliente (no dueño) recibe 404', async () => {
      await expect(
        service.findBySolicitud('solicitud-1', { username: 'cliente2', role: 'cliente' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('un trabajador sin oferta en una solicitud no publicada recibe 404; con oferta ve solo la suya', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'cancelado',
      });

      await expect(
        service.findBySolicitud('solicitud-1', { username: 'trabajador9', role: 'trabajador' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      const r = await service.findBySolicitud('solicitud-1', { username: 'trabajador2', role: 'trabajador' });
      expect(r.map((o) => o.id)).toEqual(['o-otro']);
    });

    it('un trabajador con oferta abandonada en una solicitud no publicada la sigue pudiendo consultar (historial)', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'ejecucion', trabajadorAsignado: 'otro',
      });
      ofertasRepo.find.mockResolvedValue([oferta('o-aband', 'trabajador1', 'abandonada', 2)]);

      await expect(
        service.findBySolicitud('solicitud-1', { username: 'trabajador1', role: 'trabajador' }),
      ).resolves.toEqual([]);
    });

    it('findBySolicitudIds: solo las solicitudes privilegiadas exponen abandonadas, con una única consulta de ofertas', async () => {
      const oculto = await service.findBySolicitudIds(['solicitud-1']);
      expect(oculto.get('solicitud-1')?.map((o) => o.id)).toEqual(['o-nueva', 'o-otro']);

      const visible = await service.findBySolicitudIds(['solicitud-1'], new Set(['solicitud-1']));
      expect(visible.get('solicitud-1')?.map((o) => o.id)).toEqual(['o-aband', 'o-nueva', 'o-otro']);
      expect(visible.get('solicitud-1')?.find((o) => o.id === 'o-nueva')?.abandonoPrevio).toBe(true);
      expect(ofertasRepo.find).toHaveBeenCalledTimes(2);
    });
  });

  describe('helpers transaccionales de cancelación', () => {
    it('rechazarPendientes marca solo las pendiente como rechazada y las devuelve', async () => {
      const pendientes = [{ id: 'o1', trabajadorUsername: 't1' }];
      const manager = {
        find: jest.fn().mockResolvedValue(pendientes),
        update: jest.fn().mockResolvedValue(undefined),
      };

      const r = await service.rechazarPendientes(manager as any, 'solicitud-1');

      expect(r).toBe(pendientes);
      expect(manager.find).toHaveBeenCalledWith(Oferta, {
        where: { solicitudId: 'solicitud-1', estado: 'pendiente' },
      });
      expect(manager.update).toHaveBeenCalledWith(
        Oferta,
        { solicitudId: 'solicitud-1', estado: 'pendiente' },
        { estado: 'rechazada' },
      );
    });

    it('rechazarPendientes no actualiza si no hay pendientes', async () => {
      const manager = { find: jest.fn().mockResolvedValue([]), update: jest.fn() };

      await expect(service.rechazarPendientes(manager as any, 's')).resolves.toEqual([]);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('marcarAbandonada pasa la aceptada a abandonada con motivo, fecha y nota', async () => {
      const manager = {
        findOne: jest.fn().mockResolvedValue({ id: 'o-acept' }),
        update: jest.fn().mockResolvedValue(undefined),
      };

      const r = await service.marcarAbandonada(manager as any, 'solicitud-1', {
        motivo: 'otro',
        detalle: 'x',
        evidenciaNota: 'nota',
      });

      expect(r).toEqual({ id: 'o-acept' });
      expect(manager.findOne).toHaveBeenCalledWith(Oferta, {
        where: { solicitudId: 'solicitud-1', estado: 'aceptada' },
      });
      expect(manager.update).toHaveBeenCalledWith(
        Oferta,
        { id: 'o-acept' },
        expect.objectContaining({
          estado: 'abandonada',
          motivoAbandono: 'otro',
          motivoAbandonoDetalle: 'x',
          evidenciaNota: 'nota',
          abandonadaAt: expect.any(Date),
        }),
      );
    });

    it('marcarAbandonada devuelve null si no hay oferta aceptada', async () => {
      const manager = { findOne: jest.fn().mockResolvedValue(null), update: jest.fn() };

      await expect(
        service.marcarAbandonada(manager as any, 's', { motivo: 'otro', detalle: 'x', evidenciaNota: null }),
      ).resolves.toBeNull();
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('contarPorSolicitud cuenta ofertas de cualquier estado', async () => {
      ofertasRepo.count.mockResolvedValue(3);

      await expect(service.contarPorSolicitud('solicitud-1')).resolves.toBe(3);
      expect(ofertasRepo.count).toHaveBeenCalledWith({ where: { solicitudId: 'solicitud-1' } });
    });
  });

  describe('findBySolicitudIds', () => {
    const diasAtras = (dias: number) => {
      const fecha = new Date();
      fecha.setDate(fecha.getDate() - dias);
      return fecha;
    };

    it('excluye las ofertas expiradas al agrupar por solicitud', async () => {
      const ofertaExpirada = {
        id: 'oferta-vieja',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        precio: 50000,
        mensaje: 'vieja',
        estado: 'pendiente',
        createdAt: diasAtras(10),
      };
      const ofertaVigente = {
        id: 'oferta-nueva',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador2',
        precio: 60000,
        mensaje: 'nueva',
        estado: 'pendiente',
        createdAt: diasAtras(1),
      };
      ofertasRepo.find.mockResolvedValue([ofertaExpirada, ofertaVigente]);

      const resultado = await service.findBySolicitudIds(['solicitud-1']);

      const ofertasSolicitud1 = resultado.get('solicitud-1') ?? [];
      expect(ofertasSolicitud1).toHaveLength(1);
      expect(ofertasSolicitud1[0].id).toBe('oferta-nueva');
    });
  });

  describe('tieneOfertaDe', () => {
    it('cuenta ofertas del trabajador en la solicitud en cualquier estado', async () => {
      ofertasRepo.count.mockResolvedValue(1);

      await expect(service.tieneOfertaDe('solicitud-1', 't1')).resolves.toBe(true);
      expect(ofertasRepo.count).toHaveBeenCalledWith({
        where: { solicitudId: 'solicitud-1', trabajadorUsername: 't1' },
      });
      ofertasRepo.count.mockResolvedValue(0);
      await expect(service.tieneOfertaDe('solicitud-1', 't1')).resolves.toBe(false);
    });
  });

  describe('existeAceptada', () => {
    it('devuelve true si hay al menos una oferta aceptada para la solicitud', async () => {
      ofertasRepo.count.mockResolvedValue(1);

      await expect(service.existeAceptada('solicitud-1')).resolves.toBe(true);
      expect(ofertasRepo.count).toHaveBeenCalledWith({
        where: { solicitudId: 'solicitud-1', estado: 'aceptada' },
      });
    });

    it('devuelve false si no hay ninguna oferta aceptada para la solicitud', async () => {
      ofertasRepo.count.mockResolvedValue(0);

      await expect(service.existeAceptada('solicitud-1')).resolves.toBe(false);
    });
  });

  describe('eliminarPorSolicitud', () => {
    it('elimina todas las ofertas asociadas a la solicitud', async () => {
      await service.eliminarPorSolicitud('solicitud-1');

      expect(ofertasRepo.delete).toHaveBeenCalledWith({ solicitudId: 'solicitud-1' });
    });
  });

  describe('tiempo real (solicitud:actualizada)', () => {
    it('crear emite al cliente dueño y a admins, no al trabajador', async () => {
      solicitudesRepo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        estado: 'publicado',
      });
      ofertasRepo.find.mockResolvedValue([]);

      await service.crear(dto, trabajadorUsername);

      expect(realtime.emitirA).toHaveBeenCalledTimes(1);
      expect(realtime.emitirA).toHaveBeenCalledWith('cliente1', 'solicitud:actualizada', {
        solicitudId: 'solicitud-1',
        estado: 'publicado',
      });
      expect(realtime.emitirAAdmins).toHaveBeenCalledWith('solicitud:actualizada', {
        solicitudId: 'solicitud-1',
        estado: 'publicado',
      });
    });

    it('aceptar emite tras el commit a cliente, trabajador asignado y admins', async () => {
      const oferta = {
        id: 'oferta-1',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: new Date(),
      };
      const solicitud = { id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' };
      let commit = false;
      dataSource.transaction.mockImplementation(async (cb) => {
        const r = await cb({
          findOne: jest.fn((entity) => Promise.resolve(entity === Oferta ? oferta : solicitud)),
          find: jest.fn().mockResolvedValue([]),
          update: jest.fn().mockResolvedValue(undefined),
          save: jest.fn((d) => Promise.resolve(d)),
        });
        commit = true;
        return r;
      });
      realtime.emitirA.mockImplementation(() => expect(commit).toBe(true));

      await service.aceptar('oferta-1');

      const destinos = realtime.emitirA.mock.calls.map((c) => c[0]).sort();
      expect(destinos).toEqual(['cliente1', 'trabajador1']);
      expect(realtime.emitirA).toHaveBeenCalledWith('trabajador1', 'solicitud:actualizada', {
        solicitudId: 'solicitud-1',
        estado: 'ejecucion',
      });
      expect(realtime.emitirAAdmins).toHaveBeenCalledTimes(1);
    });

    it('aceptar también avisa a los trabajadores cuyas ofertas pendientes se rechazan', async () => {
      const oferta = {
        id: 'oferta-1',
        solicitudId: 'solicitud-1',
        trabajadorUsername: 'trabajador1',
        createdAt: new Date(),
      };
      const solicitud = { id: 'solicitud-1', clienteUsername: 'cliente1', estado: 'publicado' };
      dataSource.transaction.mockImplementation((cb) =>
        cb({
          findOne: jest.fn((entity) => Promise.resolve(entity === Oferta ? oferta : solicitud)),
          find: jest.fn().mockResolvedValue([
            { trabajadorUsername: 'trabajador2' },
            { trabajadorUsername: 'trabajador3' },
          ]),
          update: jest.fn().mockResolvedValue(undefined),
          save: jest.fn((d) => Promise.resolve(d)),
        }),
      );

      await service.aceptar('oferta-1');

      const destinos = realtime.emitirA.mock.calls.map((c) => c[0]).sort();
      expect(destinos).toEqual(['cliente1', 'trabajador1', 'trabajador2', 'trabajador3']);
    });

    it('aceptar no emite si la transacción falla', async () => {
      dataSource.transaction.mockRejectedValue(new Error('boom'));

      await expect(service.aceptar('oferta-1')).rejects.toThrow();
      expect(realtime.emitirA).not.toHaveBeenCalled();
      expect(realtime.emitirAAdmins).not.toHaveBeenCalled();
    });
  });
});
