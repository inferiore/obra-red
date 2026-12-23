import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type TipoTrabajo =
  | 'albanileria'
  | 'plomeria'
  | 'electricidad'
  | 'carpinteria'
  | 'pintura'
  | 'soldadura'
  | 'techado'
  | 'demolicion'
  | 'yeso'
  | 'otro';

export type SolicitudEstado =
  | 'borrador'
  | 'publicado'
  | 'ejecucion'
  | 'revision'
  | 'corrigiendo'
  | 'disputa'
  | 'finalizado'
  | 'cancelado';

@Entity('solicitudes')
export class Solicitud {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  clienteUsername: string;

  @Column()
  clienteNombre: string;

  @Column({ type: 'varchar' })
  tipo: TipoTrabajo;

  @Column({ type: 'text' })
  descripcion: string;

  @Column({ type: 'int' })
  presupuesto: number;

  @Column()
  ubicacion: string;

  @Column({ type: 'varchar', default: 'borrador' })
  estado: SolicitudEstado;

  @Column({ type: 'varchar', nullable: true })
  trabajadorAsignado?: string | null;

  @Column({ type: 'text', nullable: true })
  evidenciaNota?: string | null;

  @Column({ type: 'simple-json', default: '[]' })
  correcciones: string[];

  @Column({ type: 'int', default: 0 })
  correccionesCount: number;

  @Column({ type: 'varchar', nullable: true })
  resolucionDisputa?: 'trabajador' | 'cliente' | 'mitad';

  @Column({ type: 'varchar', nullable: true })
  codigoVerificacion?: string | null;

  // Datos de cancelación: se llenan tanto en el soft delete como en el estado
  // `cancelado` (quedan en la fila para auditoría).
  @Column({ type: 'varchar', nullable: true })
  canceladaPor?: string | null;

  @Column({ type: 'varchar', nullable: true })
  canceladaRol?: 'cliente' | 'trabajador' | 'admin' | null;

  @Column({ type: 'datetime', nullable: true })
  canceladaAt?: Date | null;

  @Column({ type: 'varchar', nullable: true })
  motivoCancelacion?: string | null;

  @Column({ type: 'text', nullable: true })
  motivoCancelacionDetalle?: string | null;

  @CreateDateColumn()
  createdAt: Date;

  // Soft delete: TypeORM excluye automáticamente las filas con deletedAt en
  // todos los find*/QueryBuilder. Nunca es no-nulo en una respuesta de la API.
  @DeleteDateColumn({ nullable: true })
  deletedAt?: Date | null;
}
