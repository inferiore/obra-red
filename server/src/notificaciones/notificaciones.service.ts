import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Notificacion } from './notificacion.entity';
import { User } from '../users/user.entity';

@Injectable()
export class NotificacionesService {
  private readonly logger = new Logger(NotificacionesService.name);

  constructor(
    @InjectRepository(Notificacion)
    private readonly notificacionesRepo: Repository<Notificacion>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
  ) {}

  // Notifica a todos los usuarios con rol admin (menos `excluirUsername`). Resiliente: cualquier error
  // (al buscar admins o al crear una notificación) se loguea y nunca se
  // propaga, para no romper el flujo de pagos que la invoca.
  async notificarAdmins(
    tipo: string,
    mensaje: string,
    solicitudId?: string,
    object?: string,
    objectId?: string,
    excluirUsername?: string,
  ): Promise<void> {
    let admins: User[];
    try {
      admins = await this.usersRepo.find({ where: { role: 'admin' } });
    } catch (err) {
      this.logger.error(
        `No se pudo buscar admins para la notificación '${tipo}'`,
        err instanceof Error ? err.stack : err,
      );
      return;
    }
    for (const admin of admins) {
      // Quien ejecuta la acción no recibe su propia notificación.
      if (excluirUsername && admin.username === excluirUsername) continue;
      try {
        await this.crear(admin.username, tipo, mensaje, solicitudId, object, objectId);
      } catch (err) {
        this.logger.error(
          `No se pudo crear la notificación '${tipo}' para el admin ${admin.username}`,
          err instanceof Error ? err.stack : err,
        );
      }
    }
  }

  crear(
    userUsername: string,
    tipo: string,
    mensaje: string,
    solicitudId?: string,
    object?: string,
    objectId?: string,
  ): Promise<Notificacion> {
    const notificacion = this.notificacionesRepo.create({
      userUsername,
      tipo,
      mensaje,
      solicitudId: solicitudId ?? null,
      object: object ?? null,
      objectId: objectId ?? null,
    });
    return this.notificacionesRepo.save(notificacion);
  }

  findMine(userUsername: string): Promise<Notificacion[]> {
    return this.notificacionesRepo.find({
      where: { userUsername },
      order: { createdAt: 'DESC' },
    });
  }

  async marcarLeida(id: string, userUsername: string): Promise<Notificacion> {
    const notificacion = await this.notificacionesRepo.findOne({
      where: { id, userUsername },
    });
    if (!notificacion) throw new NotFoundException('Notificación no encontrada');
    notificacion.leido = true;
    return this.notificacionesRepo.save(notificacion);
  }
}
