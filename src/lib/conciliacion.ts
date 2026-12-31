import type {
  CobroConfirmado,
  ContextoConciliacion,
  ConciliarPagoInput,
  OrigenConciliacion,
  ResultadoConciliacion,
  PagoPorConciliar,
} from "@/store/pagosStore";

export const ORIGEN_LABELS: Record<OrigenConciliacion, string> = {
  disputa_mitad: "Disputa resuelta 50/50",
  disputa_cliente: "Disputa resuelta a favor del cliente",
  cancelacion: "Cancelación de la solicitud",
  abandono: "Abandono del trabajador",
  webhook_tras_cancelacion: "Webhook de Bold tras la cancelación",
  conflicto_webhook: "Webhook en conflicto con la resolución manual",
  fallo_aceptar: "Falló aceptar la oferta tras el cobro",
};

export const RESULTADO_CONCILIACION_LABELS: Record<ResultadoConciliacion, string> = {
  sin_cobro: "Sin cobro",
  reembolso_total: "Reembolso total al cliente",
  liberado_total: "Liberado al trabajador",
  repartido: "Repartido",
};

export const COBRO_LABELS: Record<CobroConfirmado, string> = {
  si: "Sí",
  no: "No",
  desconocido: "Desconocido",
};

export const etiquetaOrigen = (origen: OrigenConciliacion | null): string =>
  origen ? (ORIGEN_LABELS[origen] ?? origen) : "Origen desconocido";

export interface MontosSugeridos {
  huboCobro: boolean;
  montoDevueltoCliente: number;
  montoPagadoTrabajador: number;
  montoRetenidoObraRed: number;
}

// Valores iniciales de la UI según el origen; siempre editables y sin
// efecto en el backend, que solo valida la suma.
export const sugerirMontos = (
  pago: Pick<PagoPorConciliar, "origenConciliacion" | "monto" | "montoBase" | "contexto">,
): MontosSugeridos => {
  const vacio: MontosSugeridos = {
    huboCobro: true,
    montoDevueltoCliente: 0,
    montoPagadoTrabajador: 0,
    montoRetenidoObraRed: 0,
  };
  switch (pago.origenConciliacion) {
    case "disputa_mitad": {
      const mitad = Math.floor(pago.montoBase / 2);
      return {
        huboCobro: true,
        montoDevueltoCliente: mitad,
        montoPagadoTrabajador: mitad,
        // tarifa de servicio + peso residual si montoBase es impar
        montoRetenidoObraRed: pago.monto - 2 * mitad,
      };
    }
    case "disputa_cliente":
    case "cancelacion":
    case "abandono":
      return { ...vacio, montoDevueltoCliente: pago.monto };
    case "webhook_tras_cancelacion":
      if (String(pago.contexto?.eventoWebhookTrasCancelacion ?? "").includes("SALE_REJECTED")) {
        return { ...vacio, huboCobro: false };
      }
      return vacio;
    default:
      return vacio;
  }
};

export const sumaMontos = (
  m: Pick<ConciliarPagoInput, "montoDevueltoCliente" | "montoPagadoTrabajador" | "montoRetenidoObraRed">,
): number => m.montoDevueltoCliente + m.montoPagadoTrabajador + m.montoRetenidoObraRed;

export interface FormConciliacion {
  huboCobro: boolean;
  montoDevueltoCliente: number;
  montoPagadoTrabajador: number;
  montoRetenidoObraRed: number;
  referencia: string;
  nota: string;
}

// Devuelve el primer error de validación (en español) o null si el formulario es válido.
export const validarConciliacion = (f: FormConciliacion, total: number): string | null => {
  const montos = [f.montoDevueltoCliente, f.montoPagadoTrabajador, f.montoRetenidoObraRed];
  if (montos.some((n) => !Number.isInteger(n) || n < 0)) {
    return "Los montos deben ser enteros mayores o iguales a 0.";
  }
  if (f.huboCobro) {
    if (sumaMontos(f) !== total) return "Los tres montos deben sumar exactamente el total cobrado.";
  } else if (montos.some((n) => n > 0)) {
    return "Si no hubo cobro, los tres montos deben ser 0.";
  }
  const sale = f.huboCobro && (f.montoDevueltoCliente > 0 || f.montoPagadoTrabajador > 0);
  if (sale && !f.referencia.trim()) return "La referencia es obligatoria cuando sale dinero.";
  if (!f.nota.trim()) return "La nota es obligatoria.";
  return null;
};

// Líneas legibles del contexto del origen, para la fila de "Por conciliar".
export const lineasContexto = (c: ContextoConciliacion = {}): string[] => {
  const l: string[] = [];
  if (c.resolucionDisputa) l.push(`Resolución de la disputa: ${c.resolucionDisputa}`);
  if (c.canceladaPor) {
    l.push(`Cancelada por ${c.canceladaPor}${c.canceladaRol ? ` (${c.canceladaRol})` : ""}`);
  }
  if (c.motivoCancelacion) {
    l.push(
      `Motivo de cancelación: ${c.motivoCancelacion}${c.motivoCancelacionDetalle ? ` — ${c.motivoCancelacionDetalle}` : ""}`,
    );
  }
  if (c.motivoAbandono) {
    l.push(
      `Motivo de abandono: ${c.motivoAbandono}${c.motivoAbandonoDetalle ? ` — ${c.motivoAbandonoDetalle}` : ""}`,
    );
  }
  if (c.eventoWebhookTrasCancelacion) l.push(`Evento de Bold tardío: ${c.eventoWebhookTrasCancelacion}`);
  if (c.conflictoWebhook) l.push(`Conflicto de webhook: ${c.conflictoWebhook}`);
  if (c.resolucionManual) {
    l.push(
      `Resolución manual previa: ${c.resolucionManual}${c.resueltoManualmentePor ? ` por ${c.resueltoManualmentePor}` : ""}`,
    );
  }
  return l;
};
