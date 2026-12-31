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
  | 'sin_confirmar'
  | 'aprobado'
  | 'rechazado'
  | 'retenido'
  | 'liberado'
  | 'reembolsado'
  | 'pendiente_reconciliacion_manual'
  | 'conciliado';

export type OrigenConciliacion =
  | 'disputa_mitad'
  | 'disputa_cliente'
  | 'cancelacion'
  | 'abandono'
  | 'webhook_tras_cancelacion'
  | 'conflicto_webhook'
  | 'fallo_aceptar';

export type ResultadoConciliacion =
  | 'sin_cobro'
  | 'reembolso_total'
  | 'liberado_total'
  | 'repartido';

// Producto de Bold con el que se originó el pago — determina con qué llave
// se verifica su webhook (ver verificar-firma-hmac.util.ts) y qué pasa en
// una disputa (resolverPagoDeDisputa en solicitudes.service.ts).
export type PagoMetodo = 'api_pagos_en_linea' | 'boton';

@Entity('pagos')
export class Pago {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  solicitudId: string;

  @Column()
  ofertaId: string;

  @Column({ type: 'int' })
  monto: number; // total cobrado al cliente (montoBase + tarifaServicio)

  @Column({ type: 'int', default: 0 })
  montoBase: number;

  @Column({ type: 'int', default: 0 })
  tarifaServicio: number;

  @Column({ type: 'varchar', default: 'pendiente' })
  estado: PagoEstado;

  @Column({ type: 'varchar', default: 'api_pagos_en_linea' })
  metodo: PagoMetodo;

  @Column({ type: 'varchar', nullable: true })
  boldPaymentIntentId?: string;

  @Column({ type: 'varchar', nullable: true })
  boldReferenceId?: string;

  // Solo poblada para metodo: 'boton' — identificador aleatorio que nosotros
  // fijamos al crear el Pago (no se deriva del uuid `id`, ver
  // boton-pago.adapter.ts) y que llega de vuelta en el webhook como
  // `data.metadata.reference`, ya que el `payment_id` real de Bold no se
  // conoce de antemano para este producto.
  @Column({ type: 'varchar', nullable: true })
  ordenId?: string;

  // Auditoría de resolución manual por un admin (ver PagosService.resolverManual).
  @Column({ type: 'varchar', nullable: true })
  resueltoManualmentePor?: string | null;

  @Column({ type: 'datetime', nullable: true })
  resueltoManualmenteEn?: Date | null;

  // Lo que eligió el admin; el `estado` resultante puede diferir (p. ej.
  // pendiente_reconciliacion_manual si aceptar() falló).
  @Column({ type: 'varchar', nullable: true })
  resolucionManual?: 'aprobado' | 'rechazado' | null;

  // Tipo de evento de un webhook posterior que contradijo la resolución manual.
  @Column({ type: 'varchar', nullable: true })
  conflictoWebhook?: string | null;

  // Tipo de evento (SALE_APPROVED / SALE_REJECTED) de un webhook que llegó
  // cuando la solicitud ya estaba cancelada o con soft delete. También es la
  // guarda de idempotencia: si ya está seteado, no se vuelve a avisar a admins.
  @Column({ type: 'varchar', nullable: true })
  eventoWebhookTrasCancelacion?: string | null;

  // Por qué llegó a pendiente_reconciliacion_manual (se conserva el primero) y
  // de qué estado venía (dice si Bold confirmó el cobro). Null en filas viejas.
  @Column({ type: 'varchar', nullable: true })
  origenConciliacion?: OrigenConciliacion | null;

  @Column({ type: 'varchar', nullable: true })
  estadoAntesConciliacion?: PagoEstado | null;

  // Conciliación manual registrada por un admin (ver PagosService.conciliar).
  @Column({ type: 'varchar', nullable: true })
  conciliadoPor?: string | null;

  @Column({ type: 'datetime', nullable: true })
  conciliadoEn?: Date | null;

  @Column({ type: 'varchar', nullable: true })
  resultadoConciliacion?: ResultadoConciliacion | null;

  @Column({ type: 'int', nullable: true })
  montoDevueltoCliente?: number | null;

  @Column({ type: 'int', nullable: true })
  montoPagadoTrabajador?: number | null;

  @Column({ type: 'int', nullable: true })
  montoRetenidoObraRed?: number | null;

  @Column({ type: 'varchar', nullable: true })
  referenciaConciliacion?: string | null;

  @Column({ type: 'text', nullable: true })
  notaConciliacion?: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
