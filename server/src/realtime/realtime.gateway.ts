import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { JwtPayload } from '../auth/jwt-payload.interface';

export const salaUsuario = (username: string): string => `user:${username}`;
export const SALA_ADMIN = 'rol:admin';

// Tope de setTimeout (~24,8 días); más allá se dispara de inmediato.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

// Canal solo servidor -> cliente: no hay @SubscribeMessage, el cliente no
// puede unirse a salas ni enviar eventos que el servidor procese. CORS abierto
// igual que app.enableCors() del HTTP.
@WebSocketGateway({ path: '/socket.io', cors: { origin: '*' } })
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly timersExpiracion = new Map<string, NodeJS.Timeout>();

  @WebSocketServer()
  server!: Server;

  constructor(private readonly jwtService: JwtService) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const token: unknown = client.handshake?.auth?.token;
      if (typeof token !== 'string' || !token) {
        client.disconnect(true);
        return;
      }
      // El secreto se lee al momento de la llamada (no a nivel de módulo):
      // ver el gotcha de JWT_SECRET en CLAUDE.md. Mismo valor por defecto que
      // AuthModule/JwtStrategy.
      const payload = await this.jwtService.verifyAsync<
        JwtPayload & { exp?: number }
      >(token, { secret: process.env.JWT_SECRET ?? 'dev-secret-change-me' });
      if (!payload?.username) {
        client.disconnect(true);
        return;
      }
      client.data.user = payload;
      await client.join(salaUsuario(payload.username));
      if (payload.role === 'admin') await client.join(SALA_ADMIN);

      if (typeof payload.exp === 'number') {
        const ms = Math.min(
          Math.max(payload.exp * 1000 - Date.now(), 0),
          MAX_TIMEOUT_MS,
        );
        const timer = setTimeout(() => client.disconnect(true), ms);
        timer.unref();
        this.timersExpiracion.set(client.id, timer);
      }
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    const timer = this.timersExpiracion.get(client.id);
    if (timer) {
      clearTimeout(timer);
      this.timersExpiracion.delete(client.id);
    }
  }
}
