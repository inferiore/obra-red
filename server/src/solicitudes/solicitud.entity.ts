import {
  Column,
  CreateDateColumn,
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
  | 'finalizado';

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

  @Column({ nullable: true })
  trabajadorAsignado?: string;

  @Column({ type: 'text', nullable: true })
  evidenciaNota?: string;

  @Column({ type: 'simple-json', default: '[]' })
  correcciones: string[];

  @Column({ type: 'int', default: 0 })
  correccionesCount: number;

  @Column({ type: 'varchar', nullable: true })
  resolucionDisputa?: 'trabajador' | 'cliente' | 'mitad';

  @Column({ type: 'varchar', nullable: true })
  codigoVerificacion?: string;

  @CreateDateColumn()
  createdAt: Date;
}
