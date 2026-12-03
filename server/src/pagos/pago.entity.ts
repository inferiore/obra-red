import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

// Nunca se agrega aquí ningún campo con datos de tarjeta (número/CVV) — esos
// solo viajan de memoria hacia Bold y se descartan, nunca se persisten.
export type PagoEstado =
  | 'pendiente'
  | 'aprobado'
  | 'rechazado'
  | 'retenido'
  | 'liberado'
  | 'reembolsado'
  | 'pendiente_reconciliacion_manual';

@Entity('pagos')
export class Pago {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  solicitudId: string;

  @Column()
  ofertaId: string;

  @Column({ type: 'int' })
  monto: number;

  @Column({ type: 'varchar', default: 'pendiente' })
  estado: PagoEstado;

  @Column({ type: 'varchar', nullable: true })
  boldPaymentIntentId?: string;

  @Column({ type: 'varchar', nullable: true })
  boldReferenceId?: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
