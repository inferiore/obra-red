import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// Bitácora de cada POST recibido en /pagos/webhook, tal cual llegó (cuerpo
// crudo), guardado ANTES de procesarlo — incluso con firma inválida. Sirve para
// auditar y depurar la integración con Bold (Bold recomienda guardar los
// eventos recibidos). Nunca se usa para decidir el estado de un pago.
export type ResultadoBoldEvento =
  | 'recibido' // insertado, procesamiento en curso (o el proceso murió)
  | 'firma_invalida'
  | 'sin_identificador'
  | 'pago_desconocido'
  | 'aplicado'
  | 'ya_terminal'
  | 'tipo_ignorado'
  | 'conciliado'
  | 'solicitud_cancelada'
  | 'tras_resolucion_manual'
  | 'carrera_perdida'
  | 'error';

@Entity('bold_eventos')
export class BoldEvento {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @CreateDateColumn()
  recibidoEn: Date;

  // type del payload (SALE_APPROVED, SALE_REJECTED, VOID_APPROVED, ...).
  @Column({ type: 'varchar', nullable: true })
  tipo: string | null;

  // data.payment_id (ID de transacción de Bold).
  @Column({ type: 'varchar', nullable: true })
  paymentId: string | null;

  // data.metadata.reference (nuestro ordenId en Botón de pagos).
  @Index()
  @Column({ type: 'varchar', nullable: true })
  referencia: string | null;

  @Column({ type: 'boolean', default: false })
  firmaValida: boolean;

  @Column({ type: 'varchar', default: 'recibido' })
  resultado: ResultadoBoldEvento;

  // Pago local al que se asoció el evento, si se encontró.
  @Column({ type: 'varchar', nullable: true })
  pagoId: string | null;

  // Header x-bold-signature tal como llegó (es un HMAC, no un secreto).
  @Column({ type: 'varchar', nullable: true })
  firma: string | null;

  // Cuerpo crudo (UTF-8) exactamente como lo envió Bold.
  @Column({ type: 'text' })
  cuerpo: string;

  @Column({ type: 'text', nullable: true })
  error: string | null;
}
