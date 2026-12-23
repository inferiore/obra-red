import { Pago } from './pago.entity';

// Umbral (ms) a partir del cual un pago `pendiente` empieza a ser sospechoso.
export const UMBRAL_SIN_CONFIRMAR_MS = 10 * 60 * 1000;

// Única definición de "candidato a sin_confirmar" — la usan el detector, el
// listado admin y la validación de resolver-manual para que no puedan divergir.
// `pagosDeLaOferta` son TODOS los pagos de la misma oferta (incluido `pago`).
export function esCandidatoSinConfirmar(
  pago: Pago,
  pagosDeLaOferta: Pago[],
  ahora: Date,
): boolean {
  if (pago.estado !== 'pendiente') return false;
  if (ahora.getTime() - new Date(pago.createdAt).getTime() <= UMBRAL_SIN_CONFIRMAR_MS) {
    return false;
  }

  // API Pagos en Línea: sin boldReferenceId es un intento abandonado.
  if (pago.metodo !== 'boton' && !pago.boldReferenceId) return false;

  // Botón: solo el pendiente más reciente de la oferta.
  if (pago.metodo === 'boton') {
    const hayMasReciente = pagosDeLaOferta.some(
      (otro) =>
        otro.id !== pago.id &&
        otro.estado === 'pendiente' &&
        new Date(otro.createdAt).getTime() > new Date(pago.createdAt).getTime(),
    );
    if (hayMasReciente) return false;
  }

  // Si otro pago de la oferta ya quedó retenido, los pendientes anteriores se
  // ignoran, salvo los que tienen boldReferenceId (riesgo de doble cobro).
  const hayRetenidoPosterior = pagosDeLaOferta.some(
    (otro) => otro.id !== pago.id && otro.estado === 'retenido',
  );
  if (hayRetenidoPosterior && !pago.boldReferenceId) return false;

  return true;
}
