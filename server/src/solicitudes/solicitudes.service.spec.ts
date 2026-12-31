import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { getRepositoryToken } from '@nestjs/typeorm';
import { SolicitudesService } from './solicitudes.service';
import { Solicitud } from './solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { File } from '../files/files.entity';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { OfertasService } from '../ofertas/ofertas.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { UsersService } from '../users/users.service';
import { PagosService } from '../pagos/pagos.service';
import { SolicitarCorreccionDto } from './dto/solicitar-correccion.dto';
import { AbrirDisputaDto } from './dto/abrir-disputa.dto';
import { RealtimeService } from '../realtime/realtime.service';

const user = (role: JwtPayload['role'], username: string): JwtPayload => ({
  sub: username,
  username,
  role,
  name: username,
});

describe('SolicitudesService', () => {
  let service: SolicitudesService;
  let repo: { findOne: jest.Mock; save: jest.Mock; remove: jest.Mock };
  let notificacionesService: { crear: jest.Mock; notificarAdmins: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let realtime: { emitirA: jest.Mock; emitirAAdmins: jest.Mock };
  let ofertasService: {
    findBySolicitudIds: jest.Mock;
    existeAceptada: jest.Mock;
    eliminarPorSolicitud: jest.Mock;
    contarPorSolicitud: jest.Mock;
    rechazarPendientes: jest.Mock;
    marcarAbandonada: jest.Mock;
    tieneOfertaDe: jest.Mock;
  };
  let usersService: { findByUsername: jest.Mock };
  let pagosService: {
    findBySolicitud: jest.Mock;
    reembolsar: jest.Mock;
    marcarEstado: jest.Mock;
    moverAConciliacionPorCancelacion: jest.Mock;
    marcarParaConciliacion: jest.Mock;
    emitirEstadosPagosDeSolicitud: jest.Mock;
  };

  beforeEach(async () => {
    repo = {
      findOne: jest.fn(),
      save: jest.fn((data) => Promise.resolve(data)),
      remove: jest.fn((data) => Promise.resolve(data)),
    };
    notificacionesService = {
      crear: jest.fn().mockResolvedValue(undefined),
      notificarAdmins: jest.fn().mockResolvedValue(undefined),
    };
    dataSource = { transaction: jest.fn() };
    ofertasService = {
      findBySolicitudIds: jest.fn(),
      existeAceptada: jest.fn().mockResolvedValue(false),
      eliminarPorSolicitud: jest.fn().mockResolvedValue(undefined),
      contarPorSolicitud: jest.fn().mockResolvedValue(0),
      rechazarPendientes: jest.fn().mockResolvedValue([]),
      marcarAbandonada: jest.fn(),
      tieneOfertaDe: jest.fn().mockResolvedValue(false),
    };
    usersService = { findByUsername: jest.fn().mockResolvedValue(null) };
    pagosService = {
      findBySolicitud: jest.fn().mockResolvedValue(null),
      reembolsar: jest.fn().mockResolvedValue(undefined),
      marcarEstado: jest.fn().mockResolvedValue(undefined),
      moverAConciliacionPorCancelacion: jest.fn().mockResolvedValue(0),
      marcarParaConciliacion: jest.fn().mockResolvedValue(true),
      emitirEstadosPagosDeSolicitud: jest.fn().mockResolvedValue(undefined),
    };

    realtime = { emitirA: jest.fn(), emitirAAdmins: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SolicitudesService,
        { provide: getRepositoryToken(Solicitud), useValue: repo },
        { provide: OfertasService, useValue: ofertasService },
        { provide: NotificacionesService, useValue: notificacionesService },
        { provide: UsersService, useValue: usersService },
        { provide: PagosService, useValue: pagosService },
        { provide: DataSource, useValue: dataSource },
        { provide: RealtimeService, useValue: realtime },
      ],
    }).compile();

    service = module.get<SolicitudesService>(SolicitudesService);
  });

  describe('publicar', () => {
    const id = 'solicitud-1';

    it('pasa de borrador a publicado para el cliente dueño', async () => {
      repo.findOne.mockResolvedValue({ id, clienteUsername: 'cliente1', estado: 'borrador' });

      const resultado = await service.publicar(id, 'cliente1');

      expect(resultado.estado).toBe('publicado');
      expect(repo.save).toHaveBeenCalledTimes(1);
    });

    it('lanza ForbiddenException si no es el dueño, sin guardar', async () => {
      repo.findOne.mockResolvedValue({ id, clienteUsername: 'cliente1', estado: 'borrador' });

      await expect(service.publicar(id, 'otro')).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each(['publicado', 'ejecucion', 'revision', 'finalizado'])(
      'lanza ConflictException sin efectos si el estado es %s',
      async (estado) => {
        repo.findOne.mockResolvedValue({ id, clienteUsername: 'cliente1', estado });

        await expect(service.publicar(id, 'cliente1')).rejects.toThrow(ConflictException);
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it('lanza NotFoundException si la solicitud no existe', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.publicar(id, 'cliente1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('aprobar', () => {
    const id = 'solicitud-1';
    const enRevision = () => ({
      id,
      clienteUsername: 'cliente1',
      estado: 'revision',
      trabajadorAsignado: 'trabajador1',
    });

    it('pasa de revision a finalizado y notifica al trabajador', async () => {
      repo.findOne.mockResolvedValue(enRevision());

      const resultado = await service.aprobar(id, 'cliente1');

      expect(resultado.estado).toBe('finalizado');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'solicitud_finalizada',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
    });

    it('no notifica ni lanza si no hay trabajadorAsignado', async () => {
      repo.findOne.mockResolvedValue({ ...enRevision(), trabajadorAsignado: undefined });

      const resultado = await service.aprobar(id, 'cliente1');

      expect(resultado.estado).toBe('finalizado');
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('libera el pago retenido, sin llamar a Bold', async () => {
      repo.findOne.mockResolvedValue(enRevision());
      pagosService.findBySolicitud.mockResolvedValue({ id: 'pago-1', solicitudId: id });

      await service.aprobar(id, 'cliente1');

      expect(pagosService.findBySolicitud).toHaveBeenCalledWith(id);
      expect(pagosService.marcarEstado).toHaveBeenCalledWith('pago-1', 'liberado');
      expect(pagosService.reembolsar).not.toHaveBeenCalled();
    });

    it.each(['pendiente_reconciliacion_manual', 'conciliado'])(
      'no toca un pago en %s al finalizar',
      async (estado) => {
        repo.findOne.mockResolvedValue(enRevision());
        pagosService.findBySolicitud.mockResolvedValue({ id: 'pago-1', solicitudId: id, estado });

        await expect(service.aprobar(id, 'cliente1')).resolves.toMatchObject({
          estado: 'finalizado',
        });
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
      },
    );

    it('no falla si no hay ningún pago asociado', async () => {
      repo.findOne.mockResolvedValue(enRevision());
      pagosService.findBySolicitud.mockResolvedValue(null);

      await expect(service.aprobar(id, 'cliente1')).resolves.toMatchObject({
        estado: 'finalizado',
      });
      expect(pagosService.marcarEstado).not.toHaveBeenCalled();
    });

    it('no propaga el error si la notificación falla', async () => {
      repo.findOne.mockResolvedValue(enRevision());
      notificacionesService.crear.mockRejectedValue(new Error('boom'));

      await expect(service.aprobar(id, 'cliente1')).resolves.toMatchObject({
        estado: 'finalizado',
      });
    });

    it('lanza ForbiddenException si no es el dueño, sin efectos', async () => {
      repo.findOne.mockResolvedValue(enRevision());

      await expect(service.aprobar(id, 'trabajador1')).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
      expect(pagosService.marcarEstado).not.toHaveBeenCalled();
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it.each(['borrador', 'publicado', 'ejecucion', 'corrigiendo', 'disputa', 'finalizado'])(
      'lanza ConflictException sin efectos si el estado es %s',
      async (estado) => {
        repo.findOne.mockResolvedValue({ ...enRevision(), estado });

        await expect(service.aprobar(id, 'cliente1')).rejects.toThrow(ConflictException);
        expect(repo.save).not.toHaveBeenCalled();
        expect(pagosService.findBySolicitud).not.toHaveBeenCalled();
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
        expect(notificacionesService.crear).not.toHaveBeenCalled();
      },
    );
  });

  describe('obtenerCodigoVerificacion', () => {
    const id = 'solicitud-1';

    it('el cliente dueño puede acceder al código', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        codigoVerificacion: '4321',
      });
      usersService.findByUsername.mockResolvedValue({
        username: 'trabajador1',
        documento: '1234567890',
      });

      const resultado = await service.obtenerCodigoVerificacion(id, 'cliente1');

      expect(resultado.codigo).toBe('4321');
      expect(resultado.documentoFallback).toBe('890');
    });

    it('el trabajador asignado puede acceder al código', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        codigoVerificacion: '4321',
      });
      usersService.findByUsername.mockResolvedValue({
        username: 'trabajador1',
        documento: '1234567890',
      });

      const resultado = await service.obtenerCodigoVerificacion(id, 'trabajador1');

      expect(resultado.codigo).toBe('4321');
    });

    it('lanza ForbiddenException si quien pide el código no es cliente ni trabajador de la solicitud', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        codigoVerificacion: '4321',
      });

      await expect(
        service.obtenerCodigoVerificacion(id, 'otro-usuario'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lanza ConflictException si la solicitud todavía no tiene código', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'publicado',
        codigoVerificacion: undefined,
      });

      await expect(
        service.obtenerCodigoVerificacion(id, 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('omite documentoFallback si el trabajador no tiene documento registrado', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        codigoVerificacion: '4321',
      });
      usersService.findByUsername.mockResolvedValue({
        username: 'trabajador1',
        documento: undefined,
      });

      const resultado = await service.obtenerCodigoVerificacion(id, 'cliente1');

      expect(resultado.documentoFallback).toBeUndefined();
    });
  });

  describe('solicitarCorreccion', () => {
    const id = 'solicitud-1';
    const dto: SolicitarCorreccionDto = { comentario: 'Falta pintar el marco' };

    it('primera solicitud: pasa a corrigiendo e incrementa el contador a 1', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'revision',
        correcciones: [],
        correccionesCount: 0,
      });

      const resultado = await service.solicitarCorreccion(id, dto, 'cliente1');

      expect(resultado.estado).toBe('corrigiendo');
      expect(resultado.correccionesCount).toBe(1);
      expect(resultado.correcciones).toEqual(['Falta pintar el marco']);
      expect(notificacionesService.crear).not.toHaveBeenCalled();
    });

    it('segunda solicitud: pasa a disputa (no vuelve a corrigiendo) y notifica a ambas partes', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'revision',
        correcciones: ['Primera corrección'],
        correccionesCount: 1,
      });

      const resultado = await service.solicitarCorreccion(id, dto, 'cliente1');

      expect(resultado.estado).toBe('disputa');
      expect(resultado.correccionesCount).toBe(1);
      expect(resultado.correcciones).toEqual([
        'Primera corrección',
        'Falta pintar el marco',
      ]);
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'solicitud_en_disputa',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'solicitud_en_disputa',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
    });

    it('lanza ForbiddenException si quien pide la corrección no es el dueño', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        estado: 'revision',
        correcciones: [],
        correccionesCount: 0,
      });

      await expect(
        service.solicitarCorreccion(id, dto, 'otro-cliente'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lanza ConflictException si el estado no es revision', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        estado: 'ejecucion',
        correcciones: [],
        correccionesCount: 0,
      });

      await expect(
        service.solicitarCorreccion(id, dto, 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('subirEvidenciaDisputa', () => {
    const id = 'solicitud-1';

    it('el cliente puede confirmar que subió evidencia de disputa (sin guardar contenido)', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.subirEvidenciaDisputa(id, 'cliente1');

      expect(resultado.estado).toBe('disputa');
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('el trabajador puede confirmar que subió evidencia de disputa (sin guardar contenido)', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.subirEvidenciaDisputa(id, 'trabajador1');

      expect(resultado.estado).toBe('disputa');
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('lanza ForbiddenException si quien sube no es cliente ni trabajador de la solicitud', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      await expect(
        service.subirEvidenciaDisputa(id, 'otro-usuario'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lanza ConflictException si el estado no es disputa', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
      });

      await expect(
        service.subirEvidenciaDisputa(id, 'cliente1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('subirEvidencias', () => {
    const id = 'solicitud-1';

    it('guarda la nota y transiciona a revision cuando el trabajador asignado confirma', async () => {
      repo.findOne.mockResolvedValue({
        id,
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
      });

      const resultado = await service.subirEvidencias(
        id,
        { nota: 'Quedó listo, revisar por favor' },
        'trabajador1',
      );

      expect(resultado.estado).toBe('revision');
      expect(resultado.evidenciaNota).toBe('Quedó listo, revisar por favor');
    });

    it('permite confirmar sin nota', async () => {
      repo.findOne.mockResolvedValue({
        id,
        trabajadorAsignado: 'trabajador1',
        estado: 'corrigiendo',
      });

      const resultado = await service.subirEvidencias(id, {}, 'trabajador1');

      expect(resultado.estado).toBe('revision');
      expect(resultado.evidenciaNota).toBeUndefined();
    });

    it('lanza ForbiddenException si quien confirma no es el trabajador asignado', async () => {
      repo.findOne.mockResolvedValue({
        id,
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
      });

      await expect(
        service.subirEvidencias(id, { nota: 'listo' }, 'otro-trabajador'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lanza ConflictException si el estado no es ejecucion ni corrigiendo', async () => {
      repo.findOne.mockResolvedValue({
        id,
        trabajadorAsignado: 'trabajador1',
        estado: 'revision',
      });

      await expect(
        service.subirEvidencias(id, { nota: 'listo' }, 'trabajador1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('abrirDisputa', () => {
    const id = 'solicitud-1';
    const dto: AbrirDisputaDto = { comentario: 'No estoy de acuerdo con lo pedido' };

    it('abre la disputa y notifica a ambas partes', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        correcciones: [],
        correccionesCount: 0,
      });

      const resultado = await service.abrirDisputa(id, dto, 'trabajador1');

      expect(resultado.estado).toBe('disputa');
      expect(resultado.correcciones).toEqual(['No estoy de acuerdo con lo pedido']);
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'solicitud_en_disputa',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'solicitud_en_disputa',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
    });

    it('lanza NotFoundException si la solicitud no existe', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.abrirDisputa(id, dto, 'trabajador1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('lanza ForbiddenException si el trabajador no está asignado a la solicitud', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
        correcciones: [],
        correccionesCount: 0,
      });

      await expect(
        service.abrirDisputa(id, dto, 'otro-trabajador'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lanza ConflictException desde un estado inválido (publicado)', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'publicado',
        correcciones: [],
        correccionesCount: 0,
      });

      await expect(
        service.abrirDisputa(id, dto, 'trabajador1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('lanza ConflictException si ya está en disputa', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
        correcciones: ['algo'],
        correccionesCount: 1,
      });

      await expect(
        service.abrirDisputa(id, dto, 'trabajador1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('resolverDisputa', () => {
    const id = 'solicitud-1';

    it('reanuda la disputa hacia ejecucion sin setear resolucionDisputa y notifica a ambas partes', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.resolverDisputa(id, 'reanudar');

      expect(resultado.estado).toBe('ejecucion');
      expect(resultado.resolucionDisputa).toBeUndefined();
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'disputa_resuelta',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'disputa_resuelta',
        expect.any(String),
        id,
        'solicitud',
        id,
      );
    });

    it('resuelve la disputa a favor del trabajador, finaliza y notifica con el mensaje específico', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.resolverDisputa(id, 'trabajador');

      expect(resultado.estado).toBe('finalizado');
      expect(resultado.resolucionDisputa).toBe('trabajador');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'disputa_resuelta',
        expect.stringContaining('liberó al trabajador'),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'disputa_resuelta',
        expect.stringContaining('a tu favor'),
        id,
        'solicitud',
        id,
      );
    });

    it('resuelve la disputa a favor del cliente, finaliza y notifica con el mensaje específico', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.resolverDisputa(id, 'cliente');

      expect(resultado.estado).toBe('finalizado');
      expect(resultado.resolucionDisputa).toBe('cliente');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'disputa_resuelta',
        expect.stringContaining('devuelto a ti'),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'disputa_resuelta',
        expect.stringContaining('devuelto al cliente'),
        id,
        'solicitud',
        id,
      );
    });

    it('resuelve la disputa dividiendo el pago 50/50, finaliza y notifica a ambas partes', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'disputa',
      });

      const resultado = await service.resolverDisputa(id, 'mitad');

      expect(resultado.estado).toBe('finalizado');
      expect(resultado.resolucionDisputa).toBe('mitad');
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'disputa_resuelta',
        expect.stringContaining('50/50'),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'trabajador1',
        'disputa_resuelta',
        expect.stringContaining('50/50'),
        id,
        'solicitud',
        id,
      );
    });

    it('lanza NotFoundException si la solicitud no existe', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.resolverDisputa(id, 'reanudar')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('lanza ConflictException si el estado no es disputa (ejecucion)', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
      });

      await expect(service.resolverDisputa(id, 'reanudar')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('lanza ConflictException si el estado no es disputa (publicado)', async () => {
      repo.findOne.mockResolvedValue({
        id,
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'publicado',
      });

      await expect(service.resolverDisputa(id, 'trabajador')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    describe('resolución de pago real contra Bold', () => {
      beforeEach(() => {
        repo.findOne.mockResolvedValue({
          id,
          clienteUsername: 'cliente1',
          trabajadorAsignado: 'trabajador1',
          estado: 'disputa',
        });
        pagosService.findBySolicitud.mockResolvedValue({
          id: 'pago-1',
          solicitudId: id,
          boldReferenceId: 'ref-1',
        });
      });

      it('reanudar no toca el pago en absoluto', async () => {
        await service.resolverDisputa(id, 'reanudar');

        expect(pagosService.findBySolicitud).not.toHaveBeenCalled();
        expect(pagosService.reembolsar).not.toHaveBeenCalled();
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
      });

      it('cliente dispara un reembolso real vía pagosService.reembolsar y no usa marcarEstado', async () => {
        await service.resolverDisputa(id, 'cliente');

        expect(pagosService.findBySolicitud).toHaveBeenCalledWith(id);
        expect(pagosService.reembolsar).toHaveBeenCalledWith(
          'pago-1',
          expect.any(String),
        );
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
      });

      it('cliente con un pago por Botón de pagos (metodo: boton) va a reconciliación manual, no a reembolsar', async () => {
        pagosService.findBySolicitud.mockResolvedValue({
          id: 'pago-1',
          solicitudId: id,
          metodo: 'boton',
          ordenId: 'orden-1',
        });

        await service.resolverDisputa(id, 'cliente');

        expect(pagosService.marcarParaConciliacion).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'pago-1' }),
          'disputa_cliente',
          expect.any(Object),
        );
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
        expect(pagosService.reembolsar).not.toHaveBeenCalled();
      });

      it('trabajador marca el pago como liberado sin llamar a reembolsar', async () => {
        await service.resolverDisputa(id, 'trabajador');

        expect(pagosService.marcarEstado).toHaveBeenCalledWith('pago-1', 'liberado');
        expect(pagosService.reembolsar).not.toHaveBeenCalled();
      });

      it('mitad marca pendiente_reconciliacion_manual sin llamar a reembolsar (Bold no reembolsa parcial)', async () => {
        await service.resolverDisputa(id, 'mitad');

        expect(pagosService.marcarParaConciliacion).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'pago-1' }),
          'disputa_mitad',
          expect.any(Object),
        );
        expect(pagosService.marcarEstado).not.toHaveBeenCalled();
        expect(pagosService.reembolsar).not.toHaveBeenCalled();
      });

      it.each(['cliente', 'mitad', 'trabajador'] as const)(
        '%s no toca un pago en pendiente_reconciliacion_manual ni conciliado',
        async (resolucion) => {
          for (const estado of ['pendiente_reconciliacion_manual', 'conciliado']) {
            pagosService.findBySolicitud.mockResolvedValue({
              id: 'pago-1',
              solicitudId: id,
              estado,
            });
            repo.findOne.mockResolvedValue({
              id,
              clienteUsername: 'cliente1',
              trabajadorAsignado: 'trabajador1',
              estado: 'disputa',
            });

            await service.resolverDisputa(id, resolucion);
          }

          expect(pagosService.marcarEstado).not.toHaveBeenCalled();
          expect(pagosService.marcarParaConciliacion).not.toHaveBeenCalled();
          expect(pagosService.reembolsar).not.toHaveBeenCalled();
        },
      );

      it('no falla la resolución de disputa si no hay ningún pago asociado a la solicitud', async () => {
        pagosService.findBySolicitud.mockResolvedValue(null);

        await expect(service.resolverDisputa(id, 'cliente')).resolves.toMatchObject({
          estado: 'finalizado',
        });
        expect(pagosService.reembolsar).not.toHaveBeenCalled();
      });
    });
  });

  describe('eliminar', () => {
    const id = 'solicitud-1';
    const cliente = user('cliente', 'cliente1');
    const base = (over: Record<string, any> = {}) => ({
      id,
      clienteUsername: 'cliente1',
      estado: 'publicado',
      trabajadorAsignado: undefined,
      ...over,
    });

    it('borra físicamente una solicitud publicada sin ofertas si el dueño coincide', async () => {
      const solicitud = base();
      repo.findOne.mockResolvedValue(solicitud);

      await service.eliminar(id, cliente);

      expect(ofertasService.contarPorSolicitud).toHaveBeenCalledWith(id);
      expect(repo.remove).toHaveBeenCalledWith(solicitud);
    });

    it('permite eliminar un borrador', async () => {
      repo.findOne.mockResolvedValue(base({ estado: 'borrador' }));

      await service.eliminar(id, cliente);

      expect(repo.remove).toHaveBeenCalled();
    });

    it('el admin también puede eliminar una solicitud ajena sin ofertas', async () => {
      repo.findOne.mockResolvedValue(base());

      await service.eliminar(id, user('admin', 'admin1'));

      expect(repo.remove).toHaveBeenCalled();
    });

    it('lanza ForbiddenException si quien pide eliminar no es el dueño de la solicitud', async () => {
      repo.findOne.mockResolvedValue(base());

      await expect(service.eliminar(id, user('cliente', 'otro-cliente'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(repo.remove).not.toHaveBeenCalled();
    });

    it('lanza ConflictException si ya hay un trabajador asignado', async () => {
      repo.findOne.mockResolvedValue(
        base({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }),
      );

      await expect(service.eliminar(id, cliente)).rejects.toBeInstanceOf(ConflictException);
      expect(repo.remove).not.toHaveBeenCalled();
    });

    it.each(['revision', 'corrigiendo', 'disputa', 'finalizado', 'cancelado'])(
      'lanza ConflictException si el estado es %s',
      async (estado) => {
        repo.findOne.mockResolvedValue(base({ estado }));

        await expect(service.eliminar(id, cliente)).rejects.toBeInstanceOf(ConflictException);
        expect(repo.remove).not.toHaveBeenCalled();
      },
    );

    it('lanza ConflictException si la solicitud tiene ofertas (de cualquier estado), también para el admin', async () => {
      repo.findOne.mockResolvedValue(base());
      ofertasService.contarPorSolicitud.mockResolvedValue(2);

      await expect(service.eliminar(id, cliente)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.eliminar(id, user('admin', 'a'))).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(repo.remove).not.toHaveBeenCalled();
      expect(ofertasService.eliminarPorSolicitud).not.toHaveBeenCalled();
    });

    it('lanza NotFoundException si la solicitud no existe', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.eliminar(id, cliente)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('actualizar', () => {
    const base = () => ({
      id: 's', clienteUsername: 'cliente1', clienteNombre: 'C', estado: 'borrador',
      tipo: 'plomeria', descripcion: 'd', presupuesto: 100, ubicacion: 'u', trabajadorAsignado: null,
    });
    const dto = { presupuesto: 500 } as any;

    it('lanza ConflictException si la solicitud está cancelada, sin guardar', async () => {
      repo.findOne.mockResolvedValue({ ...base(), estado: 'cancelado' });

      await expect(service.actualizar('s', {} as any, user('cliente', 'cliente1'))).rejects.toBeInstanceOf(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each([
      ['cliente ajeno', user('cliente', 'otro')],
      ['trabajador', user('trabajador', 'trabajador1')],
    ])('%s recibe 403 sin guardar, en cualquier estado', async (_n, u) => {
      for (const estado of ['borrador', 'publicado', 'ejecucion', 'cancelado']) {
        repo.findOne.mockResolvedValue({ ...base(), estado });
        await expect(service.actualizar('s', dto, u)).rejects.toBeInstanceOf(ForbiddenException);
      }
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each([
      ['cliente dueño', user('cliente', 'cliente1')],
      ['admin', user('admin', 'admin1')],
    ])('%s edita borrador y publicado sin ofertas conservando el estado', async (_n, u) => {
      for (const estado of ['borrador', 'publicado']) {
        repo.findOne.mockResolvedValue({ ...base(), estado });
        const r = await service.actualizar('s', dto, u);
        expect(r.estado).toBe(estado);
        expect(r.presupuesto).toBe(500);
      }
    });

    it.each([
      ['cliente dueño', user('cliente', 'cliente1')],
      ['admin', user('admin', 'admin1')],
    ])('%s recibe 409 si está publicado con ofertas', async (_n, u) => {
      repo.findOne.mockResolvedValue({ ...base(), estado: 'publicado' });
      ofertasService.contarPorSolicitud.mockResolvedValue(1);

      await expect(service.actualizar('s', dto, u)).rejects.toBeInstanceOf(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each(['ejecucion', 'revision', 'corrigiendo', 'disputa', 'finalizado'])(
      'recibe 409 en estado %s (dueño y admin)',
      async (estado) => {
        repo.findOne.mockResolvedValue({ ...base(), estado });
        for (const u of [user('cliente', 'cliente1'), user('admin', 'admin1')]) {
          await expect(service.actualizar('s', dto, u)).rejects.toBeInstanceOf(ConflictException);
        }
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it('solo modifica los campos enviados y nunca estado, id ni dueño', async () => {
      repo.findOne.mockResolvedValue(base());

      const r = await service.actualizar(
        's',
        { descripcion: 'nueva', id: 'B', estado: 'finalizado', clienteUsername: 'x', trabajadorAsignado: 'y' } as any,
        user('cliente', 'cliente1'),
      );

      expect(r).toMatchObject({
        id: 's', estado: 'borrador', clienteUsername: 'cliente1', trabajadorAsignado: null,
        descripcion: 'nueva', presupuesto: 100, ubicacion: 'u', tipo: 'plomeria',
      });
      expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 's' } });
    });

    it('notifica al cliente dueño solo cuando edita un admin', async () => {
      repo.findOne.mockResolvedValue(base());
      await service.actualizar('s', dto, user('cliente', 'cliente1'));
      expect(notificacionesService.crear).not.toHaveBeenCalled();

      await service.actualizar('s', dto, user('admin', 'admin1'));
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1', 'solicitud_editada_admin', expect.any(String), 's', undefined, undefined,
      );
    });

    it('una notificación fallida no rompe la edición', async () => {
      repo.findOne.mockResolvedValue(base());
      notificacionesService.crear.mockRejectedValue(new Error('boom'));

      await expect(service.actualizar('s', dto, user('admin', 'admin1'))).resolves.toMatchObject({ presupuesto: 500 });
    });
  });

  describe('guardas de solo lectura sobre una solicitud cancelada', () => {
    const cancelada = { id: 's', clienteUsername: 'cliente1', trabajadorAsignado: 'trabajador1', estado: 'cancelado' };
    beforeEach(() => repo.findOne.mockResolvedValue({ ...cancelada }));

    it.each([
      ['publicar', () => service.publicar('s', 'cliente1')],
      ['aprobar', () => service.aprobar('s', 'cliente1')],
      ['subirEvidencias', () => service.subirEvidencias('s', { nota: 'x' } as any, 'trabajador1')],
      ['subirEvidenciaDisputa', () => service.subirEvidenciaDisputa('s', 'cliente1')],
      ['solicitarCorreccion', () => service.solicitarCorreccion('s', { comentario: 'x' } as any, 'cliente1')],
      ['abrirDisputa', () => service.abrirDisputa('s', { comentario: 'x' } as any, 'trabajador1')],
      ['resolverDisputa', () => service.resolverDisputa('s', 'reanudar')],
    ])('%s responde 409 sin guardar', async (_n, fn) => {
      await expect(fn()).rejects.toBeInstanceOf(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('findAll (visibilidad)', () => {
    const lista = [
      { id: 's1', clienteUsername: 'cliente1', clienteNombre: 'Ana Maria Perez', ubicacion: 'Calle 1 #2-3, Chapinero, Bogotá', estado: 'publicado' },
      { id: 's3', clienteUsername: 'cliente2', clienteNombre: 'Luis Gomez', ubicacion: 'Calle 9 #1-1, Cali', estado: 'ejecucion', trabajadorAsignado: 'trabajador1' },
    ];
    const oferta = (id: string, solicitudId: string, trabajadorUsername: string) => ({ id, solicitudId, trabajadorUsername });
    let qb: any;
    beforeEach(() => {
      qb = {
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(lista),
      };
      (repo as any).createQueryBuilder = jest.fn().mockReturnValue(qb);
      ofertasService.findBySolicitudIds.mockResolvedValue(
        new Map([
          ['s1', [oferta('o1', 's1', 'trabajador1'), oferta('o2', 's1', 'trabajador2')]],
          ['s3', [oferta('o3', 's3', 'trabajador1')]],
        ]),
      );
    });

    it('filtra en la consulta por rol: cliente solo las suyas', async () => {
      await service.findAll(user('cliente', 'cliente1'));

      expect(qb.where).toHaveBeenCalledWith('s.clienteUsername = :username', { username: 'cliente1' });
    });

    it('filtra en la consulta por rol: trabajador publicado, asignado u oferta propia', async () => {
      await service.findAll(user('trabajador', 'trabajador1'));

      const [cond, params] = qb.where.mock.calls[0];
      expect(cond).toContain("s.estado = 'publicado'");
      expect(cond).toContain('s.trabajadorAsignado = :username');
      expect(cond).toContain('FROM ofertas o WHERE o.trabajadorUsername = :username');
      expect(params).toEqual({ username: 'trabajador1' });
    });

    it('admin sin filtro; rol desconocido, vacío sin consultar', async () => {
      await service.findAll(user('admin', 'admin1'));
      expect(qb.where).not.toHaveBeenCalled();

      qb.getMany.mockClear();
      await expect(service.findAll(user('otro' as any, 'x'))).resolves.toEqual([]);
      expect(qb.getMany).not.toHaveBeenCalled();
    });

    it('el cliente es privilegiado solo en sus solicitudes y ve todas sus ofertas', async () => {
      qb.getMany.mockResolvedValue([lista[0]]);
      const r = await service.findAll(user('cliente', 'cliente1'));

      const privilegiadas = ofertasService.findBySolicitudIds.mock.calls[0][1] as Set<string>;
      expect([...privilegiadas]).toEqual(['s1']);
      expect(r[0].ofertas.map((o) => o.id)).toEqual(['o1', 'o2']);
      expect(r[0].ubicacion).toBe('Calle 1 #2-3, Chapinero, Bogotá');
    });

    it('el admin es privilegiado en todas y no recorta', async () => {
      const r = await service.findAll(user('admin', 'admin1'));

      const privilegiadas = ofertasService.findBySolicitudIds.mock.calls[0][1] as Set<string>;
      expect([...privilegiadas].sort()).toEqual(['s1', 's3']);
      expect(r[0].ofertas).toHaveLength(2);
      expect(r[0].clienteNombre).toBe('Ana Maria Perez');
    });

    it('el trabajador no es privilegiado, solo ve sus ofertas y recibe datos recortados salvo en la asignada', async () => {
      const r = await service.findAll(user('trabajador', 'trabajador1'));

      const privilegiadas = ofertasService.findBySolicitudIds.mock.calls[0][1] as Set<string>;
      expect(privilegiadas.size).toBe(0);
      expect(r[0].ofertas.map((o) => o.id)).toEqual(['o1']);
      expect(r[0].ubicacion).toBe('Bogotá');
      expect(r[0].clienteNombre).toBe('Ana');
      // asignada: datos completos
      expect(r[1].ubicacion).toBe('Calle 9 #1-1, Cali');
      expect(r[1].clienteNombre).toBe('Luis Gomez');
    });

    it('otro trabajador sin oferta en s1 no ve la oferta de trabajador1', async () => {
      const r = await service.findAll(user('trabajador', 'trabajador3'));

      expect(r.every((s) => s.ofertas.length === 0)).toBe(true);
    });

    it('hace una sola consulta de ofertas (sin N+1)', async () => {
      await service.findAll(user('admin', 'admin1'));

      expect(ofertasService.findBySolicitudIds).toHaveBeenCalledTimes(1);
    });
  });

  describe('findOneVisible', () => {
    const fila = (over: object = {}) => ({
      id: 's', clienteUsername: 'cliente1', clienteNombre: 'Ana Perez', ubicacion: 'Calle 1 #2, Bogotá',
      estado: 'publicado', trabajadorAsignado: null, codigoVerificacion: '123456', ...over,
    });
    beforeEach(() => {
      ofertasService.tieneOfertaDe.mockResolvedValue(false);
    });

    it('404 si no existe', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findOneVisible('s', user('admin', 'a'))).rejects.toBeInstanceOf(NotFoundException);
    });

    it('nunca devuelve codigoVerificacion, para ningún rol', async () => {
      for (const [u, over] of [
        [user('admin', 'a'), {}],
        [user('cliente', 'cliente1'), {}],
        [user('trabajador', 'trabajador1'), { estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }],
        [user('trabajador', 'trabajador2'), {}],
      ] as const) {
        repo.findOne.mockResolvedValue(fila(over));
        const r = await service.findOneVisible('s', u);
        expect(r).not.toHaveProperty('codigoVerificacion');
      }
    });

    it('cliente ajeno recibe 404', async () => {
      repo.findOne.mockResolvedValue(fila());
      await expect(service.findOneVisible('s', user('cliente', 'otro'))).rejects.toBeInstanceOf(NotFoundException);
    });

    it('admin ve un borrador; cliente dueño ve su borrador completo', async () => {
      repo.findOne.mockResolvedValue(fila({ estado: 'borrador' }));
      await expect(service.findOneVisible('s', user('admin', 'a'))).resolves.toMatchObject({ ubicacion: 'Calle 1 #2, Bogotá' });
      await expect(service.findOneVisible('s', user('cliente', 'cliente1'))).resolves.toMatchObject({ clienteNombre: 'Ana Perez' });
    });

    it('trabajador no asignado ve una publicada recortada', async () => {
      repo.findOne.mockResolvedValue(fila());
      const r = await service.findOneVisible('s', user('trabajador', 'trabajador2'));
      expect(r).toMatchObject({ ubicacion: 'Bogotá', clienteNombre: 'Ana' });
      expect(ofertasService.tieneOfertaDe).not.toHaveBeenCalled();
    });

    it('trabajador sin relación con una solicitud no publicada recibe 404', async () => {
      for (const estado of ['borrador', 'ejecucion', 'cancelado']) {
        repo.findOne.mockResolvedValue(fila({ estado, trabajadorAsignado: estado === 'ejecucion' ? 'otro' : null }));
        await expect(service.findOneVisible('s', user('trabajador', 'trabajador2'))).rejects.toBeInstanceOf(NotFoundException);
      }
    });

    it('trabajador con oferta ve la cancelada como historial, recortada', async () => {
      repo.findOne.mockResolvedValue(fila({ estado: 'cancelado' }));
      ofertasService.tieneOfertaDe.mockResolvedValue(true);
      await expect(service.findOneVisible('s', user('trabajador', 'trabajador2'))).resolves.toMatchObject({
        estado: 'cancelado', ubicacion: 'Bogotá',
      });
    });

    it('trabajador asignado ve datos completos', async () => {
      repo.findOne.mockResolvedValue(fila({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }));
      await expect(service.findOneVisible('s', user('trabajador', 'trabajador1'))).resolves.toMatchObject({
        ubicacion: 'Calle 1 #2, Bogotá', clienteNombre: 'Ana Perez',
      });
    });
  });

  describe('motivosCancelacion', () => {
    it('expone la lista cerrada por rol con códigos y textos', () => {
      const m = service.motivosCancelacion();

      expect(Object.keys(m).sort()).toEqual(['admin', 'cliente', 'trabajador']);
      expect(m.cliente).toContainEqual({ codigo: 'ya_no_necesito', texto: 'Ya no necesito el servicio' });
      expect(m.trabajador.map((x) => x.codigo)).toContain('sin_disponibilidad');
      expect(m.admin.map((x) => x.codigo)).toContain('problema_de_pago');
    });
  });

  describe('cancelar', () => {
    const id = 'solicitud-1';
    const cliente = user('cliente', 'cliente1');
    const admin = user('admin', 'admin1');
    const dto = { motivo: 'ya_no_necesito' };
    const dtoAdmin = { motivo: 'duplicada_o_prueba' };

    const mkSolicitud = (over: Record<string, any> = {}) => ({
      id,
      clienteUsername: 'cliente1',
      estado: 'publicado',
      trabajadorAsignado: null,
      ...over,
    });
    const mkManager = (solicitud: any, totalOfertas = 0) => {
      const manager = {
        findOne: jest.fn((entity) =>
          Promise.resolve(entity === Solicitud ? solicitud : null),
        ),
        count: jest.fn().mockResolvedValue(totalOfertas),
        remove: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
        softDelete: jest.fn().mockResolvedValue(undefined),
        save: jest.fn((d) => Promise.resolve(d)),
      };
      dataSource.transaction.mockImplementation((cb) => cb(manager));
      return manager;
    };

    describe('validación del motivo (400)', () => {
      it('motivo que no es de la lista del rol', async () => {
        mkManager(mkSolicitud());

        await expect(
          service.cancelar(id, cliente, { motivo: 'sin_disponibilidad' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.cancelar(id, admin, { motivo: 'ya_no_necesito' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(dataSource.transaction).not.toHaveBeenCalled();
      });

      it('"otro" sin detalle (o solo espacios) es 400; con detalle pasa', async () => {
        const manager = mkSolicitud();
        mkManager(manager);

        await expect(service.cancelar(id, cliente, { motivo: 'otro' })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        await expect(
          service.cancelar(id, cliente, { motivo: 'otro', detalle: '   ' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.cancelar(id, cliente, { motivo: 'otro', detalle: 'porque sí' }),
        ).resolves.toBeNull();
      });

      it('un trabajador no puede usar cancelar (403; para eso está abandonar)', async () => {
        await expect(
          service.cancelar(id, user('trabajador', 't'), { motivo: 'sin_disponibilidad' }),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });
    });

    describe('errores de acceso y estado', () => {
      it('404 si no existe o ya tiene soft delete', async () => {
        mkManager(null);

        await expect(service.cancelar(id, cliente, dto)).rejects.toBeInstanceOf(NotFoundException);
      });

      it('403 si el cliente no es el dueño; el admin puede sobre una ajena', async () => {
        mkManager(mkSolicitud({ clienteUsername: 'otro' }));

        await expect(service.cancelar(id, cliente, dto)).rejects.toBeInstanceOf(ForbiddenException);
        await expect(service.cancelar(id, admin, dtoAdmin)).resolves.toBeNull();
      });

      it.each(['revision', 'corrigiendo'])('403 al cliente en %s (solo admin)', async (estado) => {
        const manager = mkManager(mkSolicitud({ estado, trabajadorAsignado: 't1' }));

        await expect(service.cancelar(id, cliente, dto)).rejects.toBeInstanceOf(ForbiddenException);
        expect(manager.save).not.toHaveBeenCalled();
        expect(pagosService.moverAConciliacionPorCancelacion).not.toHaveBeenCalled();
      });

      it.each(['finalizado', 'cancelado', 'disputa'])('409 en %s para cliente y admin', async (estado) => {
        const manager = mkManager(mkSolicitud({ estado, trabajadorAsignado: 't1' }));

        await expect(service.cancelar(id, cliente, dto)).rejects.toBeInstanceOf(ConflictException);
        await expect(service.cancelar(id, admin, dtoAdmin)).rejects.toBeInstanceOf(ConflictException);
        expect(manager.save).not.toHaveBeenCalled();
        expect(manager.remove).not.toHaveBeenCalled();
        expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      });
    });

    describe('borrado físico (borrador / publicado sin ofertas)', () => {
      it.each(['borrador', 'publicado'])('%s sin ofertas: remove, devuelve null, no notifica a nadie', async (estado) => {
        const solicitud = mkSolicitud({ estado });
        const manager = mkManager(solicitud, 0);

        await expect(service.cancelar(id, cliente, dto)).resolves.toBeNull();

        expect(manager.remove).toHaveBeenCalledWith(solicitud);
        expect(manager.softDelete).not.toHaveBeenCalled();
        expect(manager.update).not.toHaveBeenCalled();
        expect(notificacionesService.crear).not.toHaveBeenCalled();
        expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      });

      it('el admin sobre una publicada sin ofertas también borra físico sin notificar', async () => {
        const manager = mkManager(mkSolicitud(), 0);

        await expect(service.cancelar(id, admin, dtoAdmin)).resolves.toBeNull();

        expect(manager.remove).toHaveBeenCalled();
        expect(notificacionesService.crear).not.toHaveBeenCalled();
        expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      });
    });

    describe('soft delete (publicado con ofertas)', () => {
      const rechazadas = [
        { id: 'o1', trabajadorUsername: 'trab-a' },
        { id: 'o2', trabajadorUsername: 'trab-b' },
      ];

      it('rechaza pendientes, guarda datos de cancelación, soft delete, devuelve null (204) y notifica', async () => {
        const manager = mkManager(mkSolicitud(), 3);
        ofertasService.rechazarPendientes.mockResolvedValue(rechazadas);

        await expect(service.cancelar(id, cliente, dto)).resolves.toBeNull();

        expect(ofertasService.rechazarPendientes).toHaveBeenCalledWith(manager, id);
        expect(pagosService.moverAConciliacionPorCancelacion).toHaveBeenCalledWith(manager, id);
        expect(manager.update).toHaveBeenCalledWith(
          Solicitud,
          { id },
          expect.objectContaining({
            canceladaPor: 'cliente1',
            canceladaRol: 'cliente',
            canceladaAt: expect.any(Date),
            motivoCancelacion: 'ya_no_necesito',
            motivoCancelacionDetalle: null,
          }),
        );
        expect(manager.softDelete).toHaveBeenCalledWith(Solicitud, { id });
        expect(manager.remove).not.toHaveBeenCalled();
        // Notificaciones: cada trabajador con oferta rechazada con el motivo + todos los admins.
        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'trab-a',
          'oferta_rechazada_por_cancelacion',
          expect.stringContaining('Ya no necesito el servicio'),
          id,
          'solicitud',
          id,
        );
        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'trab-b',
          'oferta_rechazada_por_cancelacion',
          expect.any(String),
          id,
          'solicitud',
          id,
        );
        expect(notificacionesService.crear).toHaveBeenCalledTimes(2);
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'solicitud_cancelada_admin',
          expect.stringContaining('Ya no necesito el servicio'),
          id,
          'solicitud',
          id,
          'cliente1',
        );
      });

      it('pago en curso -> manual: lo refleja en el aviso a admins', async () => {
        mkManager(mkSolicitud(), 1);
        pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

        await service.cancelar(id, cliente, dto);

        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'solicitud_cancelada_admin',
          expect.stringContaining('conciliación manual'),
          id,
          'solicitud',
          id,
          'cliente1',
        );
      });

      it('el motivo "otro" con detalle viaja en el texto y se guarda el detalle', async () => {
        const manager = mkManager(mkSolicitud(), 1);
        ofertasService.rechazarPendientes.mockResolvedValue(rechazadas);

        await service.cancelar(id, cliente, { motivo: 'otro', detalle: 'me mudo de casa' });

        expect(manager.update).toHaveBeenCalledWith(
          Solicitud,
          { id },
          expect.objectContaining({ motivoCancelacion: 'otro', motivoCancelacionDetalle: 'me mudo de casa' }),
        );
        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'trab-a',
          'oferta_rechazada_por_cancelacion',
          expect.stringContaining('me mudo de casa'),
          id,
          'solicitud',
          id,
        );
      });

      it('si canceló un admin, el cliente también es notificado (con aviso del dinero si hubo pago) y el admin ejecutor no', async () => {
        mkManager(mkSolicitud(), 1);
        pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

        await service.cancelar(id, admin, dtoAdmin);

        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'cliente1',
          'solicitud_cancelada',
          expect.stringMatching(/Solicitud duplicada o de prueba[\s\S]*sin reembolso automático/),
          id,
          'solicitud',
          id,
        );
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'solicitud_cancelada_admin',
          expect.any(String),
          id,
          'solicitud',
          id,
          'admin1',
        );
      });

      it('un fallo al notificar no tumba la cancelación', async () => {
        mkManager(mkSolicitud(), 1);
        ofertasService.rechazarPendientes.mockResolvedValue(rechazadas);
        notificacionesService.crear.mockRejectedValue(new Error('boom'));

        await expect(service.cancelar(id, cliente, dto)).resolves.toBeNull();
      });
    });

    describe('estado cancelado (ejecucion / revision / corrigiendo)', () => {
      it('cliente en ejecucion: queda cancelado (200), pago -> manual, oferta aceptada intacta, notifica trabajador y admins', async () => {
        const manager = mkManager(mkSolicitud({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }), 1);
        pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

        const r = await service.cancelar(id, cliente, { motivo: 'problema_con_trabajador', detalle: 'no llegó' });

        expect(r).toMatchObject({
          id,
          estado: 'cancelado',
          canceladaPor: 'cliente1',
          canceladaRol: 'cliente',
          motivoCancelacion: 'problema_con_trabajador',
          motivoCancelacionDetalle: 'no llegó',
          trabajadorAsignado: 'trabajador1',
        });
        expect(pagosService.moverAConciliacionPorCancelacion).toHaveBeenCalledWith(manager, id);
        expect(ofertasService.rechazarPendientes).not.toHaveBeenCalled();
        expect(manager.softDelete).not.toHaveBeenCalled();
        expect(manager.remove).not.toHaveBeenCalled();
        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'trabajador1',
          'solicitud_cancelada',
          expect.stringContaining('Tuve un problema con el trabajador'),
          id,
          'solicitud',
          id,
        );
        expect(notificacionesService.crear).toHaveBeenCalledTimes(1); // el cliente ejecutor no se notifica
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledTimes(1);
      });

      it('admin en ejecucion: cliente y trabajador son notificados, no el admin ejecutor', async () => {
        mkManager(mkSolicitud({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }), 1);

        const r = await service.cancelar(id, admin, dtoAdmin);

        expect(r).toMatchObject({ estado: 'cancelado', canceladaRol: 'admin', canceladaPor: 'admin1' });
        const destinatarios = notificacionesService.crear.mock.calls.map((c) => c[0]).sort();
        expect(destinatarios).toEqual(['cliente1', 'trabajador1']);
        expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
          'solicitud_cancelada_admin',
          expect.any(String),
          id,
          'solicitud',
          id,
          'admin1',
        );
      });

      it.each(['revision', 'corrigiendo'])('admin en %s: cancelado, pago manual', async (estado) => {
        mkManager(mkSolicitud({ estado, trabajadorAsignado: 'trabajador1' }), 1);
        pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

        const r = await service.cancelar(id, admin, dtoAdmin);

        expect(r).toMatchObject({ estado: 'cancelado' });
        expect(pagosService.moverAConciliacionPorCancelacion).toHaveBeenCalled();
      });

      it('admin en revision sin pago (filas viejas): cancelado sin tocar pago', async () => {
        mkManager(mkSolicitud({ estado: 'revision', trabajadorAsignado: 'trabajador1' }), 1);
        pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(0);

        const r = await service.cancelar(id, admin, dtoAdmin);

        expect(r).toMatchObject({ estado: 'cancelado' });
        expect(notificacionesService.crear).toHaveBeenCalledWith(
          'cliente1',
          'solicitud_cancelada',
          expect.not.stringContaining('reembolso'),
          id,
          'solicitud',
          id,
        );
      });

      it('nunca llama a reembolsar', async () => {
        mkManager(mkSolicitud({ estado: 'ejecucion', trabajadorAsignado: 'trabajador1' }), 1);

        await service.cancelar(id, cliente, dto);

        expect(pagosService.reembolsar).not.toHaveBeenCalled();
      });
    });
  });

  describe('abandonar', () => {
    const id = 'solicitud-1';
    const trabajador = user('trabajador', 'trabajador1');
    const dto = { motivo: 'sin_disponibilidad' };

    const mkSolicitud = (over: Record<string, any> = {}) => ({
      id,
      clienteUsername: 'cliente1',
      estado: 'ejecucion',
      trabajadorAsignado: 'trabajador1',
      codigoVerificacion: '1234',
      correcciones: ['algo'],
      correccionesCount: 1,
      evidenciaNota: 'nota del trabajo',
      ...over,
    });
    const mkManager = (solicitud: any) => {
      const manager = {
        findOne: jest.fn((entity) => Promise.resolve(entity === Solicitud ? solicitud : null)),
        update: jest.fn().mockResolvedValue(undefined),
        save: jest.fn((d) => Promise.resolve(d)),
      };
      dataSource.transaction.mockImplementation((cb) => cb(manager));
      return manager;
    };

    it('vuelve a publicado, limpia trabajador/código/correcciones/nota y marca la oferta abandonada', async () => {
      const manager = mkManager(mkSolicitud());
      ofertasService.marcarAbandonada.mockResolvedValue({ id: 'oferta-acept' });
      pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

      const r = await service.abandonar(id, trabajador, { motivo: 'otro', detalle: 'me enfermé' });

      expect(r).toMatchObject({
        estado: 'publicado',
        trabajadorAsignado: null,
        codigoVerificacion: null,
        correcciones: [],
        correccionesCount: 0,
        evidenciaNota: null,
      });
      expect(ofertasService.marcarAbandonada).toHaveBeenCalledWith(manager, id, {
        motivo: 'otro',
        detalle: 'me enfermé',
        evidenciaNota: 'nota del trabajo',
      });
      expect(pagosService.moverAConciliacionPorCancelacion).toHaveBeenCalledWith(
        manager,
        id,
        'abandono',
      );
      expect(manager.save).toHaveBeenCalledTimes(1);
    });

    it('re-vincula los archivos de evidencia (antes/durante/despues) a la oferta abandonada conservando la etapa', async () => {
      const manager = mkManager(mkSolicitud());
      ofertasService.marcarAbandonada.mockResolvedValue({ id: 'oferta-acept' });

      await service.abandonar(id, trabajador, dto);

      for (const etapa of ['antes', 'durante', 'despues']) {
        expect(manager.update).toHaveBeenCalledWith(
          File,
          { object: `evidencia-${etapa}`, objectId: id },
          { object: `abandonada-${etapa}`, objectId: 'oferta-acept' },
        );
      }
      expect(manager.update).toHaveBeenCalledTimes(3);
    });

    it('notifica al cliente (publicada de nuevo + dinero en revisión) y a los admins, no al trabajador', async () => {
      mkManager(mkSolicitud());
      ofertasService.marcarAbandonada.mockResolvedValue({ id: 'oferta-acept' });
      pagosService.moverAConciliacionPorCancelacion.mockResolvedValue(1);

      await service.abandonar(id, trabajador, dto);

      expect(notificacionesService.crear).toHaveBeenCalledTimes(1);
      expect(notificacionesService.crear).toHaveBeenCalledWith(
        'cliente1',
        'solicitud_abandonada',
        expect.stringMatching(/No tengo disponibilidad[\s\S]*volvió a publicarse[\s\S]*revisión del equipo/),
        id,
        'solicitud',
        id,
      );
      expect(notificacionesService.notificarAdmins).toHaveBeenCalledWith(
        'solicitud_abandonada_admin',
        expect.stringContaining('No tengo disponibilidad'),
        id,
        'solicitud',
        id,
        'trabajador1',
      );
    });

    it('400 si el motivo no es de trabajador o "otro" sin detalle, sin abrir transacción', async () => {
      await expect(
        service.abandonar(id, trabajador, { motivo: 'ya_no_necesito' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.abandonar(id, trabajador, { motivo: 'otro' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('404 si no existe', async () => {
      mkManager(null);

      await expect(service.abandonar(id, trabajador, dto)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('403 si no es el trabajador asignado', async () => {
      const manager = mkManager(mkSolicitud({ trabajadorAsignado: 'otro' }));

      await expect(service.abandonar(id, trabajador, dto)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it.each(['publicado', 'revision', 'corrigiendo', 'disputa', 'finalizado', 'cancelado'])(
      '409 si el estado es %s (solo ejecucion)',
      async (estado) => {
        const manager = mkManager(mkSolicitud({ estado }));

        await expect(service.abandonar(id, trabajador, dto)).rejects.toBeInstanceOf(ConflictException);
        expect(manager.save).not.toHaveBeenCalled();
        expect(ofertasService.marcarAbandonada).not.toHaveBeenCalled();
        expect(notificacionesService.notificarAdmins).not.toHaveBeenCalled();
      },
    );

    it('409 si no hay oferta aceptada que abandonar (la transacción se revierte)', async () => {
      const manager = mkManager(mkSolicitud());
      ofertasService.marcarAbandonada.mockResolvedValue(null);

      await expect(service.abandonar(id, trabajador, dto)).rejects.toBeInstanceOf(ConflictException);
      expect(manager.save).not.toHaveBeenCalled();
      expect(pagosService.moverAConciliacionPorCancelacion).not.toHaveBeenCalled();
    });

    it('nunca llama a reembolsar', async () => {
      mkManager(mkSolicitud());
      ofertasService.marcarAbandonada.mockResolvedValue({ id: 'o' });

      await service.abandonar(id, trabajador, dto);

      expect(pagosService.reembolsar).not.toHaveBeenCalled();
    });
  });

  describe('tiempo real (solicitud:actualizada)', () => {
    it('publicar emite al cliente y a admins con ids + estado', async () => {
      repo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        trabajadorAsignado: null,
        estado: 'borrador',
      });

      await service.publicar('solicitud-1', 'cliente1');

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

    it('publicar no emite si no es el dueño', async () => {
      repo.findOne.mockResolvedValue({ id: 's', clienteUsername: 'cliente1', estado: 'borrador' });

      await expect(service.publicar('s', 'otro')).rejects.toThrow();
      expect(realtime.emitirA).not.toHaveBeenCalled();
      expect(realtime.emitirAAdmins).not.toHaveBeenCalled();
    });

    it('subirEvidencias emite a cliente y trabajador asignado, sin duplicar', async () => {
      repo.findOne.mockResolvedValue({
        id: 'solicitud-1',
        clienteUsername: 'cliente1',
        trabajadorAsignado: 'trabajador1',
        estado: 'ejecucion',
      });

      await service.subirEvidencias('solicitud-1', { nota: 'listo' } as any, 'trabajador1');

      expect(realtime.emitirA.mock.calls.map((c) => c[0]).sort()).toEqual([
        'cliente1',
        'trabajador1',
      ]);
      expect(realtime.emitirA).toHaveBeenCalledWith('cliente1', 'solicitud:actualizada', {
        solicitudId: 'solicitud-1',
        estado: 'revision',
      });
    });

    it('un fallo del canal no rompe la transición (emitirA ya no lanza, pero se tolera el resto)', async () => {
      repo.findOne.mockResolvedValue({ id: 's', clienteUsername: 'c', estado: 'borrador' });

      await expect(service.publicar('s', 'c')).resolves.toMatchObject({ estado: 'publicado' });
    });
  });
});
