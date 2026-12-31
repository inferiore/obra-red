import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotificacionesService } from './notificaciones.service';
import { Notificacion } from './notificacion.entity';
import { User } from '../users/user.entity';
import { EMAIL_PROVIDER } from '../email/email-provider.interface';
import { RealtimeService } from '../realtime/realtime.service';

describe('NotificacionesService', () => {
  let service: NotificacionesService;
  let notificacionesRepo: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
  };

  let usersRepo: { find: jest.Mock; findOne: jest.Mock };
  let emailProvider: { enviar: jest.Mock };
  let realtime: { emitirA: jest.Mock; emitirAAdmins: jest.Mock };
  let env: Record<string, string | undefined>;

  beforeEach(async () => {
    usersRepo = { find: jest.fn().mockResolvedValue([]), findOne: jest.fn() };
    emailProvider = { enviar: jest.fn().mockResolvedValue(undefined) };
    env = {};
    notificacionesRepo = {
      create: jest.fn((data) => data),
      save: jest.fn((data) => Promise.resolve({ id: 'notificacion-1', ...data })),
      find: jest.fn(),
      findOne: jest.fn(),
    };

    realtime = { emitirA: jest.fn(), emitirAAdmins: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificacionesService,
        { provide: getRepositoryToken(Notificacion), useValue: notificacionesRepo },
        { provide: getRepositoryToken(User), useValue: usersRepo },
        { provide: EMAIL_PROVIDER, useValue: emailProvider },
        { provide: ConfigService, useValue: { get: (k: string) => env[k] } },
        { provide: RealtimeService, useValue: realtime },
      ],
    }).compile();

    service = module.get<NotificacionesService>(NotificacionesService);
  });

  describe('crear', () => {
    it('crea y guarda una notificación con solicitudId', async () => {
      const resultado = await service.crear(
        'cliente1',
        'nueva_oferta',
        'Recibiste una nueva oferta en tu solicitud',
        'solicitud-1',
      );

      expect(notificacionesRepo.create).toHaveBeenCalledWith({
        userUsername: 'cliente1',
        tipo: 'nueva_oferta',
        mensaje: 'Recibiste una nueva oferta en tu solicitud',
        solicitudId: 'solicitud-1',
        object: null,
        objectId: null,
      });
      expect(notificacionesRepo.save).toHaveBeenCalled();
      expect(resultado).toMatchObject({
        userUsername: 'cliente1',
        tipo: 'nueva_oferta',
        solicitudId: 'solicitud-1',
      });
    });

    it('usa null como solicitudId, object y objectId por defecto cuando no se proveen', async () => {
      await service.crear('cliente1', 'nueva_oferta', 'mensaje');

      expect(notificacionesRepo.create).toHaveBeenCalledWith({
        userUsername: 'cliente1',
        tipo: 'nueva_oferta',
        mensaje: 'mensaje',
        solicitudId: null,
        object: null,
        objectId: null,
      });
    });

    it('persiste object y objectId cuando se proveen', async () => {
      const resultado = await service.crear(
        'cliente1',
        'nueva_oferta',
        'Recibiste una nueva oferta en tu solicitud',
        'solicitud-1',
        'oferta',
        'oferta-1',
      );

      expect(notificacionesRepo.create).toHaveBeenCalledWith({
        userUsername: 'cliente1',
        tipo: 'nueva_oferta',
        mensaje: 'Recibiste una nueva oferta en tu solicitud',
        solicitudId: 'solicitud-1',
        object: 'oferta',
        objectId: 'oferta-1',
      });
      expect(resultado).toMatchObject({
        object: 'oferta',
        objectId: 'oferta-1',
      });
    });
  });

  describe('notificarAdmins', () => {
    it('crea una notificación por cada usuario con rol admin', async () => {
      usersRepo.find.mockResolvedValue([{ username: 'admin1' }, { username: 'admin2' }]);

      await service.notificarAdmins('pago_sin_confirmar_admin', 'msg', 'solicitud-1', 'pago', 'pago-1');

      expect(usersRepo.find).toHaveBeenCalledWith({ where: { role: 'admin' } });
      expect(notificacionesRepo.create).toHaveBeenCalledTimes(2);
      expect(notificacionesRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userUsername: 'admin2',
          tipo: 'pago_sin_confirmar_admin',
          objectId: 'pago-1',
        }),
      );
    });

    it('no notifica al admin excluido (quien ejecuta la acción)', async () => {
      usersRepo.find.mockResolvedValue([{ username: 'admin1' }, { username: 'admin2' }]);

      await service.notificarAdmins('t', 'm', 'solicitud-1', 'solicitud', 'solicitud-1', 'admin1');

      expect(notificacionesRepo.create).toHaveBeenCalledTimes(1);
      expect(notificacionesRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ userUsername: 'admin2' }),
      );
    });

    it('no propaga errores al buscar admins', async () => {
      usersRepo.find.mockRejectedValue(new Error('db caída'));

      await expect(service.notificarAdmins('t', 'm')).resolves.toBeUndefined();
    });

    it('si falla la notificación de un admin, sigue con los demás y no propaga', async () => {
      usersRepo.find.mockResolvedValue([{ username: 'admin1' }, { username: 'admin2' }]);
      notificacionesRepo.save
        .mockRejectedValueOnce(new Error('falló'))
        .mockResolvedValueOnce({ id: 'n2' });

      await expect(service.notificarAdmins('t', 'm')).resolves.toBeUndefined();
      expect(notificacionesRepo.save).toHaveBeenCalledTimes(2);
    });
  });

  describe('findMine', () => {
    it('busca las notificaciones del usuario ordenadas por createdAt DESC', async () => {
      notificacionesRepo.find.mockResolvedValue([]);

      await service.findMine('cliente1');

      expect(notificacionesRepo.find).toHaveBeenCalledWith({
        where: { userUsername: 'cliente1' },
        order: { createdAt: 'DESC' },
      });
    });
  });

  describe('marcarLeida', () => {
    it('marca la notificación como leída si pertenece al usuario', async () => {
      notificacionesRepo.findOne.mockResolvedValue({
        id: 'notificacion-1',
        userUsername: 'cliente1',
        leido: false,
      });

      const resultado = await service.marcarLeida('notificacion-1', 'cliente1');

      expect(notificacionesRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'notificacion-1', userUsername: 'cliente1' },
      });
      expect(resultado.leido).toBe(true);
      expect(notificacionesRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ leido: true }),
      );
    });

    it('lanza NotFoundException si no existe o no pertenece al usuario', async () => {
      notificacionesRepo.findOne.mockResolvedValue(null);

      await expect(
        service.marcarLeida('notificacion-1', 'otro-usuario'),
      ).rejects.toThrow(NotFoundException);
      expect(notificacionesRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('despacho de correo', () => {
    const flush = () => new Promise((r) => setImmediate(r));
    const usuario = { username: 'cliente1', email: 'c@x.co', notificacionesEmail: true };

    beforeEach(() => {
      env = { EMAIL_ACTIVO: 'true', APP_URL: 'https://app.test' };
      usersRepo.findOne.mockResolvedValue(usuario);
    });

    it('envía correo para un tipo de la lista blanca', async () => {
      await service.crear('cliente1', 'nueva_oferta', 'Mensaje');
      await flush();
      expect(emailProvider.enviar).toHaveBeenCalledTimes(1);
      const arg = emailProvider.enviar.mock.calls[0][0];
      expect(arg.para).toBe('c@x.co');
      expect(arg.html).toContain('https://app.test/dashboard');
    });

    it('no envía con el flag apagado o distinto de "true"', async () => {
      env.EMAIL_ACTIVO = 'TRUE';
      await service.crear('cliente1', 'nueva_oferta', 'm');
      await flush();
      expect(emailProvider.enviar).not.toHaveBeenCalled();
    });

    it('no envía para tipos fuera de la lista', async () => {
      await service.crear('cliente1', 'nuevo_mensaje', 'm');
      await flush();
      expect(emailProvider.enviar).not.toHaveBeenCalled();
    });

    it('no envía sin email o con opt-out', async () => {
      usersRepo.findOne.mockResolvedValue({ ...usuario, email: null });
      await service.crear('cliente1', 'nueva_oferta', 'm');
      usersRepo.findOne.mockResolvedValue({ ...usuario, notificacionesEmail: false });
      await service.crear('cliente1', 'nueva_oferta', 'm');
      await flush();
      expect(emailProvider.enviar).not.toHaveBeenCalled();
    });

    it('un error del provider no rompe crear ni notificarAdmins', async () => {
      emailProvider.enviar.mockRejectedValue(new Error('caído'));
      await expect(service.crear('cliente1', 'nueva_oferta', 'm')).resolves.toBeDefined();
      usersRepo.find.mockResolvedValue([{ username: 'admin', role: 'admin' }]);
      usersRepo.findOne.mockResolvedValue({ ...usuario, username: 'admin' });
      await expect(
        service.notificarAdmins('pago_sin_confirmar_admin', 'm'),
      ).resolves.toBeUndefined();
      await flush();
      expect(emailProvider.enviar).toHaveBeenCalledTimes(2);
    });

    it('un error al buscar el usuario no rompe crear', async () => {
      usersRepo.findOne.mockRejectedValue(new Error('db'));
      await expect(service.crear('cliente1', 'nueva_oferta', 'm')).resolves.toBeDefined();
      await flush();
    });

    it('redirige a EMAIL_REDIRIGIR_A indicando el destinatario original', async () => {
      env.EMAIL_REDIRIGIR_A = 'prueba@x.co';
      await service.crear('cliente1', 'nueva_oferta', 'm');
      await flush();
      const arg = emailProvider.enviar.mock.calls[0][0];
      expect(arg.para).toBe('prueba@x.co');
      expect(arg.asunto).toContain('c@x.co');
      expect(arg.texto).toContain('c@x.co');
    });
  });

  describe('tiempo real (notificacion:nueva)', () => {
    it('crear emite la notificación guardada solo a su dueño', async () => {
      const resultado = await service.crear('cliente1', 'nueva_oferta', 'msg', 'solicitud-1');

      expect(realtime.emitirA).toHaveBeenCalledTimes(1);
      expect(realtime.emitirA).toHaveBeenCalledWith('cliente1', 'notificacion:nueva', resultado);
      expect(realtime.emitirAAdmins).not.toHaveBeenCalled();
    });

    it('notificarAdmins emite a cada admin su propia notificación (sin el excluido)', async () => {
      usersRepo.find.mockResolvedValue([{ username: 'adm1' }, { username: 'adm2' }]);

      await service.notificarAdmins('pago_sin_confirmar_admin', 'msg', 's1', 'pago', 'p1', 'adm2');

      expect(realtime.emitirA).toHaveBeenCalledTimes(1);
      expect(realtime.emitirA).toHaveBeenCalledWith(
        'adm1',
        'notificacion:nueva',
        expect.objectContaining({ userUsername: 'adm1' }),
      );
    });

    it('si la emisión lanza, la notificación igual se crea y no se propaga', async () => {
      realtime.emitirA.mockImplementation(() => {
        throw new Error('socket caído');
      });

      await expect(service.crear('cliente1', 'nueva_oferta', 'msg')).resolves.toBeDefined();
      expect(notificacionesRepo.save).toHaveBeenCalled();
    });
  });
});
