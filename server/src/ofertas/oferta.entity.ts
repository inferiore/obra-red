import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Solicitud } from '../solicitudes/solicitud.entity';

export type OfertaEstado = 'pendiente' | 'aceptada' | 'rechazada' | 'abandonada';

@Entity('ofertas')
export class Oferta {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Solicitud, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'solicitudId' })
  solicitud: Solicitud;

  @Column()
  solicitudId: string;

  @Column()
  trabajadorUsername: string;

  @Column({ type: 'int' })
  precio: number;

  // Porcentaje de tarifa de servicio vigente al crear la oferta (snapshot).
  // 0 en ofertas anteriores al lanzamiento de la tarifa.
  @Column({ type: 'real', default: 0 })
  tarifaServicioPorcentaje: number;

  @Column({ type: 'int', nullable: true })
  tiempoEstimadoDias?: number;

  @Column({ type: 'date', nullable: true })
  fechaInicio?: string;

  @Column({ type: 'text' })
  mensaje: string;

  @Column({ type: 'varchar', default: 'pendiente' })
  estado: OfertaEstado;

  // Datos del abandono (solo en ofertas `abandonada`). `evidenciaNota` es la
  // nota de evidencias que el trabajador había dejado en la solicitud; los
  // archivos se re-vinculan a esta oferta como object `abandonada-*`.
  @Column({ type: 'varchar', nullable: true })
  motivoAbandono?: string | null;

  @Column({ type: 'text', nullable: true })
  motivoAbandonoDetalle?: string | null;

  @Column({ type: 'datetime', nullable: true })
  abandonadaAt?: Date | null;

  @Column({ type: 'text', nullable: true })
  evidenciaNota?: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
