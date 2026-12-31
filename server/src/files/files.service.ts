import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { File } from './files.entity';
import { In, Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { uploadsDir } from './uploads-dir';
import { POLITICA_FILES } from './files-policy';

export type AccionFiles = 'listar' | 'subir';

@Injectable()
export class FilesService {
  constructor(
    @InjectRepository(File) private readonly filesRepo: Repository<File>,
    @InjectRepository(Solicitud)
    private readonly solicitudesRepo: Repository<Solicitud>,
    @InjectRepository(Oferta) private readonly ofertasRepo: Repository<Oferta>,
  ) {}

  async autorizar(
    accion: AccionFiles,
    user: JwtPayload,
    object: string,
    objectId: string,
  ): Promise<void> {
    // Query/body pueden llegar como array (?object[]=...): solo se aceptan strings.
    if (typeof object !== 'string' || (objectId !== undefined && typeof objectId !== 'string')) {
      throw new BadRequestException('Parámetros de archivo inválidos');
    }
    const politica = Object.prototype.hasOwnProperty.call(POLITICA_FILES, object)
      ? POLITICA_FILES[object]
      : undefined;
    if (!politica) throw new BadRequestException('Tipo de archivo desconocido');
    if (!objectId) throw new NotFoundException('Solicitud no encontrada');

    const solicitudId = await politica.resolverSolicitudId(objectId, {
      ofertasRepo: this.ofertasRepo,
    });
    if (!solicitudId) throw new NotFoundException('Solicitud no encontrada');
    const solicitud = await this.solicitudesRepo.findOne({
      where: { id: solicitudId },
    });
    if (!solicitud) throw new NotFoundException('Solicitud no encontrada');

    const permitido =
      accion === 'listar'
        ? politica.puedeListar(user, solicitud)
        : politica.puedeSubir(user, solicitud);
    if (!permitido) {
      throw new ForbiddenException('No tienes permiso para esta acción sobre los archivos');
    }
  }

  async find(user: JwtPayload, object: string, objectId: string): Promise<File[]> {
    await this.autorizar('listar', user, object, objectId);
    const ofertasRepo = this.filesRepo.find({
      where: { object, objectId },
    });
    return ofertasRepo;
  }
  async store(
    user: JwtPayload,
    object: string,
    objectId: string,
    files: Array<Express.Multer.File>,
  ) {
    await this.autorizar('subir', user, object, objectId);
    const videosCount = files.filter((file) =>
      file.mimetype?.startsWith('video/'),
    ).length;
    if (videosCount > 1) {
      throw new BadRequestException('Solo se permite un video por envío');
    }

    const filesObject = files.map((item) => {
      return {
        name: item.filename,
        path: item.path,
        object: object,
        objectId: objectId,
        disk: 'default',
      };
    });
    const filesCreate = this.filesRepo.create(filesObject);
    await this.filesRepo.save(filesCreate);
  }
  async delete(ids: Array<string>) {
    const files = await this.filesRepo.findBy({ id: In(ids) }).then((data) => {
      return data.map((item) => item.path);
    });
    await this.filesRepo.delete({ id: In(ids) });
    await this.deleteFiles(files);
  }

  async deleteFiles(filenames: string[]) {
    const deletePromises = filenames.map((filename) =>
      fs.promises
        .unlink(path.join(uploadsDir(), path.basename(filename)))
        .catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err;
        }),
    );

    await Promise.all(deletePromises);
  }
}
