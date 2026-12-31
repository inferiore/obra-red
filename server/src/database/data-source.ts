import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { User } from '../users/user.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { Calificacion } from '../calificaciones/calificacion.entity';
import { File } from '../files/files.entity';
import { Notificacion } from '../notificaciones/notificacion.entity';
import { Mensaje } from '../mensajes/mensaje.entity';
import { Pago } from '../pagos/pago.entity';
import { BoldEvento } from '../pagos/bold-evento.entity';

export const AppDataSource = new DataSource({
  type: 'sqlite',
  database: process.env.DB_PATH ?? 'obrared.sqlite',
  entities: [User, Solicitud, Oferta, Calificacion, File, Notificacion, Mensaje, Pago, BoldEvento],
  migrations: ['src/database/migrations/*.ts'],
  synchronize: false,
  // Keep the CLI datasource (migrations) consistent with the runtime
  // connection in app.module.ts — see the comment there for why.
  enableWAL: true,
  busyTimeout: 5000,
});
