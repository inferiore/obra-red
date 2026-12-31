import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { User } from './users/user.entity';
import { Solicitud } from './solicitudes/solicitud.entity';
import { Oferta } from './ofertas/oferta.entity';
import { Calificacion } from './calificaciones/calificacion.entity';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { SolicitudesModule } from './solicitudes/solicitudes.module';
import { OfertasModule } from './ofertas/ofertas.module';
import { CalificacionesModule } from './calificaciones/calificaciones.module';
import { UploadsModule } from './uploads/upload.module';
import { File } from './files/files.entity';
import { Notificacion } from './notificaciones/notificacion.entity';
import { NotificacionesModule } from './notificaciones/notificaciones.module';
import { Mensaje } from './mensajes/mensaje.entity';
import { MensajesModule } from './mensajes/mensajes.module';
import { Pago } from './pagos/pago.entity';
import { BoldEvento } from './pagos/bold-evento.entity';
import { PagosModule } from './pagos/pagos.module';
import { RealtimeModule } from './realtime/realtime.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'sqlite',
      database: process.env.DB_PATH ?? 'obrared.sqlite',
      entities: [
        User,
        Solicitud,
        Oferta,
        Calificacion,
        File,
        Notificacion,
        Mensaje,
        Pago,
        BoldEvento,
      ],
      migrations: ['dist/database/migrations/*.js'],
      // In-memory DB (e2e tests) has no migrations to run against, so build
      // its schema straight from the entities instead.
      synchronize: process.env.DB_PATH === ':memory:',
      // Rollback-journal mode (sqlite's default) takes an exclusive lock on
      // the whole DB file for the duration of every write, blocking all
      // concurrent reads until it's released. WAL lets reads proceed while a
      // write is in flight; busyTimeout makes any writer that still collides
      // retry for up to 5s instead of failing immediately with SQLITE_BUSY.
      // TypeORM's sqlite driver runs these as PRAGMAs right after connecting
      // (see node_modules/typeorm/driver/sqlite/SqliteDriver.js).
      enableWAL: true,
      busyTimeout: 5000,
    }),
    AuthModule,
    UsersModule,
    SolicitudesModule,
    OfertasModule,
    CalificacionesModule,
    NotificacionesModule,
    MensajesModule,
    UploadsModule,
    PagosModule,
    RealtimeModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
