import type { Solicitud } from "@/types/solicitud";

export type OfertaEstado = "pendiente" | "aceptada" | "rechazada" | "abandonada";

export interface Oferta {
  id: string;
  solicitudId: string;
  trabajadorUsername: string;
  nombre: string;
  fotoUrl: string;
  calificacion: number; // 0-5
  trabajosCompletados: number;
  verificado: boolean;
  precio: number;
  // Solo lectura, calculados por el backend (nunca recalcular en el frontend).
  tarifaServicioPorcentaje: number;
  tarifaServicio: number;
  totalCliente: number;
  tiempoEstimadoDias: number | null;
  fechaInicio: string | null;
  mensaje: string;
  estado: OfertaEstado;
  createdAt: string;
  // El mismo trabajador ya abandonó esta solicitud antes (la marca la calcula el backend).
  abandonoPrevio?: boolean;
  // Solo en ofertas `abandonada` (las ven únicamente admin y cliente dueño).
  motivoAbandono?: string;
  motivoAbandonoDetalle?: string;
  abandonadaAt?: string;
  evidenciaNota?: string;
}

// Score: combina calificación, precio (menor es mejor vs presupuesto) y tiempo (menor es mejor)
export const calcularScore = (o: Oferta, presupuesto: number) => {
  const ratingScore = (o.calificacion / 5) * 50; // 0-50
  const priceRatio = Math.min(o.precio / presupuesto, 1.5);
  const priceScore = (1 - Math.min(priceRatio, 1)) * 30 + 5; // mejor si <= presupuesto
  const tiempoScore = o.tiempoEstimadoDias == null ? 10 : Math.max(0, 20 - o.tiempoEstimadoDias * 1.5);
  const verifBonus = o.verificado ? 5 : 0;
  return ratingScore + priceScore + tiempoScore + verifBonus;
};

export const ordenarPorMejor = (ofertas: Oferta[], presupuesto: number) => {
  return [...ofertas].sort((a, b) => calcularScore(b, presupuesto) - calcularScore(a, presupuesto));
};

export const razonMejorOferta = (o: Oferta, presupuesto: number): string => {
  const partes: string[] = [];
  if (o.calificacion >= 4.7) partes.push("alta calificación");
  if (o.precio <= presupuesto) partes.push("precio dentro del presupuesto");
  else if (o.precio <= presupuesto * 1.05) partes.push("precio competitivo");
  if (o.tiempoEstimadoDias != null && o.tiempoEstimadoDias <= 5) partes.push("entrega rápida");
  if (o.verificado) partes.push("trabajador verificado");
  if (partes.length === 0) return "Mejor balance entre precio, calidad y tiempo";
  return partes.join(", ").replace(/^./, (c) => c.toUpperCase());
};

// Un trabajador solo puede tener una oferta pendiente a la vez sobre la misma
// solicitud; una oferta rechazada no bloquea reofertar (ver
// specs/2026-09-10-limite-oferta-por-trabajador.md).
export const tieneOfertaPendiente = (solicitud: Solicitud, username?: string): boolean =>
  !!solicitud.ofertas?.some(
    (o) => o.trabajadorUsername === username && o.estado === "pendiente",
  );
