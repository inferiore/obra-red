import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { isEmail } from 'class-validator';
import { Repository } from 'typeorm';
import { Notificacion } from './notificacion.entity';
import { User } from '../users/user.entity';
import { RealtimeService } from '../realtime/realtime.service';
import { EMAIL_PROVIDER } from '../email/email-provider.interface';
import type { EmailProvider } from '../email/email-provider.interface';
import {
  renderCorreoNotificacion,
  tipoTieneCorreo,
} from '../email/templates/correo-notificacion';

@Injectable()
export class NotificacionesService {
  private readonly logger = new Logger(NotificacionesService.name);

  constructor(
    @InjectRepository(Notificacion)
    private readonly notificacionesRepo: Repository<Notificacion>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
    private readonly configService: ConfigService,
    private readonly realtimeService: RealtimeService,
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
        await this.crear(
          admin.username,
          tipo,
          mensaje,
          solicitudId,
          object,
          objectId,
        );
      } catch (err) {
        this.logger.error(
          `No se pudo crear la notificación '${tipo}' para el admin ${admin.username}`,
          err instanceof Error ? err.stack : err,
        );
      }
    }
  }

  async crear(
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
    const guardada = await this.notificacionesRepo.save(notificacion);
    this.despachar(guardada);
    return guardada;
  }

  // Punto único de despacho de canales adicionales al in-app (ya persistido).
  // Cada canal es independiente y resiliente: sin await y sin propagar errores,
  // para que un fallo nunca afecte la notificación guardada ni la operación de
  // negocio. Canales: WebSocket (notificacion:nueva) y correo.
  private despachar(notificacion: Notificacion): void {
    // RealtimeService.emitirA nunca lanza; el try/catch es un cinturón extra.
    try {
      this.realtimeService.emitirA(
        notificacion.userUsername,
        'notificacion:nueva',
        notificacion,
      );
    } catch (err) {
      this.logger.error(
        `No se pudo emitir notificacion:nueva a ${notificacion.userUsername}`,
        err instanceof Error ? err.stack : err,
      );
    }
    void this.despacharCorreo(notificacion).catch((err) =>
      this.logger.error(
        `No se pudo enviar el correo de la notificación '${notificacion.tipo}' a ${notificacion.userUsername}`,
        err instanceof Error ? err.stack : err,
      ),
    );
  }

  private async despacharCorreo(notificacion: Notificacion): Promise<void> {
    if (this.configService.get<string>('EMAIL_ACTIVO') !== 'true') return;
    if (!tipoTieneCorreo(notificacion.tipo)) return;

    const user = await this.usersRepo.findOne({
      where: { username: notificacion.userUsername },
    });
    const email = user?.email?.trim();
    // Usuarios creados antes de @IsEmail() pueden tener un email inválido guardado.
    if (
      !user ||
      !email ||
      !isEmail(email) ||
      user.notificacionesEmail === false
    )
      return;

    const redirigirA = this.configService
      .get<string>('EMAIL_REDIRIGIR_A')
      ?.trim();
    const appUrl =
      this.configService.get<string>('APP_URL') || 'http://localhost:8080';
    const { asunto, html, texto } = renderCorreoNotificacion({
      tipo: notificacion.tipo,
      mensaje: notificacion.mensaje,
      appUrl,
      destinatarioOriginal: redirigirA ? email : undefined,
    });
    await this.emailProvider.enviar({
      para: redirigirA || email,
      asunto,
      html,
      texto,
    });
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
    if (!notificacion)
      throw new NotFoundException('Notificación no encontrada');
    notificacion.leido = true;
    return this.notificacionesRepo.save(notificacion);
  }
}
