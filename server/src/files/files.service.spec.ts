import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { In } from 'typeorm';
import * as fs from 'fs';
import { FilesService } from './files.service';
import { File } from './files.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { POLITICA_FILES } from './files-policy';

const user = (role: JwtPayload['role'], username: string): JwtPayload => ({
  sub: username,
  username,
  role,
  name: username,
});
const dueno = user('cliente', 'cli');
const asignado = user('trabajador', 'trab');
const ajeno = user('trabajador', 'otro');
const clienteAjeno = user('cliente', 'cli2');
const admin = user('admin', 'adm');
const solicitudBase = (estado: string) =>
  ({ id: 'sol-1', clienteUsername: 'cli', trabajadorAsignado: 'trab', estado }) as unknown as Solicitud;

describe('FilesService', () => {
  let service: FilesService;
  let filesRepo: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    findBy: jest.Mock;
    delete: jest.Mock;
  };
  let solicitudesRepo: { findOne: jest.Mock };
  let ofertasRepo: { findOne: jest.Mock };
  let unlinkSpy: jest.SpiedFunction<typeof fs.promises.unlink>;

  beforeEach(async () => {
    filesRepo = {
      find: jest.fn(),
      create: jest.fn((data) => data),
      save: jest.fn().mockResolvedValue(undefined),
      findBy: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
    };

    solicitudesRepo = { findOne: jest.fn().mockResolvedValue(solicitudBase('ejecucion')) };
    ofertasRepo = { findOne: jest.fn().mockResolvedValue({ id: 'of-1', solicitudId: 'sol-1' }) };
    unlinkSpy = jest
      .spyOn(fs.promises, 'unlink')
      .mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FilesService,
        { provide: getRepositoryToken(File), useValue: filesRepo },
        { provide: getRepositoryToken(Solicitud), useValue: solicitudesRepo },
        { provide: getRepositoryToken(Oferta), useValue: ofertasRepo },
      ],
    }).compile();

    service = module.get<FilesService>(FilesService);
  });

  afterEach(() => {
    unlinkSpy.mockRestore();
  });

  describe('find', () => {
    it('busca los archivos por object y objectId', async () => {
      const rows = [{ id: 'file-1', object: 'solicitud', objectId: 'sol-1' }];
      filesRepo.find.mockResolvedValue(rows);

      const resultado = await service.find(dueno, 'solicitud', 'sol-1');

      expect(filesRepo.find).toHaveBeenCalledWith({
        where: { object: 'solicitud', objectId: 'sol-1' },
      });
      expect(resultado).toBe(rows);
    });
  });

  describe('store', () => {
    it('persiste un registro de archivo para un único file', async () => {
      const files = [
        {
          filename: 'abc123.jpg',
          path: 'uploads/abc123.jpg',
        },
      ] as Express.Multer.File[];

      await service.store(dueno, 'solicitud', 'sol-1', files);

      expect(filesRepo.create).toHaveBeenCalledWith([
        {
          name: 'abc123.jpg',
          path: 'uploads/abc123.jpg',
          object: 'solicitud',
          objectId: 'sol-1',
          disk: 'default',
        },
      ]);
      expect(filesRepo.save).toHaveBeenCalledWith([
        {
          name: 'abc123.jpg',
          path: 'uploads/abc123.jpg',
          object: 'solicitud',
          objectId: 'sol-1',
          disk: 'default',
        },
      ]);
    });

    it('persiste un registro de archivo por cada file cuando hay varios', async () => {
      const files = [
        { filename: 'a.jpg', path: 'uploads/a.jpg' },
        { filename: 'b.png', path: 'uploads/b.png' },
      ] as Express.Multer.File[];

      await service.store(dueno, 'solicitud', 'sol-1', files);

      const registrosCreados = filesRepo.create.mock.calls[0][0];
      expect(registrosCreados).toHaveLength(2);
      expect(registrosCreados).toEqual([
        expect.objectContaining({ name: 'a.jpg', path: 'uploads/a.jpg' }),
        expect.objectContaining({ name: 'b.png', path: 'uploads/b.png' }),
      ]);
      expect(filesRepo.save).toHaveBeenCalledTimes(1);
    });

    it('persiste varias fotos junto con un único video correctamente', async () => {
      const files = [
        { filename: 'foto1.jpg', path: 'uploads/foto1.jpg', mimetype: 'image/jpeg' },
        { filename: 'foto2.png', path: 'uploads/foto2.png', mimetype: 'image/png' },
        { filename: 'video1.mp4', path: 'uploads/video1.mp4', mimetype: 'video/mp4' },
      ] as Express.Multer.File[];

      await service.store(dueno, 'correccion', 'cor-1', files);

      const registrosCreados = filesRepo.create.mock.calls[0][0];
      expect(registrosCreados).toHaveLength(3);
      expect(filesRepo.save).toHaveBeenCalledTimes(1);
    });

    it('rechaza la subida si hay más de un video en el mismo envío', async () => {
      const files = [
        { filename: 'video1.mp4', path: 'uploads/video1.mp4', mimetype: 'video/mp4' },
        { filename: 'video2.mov', path: 'uploads/video2.mov', mimetype: 'video/quicktime' },
      ] as Express.Multer.File[];

      await expect(service.store(dueno, 'correccion', 'cor-1', files)).rejects.toThrow(
        new BadRequestException('Solo se permite un video por envío'),
      );
      expect(filesRepo.create).not.toHaveBeenCalled();
      expect(filesRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('autorizar (matriz tipo x rol x acción)', () => {
    const tipos = Object.keys(POLITICA_FILES);

    it('cubre los 9 tipos conocidos', () => {
      expect(tipos.sort()).toEqual(
        [
          'abandonada-antes',
          'abandonada-despues',
          'abandonada-durante',
          'correccion',
          'evidencia-antes',
          'evidencia-despues',
          'evidencia-disputa',
          'evidencia-durante',
          'solicitud',
        ].sort(),
      );
    });

    it('400 con object desconocido (incluye claves de Object.prototype)', async () => {
      await expect(service.autorizar('listar', dueno, 'foo', 'sol-1')).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.autorizar('listar', dueno, 'constructor', 'sol-1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404 si la solicitud no existe (o está soft-deleted)', async () => {
      solicitudesRepo.findOne.mockResolvedValue(null);
      await expect(service.autorizar('listar', dueno, 'solicitud', 'x')).rejects.toBeInstanceOf(NotFoundException);
    });

    const puede = async (accion: 'listar' | 'subir', u: JwtPayload, object: string, estado = 'ejecucion') => {
      solicitudesRepo.findOne.mockResolvedValue(solicitudBase(estado));
      try {
        await service.autorizar(accion, u, object, 'sol-1');
        return true;
      } catch (e) {
        if (e instanceof ForbiddenException) return false;
        throw e;
      }
    };

    const evidencias = ['evidencia-antes', 'evidencia-durante', 'evidencia-despues'];

    it.each([...evidencias, 'evidencia-disputa', 'correccion'])('listar %s: dueño/asignado/admin sí; ajenos no', async (object) => {
      expect(await puede('listar', dueno, object)).toBe(true);
      expect(await puede('listar', asignado, object)).toBe(true);
      expect(await puede('listar', admin, object)).toBe(true);
      expect(await puede('listar', ajeno, object)).toBe(false);
      expect(await puede('listar', clienteAjeno, object)).toBe(false);
      // aunque la solicitud esté publicada, solo 'solicitud' es visible a cualquier trabajador
      expect(await puede('listar', ajeno, object, 'publicado')).toBe(false);
    });

    it('listar solicitud: partes y admin sí; trabajador cualquiera solo en publicado', async () => {
      expect(await puede('listar', dueno, 'solicitud')).toBe(true);
      expect(await puede('listar', asignado, 'solicitud')).toBe(true);
      expect(await puede('listar', admin, 'solicitud')).toBe(true);
      expect(await puede('listar', ajeno, 'solicitud', 'publicado')).toBe(true);
      expect(await puede('listar', ajeno, 'solicitud', 'ejecucion')).toBe(false);
      expect(await puede('listar', clienteAjeno, 'solicitud', 'publicado')).toBe(false);
    });

    it.each(['solicitud', 'correccion'])('subir %s: solo cliente dueño', async (object) => {
      expect(await puede('subir', dueno, object, 'borrador')).toBe(true);
      expect(await puede('subir', clienteAjeno, object)).toBe(false);
      expect(await puede('subir', asignado, object)).toBe(false);
      expect(await puede('subir', ajeno, object)).toBe(false);
      expect(await puede('subir', admin, object)).toBe(false);
    });

    it.each(evidencias)('subir %s: solo trabajador asignado', async (object) => {
      expect(await puede('subir', asignado, object)).toBe(true);
      expect(await puede('subir', ajeno, object)).toBe(false);
      expect(await puede('subir', dueno, object)).toBe(false);
      expect(await puede('subir', admin, object)).toBe(false);
    });

    it('subir evidencia-disputa: dueño o asignado; admin y ajenos no', async () => {
      expect(await puede('subir', dueno, 'evidencia-disputa')).toBe(true);
      expect(await puede('subir', asignado, 'evidencia-disputa')).toBe(true);
      expect(await puede('subir', admin, 'evidencia-disputa')).toBe(false);
      expect(await puede('subir', ajeno, 'evidencia-disputa')).toBe(false);
      expect(await puede('subir', clienteAjeno, 'evidencia-disputa')).toBe(false);
    });

    const abandonadas = ['abandonada-antes', 'abandonada-durante', 'abandonada-despues'];

    it.each(abandonadas)('listar %s: solo cliente dueño y admin', async (object) => {
      expect(await puede('listar', dueno, object, 'publicado')).toBe(true);
      expect(await puede('listar', admin, object, 'publicado')).toBe(true);
      expect(await puede('listar', clienteAjeno, object, 'publicado')).toBe(false);
      expect(await puede('listar', asignado, object, 'publicado')).toBe(false);
      expect(await puede('listar', ajeno, object, 'publicado')).toBe(false);
    });

    it.each(abandonadas)('subir %s: nadie', async (object) => {
      for (const u of [dueno, asignado, admin, ajeno, clienteAjeno]) {
        expect(await puede('subir', u, object, 'publicado')).toBe(false);
      }
    });

    it('abandonada-*: resuelve la solicitud a partir del id de la oferta', async () => {
      ofertasRepo.findOne.mockResolvedValue({ id: 'of-9', solicitudId: 'sol-7' });
      solicitudesRepo.findOne.mockResolvedValue({ ...solicitudBase('publicado'), id: 'sol-7' });

      await service.autorizar('listar', dueno, 'abandonada-antes', 'of-9');

      expect(ofertasRepo.findOne).toHaveBeenCalledWith({ where: { id: 'of-9' } });
      expect(solicitudesRepo.findOne).toHaveBeenCalledWith({ where: { id: 'sol-7' } });
    });

    it('abandonada-*: 404 si la oferta no existe', async () => {
      ofertasRepo.findOne.mockResolvedValue(null);
      await expect(service.autorizar('listar', admin, 'abandonada-antes', 'x')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it.each([...evidencias, 'solicitud', 'evidencia-disputa', 'correccion'])(
      'subir %s: nadie puede si la solicitud está cancelada',
      async (object) => {
        for (const u of [dueno, asignado, admin]) {
          expect(await puede('subir', u, object, 'cancelado')).toBe(false);
        }
      },
    );

    it('listar sigue permitido en una solicitud cancelada', async () => {
      expect(await puede('listar', dueno, 'evidencia-antes', 'cancelado')).toBe(true);
    });

    it('trabajador sin asignado no coincide con solicitud sin trabajadorAsignado', async () => {
      solicitudesRepo.findOne.mockResolvedValue({ ...solicitudBase('publicado'), trabajadorAsignado: undefined });
      await expect(service.autorizar('subir', ajeno, 'evidencia-antes', 'sol-1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('find y store no tocan el repo de archivos si la autorización falla', async () => {
      await expect(service.find(ajeno, 'evidencia-disputa', 'sol-1')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.store(ajeno, 'solicitud', 'sol-1', [])).rejects.toBeInstanceOf(ForbiddenException);
      expect(filesRepo.find).not.toHaveBeenCalled();
      expect(filesRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('elimina las filas correspondientes a los ids indicados y borra los archivos del disco', async () => {
      const ids = ['file-1', 'file-2'];
      filesRepo.findBy.mockResolvedValue([
        { id: 'file-1', path: 'uploads/a.jpg' },
        { id: 'file-2', path: 'uploads/b.png' },
      ]);

      await service.delete(ids);

      expect(filesRepo.findBy).toHaveBeenCalledWith({ id: In(ids) });
      expect(filesRepo.delete).toHaveBeenCalledWith({ id: In(ids) });
      expect(unlinkSpy).toHaveBeenCalledTimes(2);
    });

    it('no lanza error si un archivo ya no existe en disco (ENOENT)', async () => {
      const ids = ['file-1'];
      filesRepo.findBy.mockResolvedValue([{ id: 'file-1', path: 'uploads/a.jpg' }]);
      const enoentError: NodeJS.ErrnoException = Object.assign(new Error('missing'), {
        code: 'ENOENT',
      });
      unlinkSpy.mockRejectedValue(enoentError);

      await expect(service.delete(ids)).resolves.toBeUndefined();
    });

    it('propaga errores del sistema de archivos distintos de ENOENT', async () => {
      const ids = ['file-1'];
      filesRepo.findBy.mockResolvedValue([{ id: 'file-1', path: 'uploads/a.jpg' }]);
      const otroError: NodeJS.ErrnoException = Object.assign(new Error('boom'), {
        code: 'EACCES',
      });
      unlinkSpy.mockRejectedValue(otroError);

      await expect(service.delete(ids)).rejects.toThrow('boom');
    });
  });
});
