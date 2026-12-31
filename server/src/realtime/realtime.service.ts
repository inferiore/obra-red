import { Injectable, Logger } from '@nestjs/common';
import { RealtimeGateway, SALA_ADMIN, salaUsuario } from './realtime.gateway';

// Única API para emitir eventos en tiempo real. Nunca lanza: un fallo del canal
// jamás debe romper la operación de negocio que lo dispara.
@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);

  constructor(private readonly gateway: RealtimeGateway) {}

  emitirA(username: string, evento: string, payload: unknown): void {
    try {
      this.gateway.server?.to(salaUsuario(username)).emit(evento, payload);
    } catch (err) {
      this.logger.error(
        `No se pudo emitir '${evento}' a ${username}`,
        err instanceof Error ? err.stack : err,
      );
    }
  }

  emitirAAdmins(evento: string, payload: unknown): void {
    try {
      this.gateway.server?.to(SALA_ADMIN).emit(evento, payload);
    } catch (err) {
      this.logger.error(
        `No se pudo emitir '${evento}' a admins`,
        err instanceof Error ? err.stack : err,
      );
    }
  }
}
