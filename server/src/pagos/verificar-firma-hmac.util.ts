import { createHmac, timingSafeEqual } from 'crypto';

// Firma del webhook de Bold (compartida entre "API Pagos en Línea" y "Botón
// de pagos" — misma mecánica, cada producto firma con su propia llave
// secreta): Base64 del buffer crudo del body -> HMAC-SHA256 (hex) con la
// llave secreta -> comparación en tiempo constante contra el header
// recibido. Una sola implementación de algo security-sensitive, no una
// copia por adaptador que pueda divergir.
export function verificarFirmaHmac(
  rawBody: Buffer,
  signatureHeader: string,
  secretKey: string,
): boolean {
  if (!rawBody || !signatureHeader) return false;

  const base64Body = rawBody.toString('base64');
  const firmaEsperada = createHmac('sha256', secretKey)
    .update(base64Body)
    .digest('hex');

  const esperadoBuf = Buffer.from(firmaEsperada, 'utf8');
  const recibidoBuf = Buffer.from(signatureHeader, 'utf8');
  if (esperadoBuf.length !== recibidoBuf.length) return false;
  return timingSafeEqual(esperadoBuf, recibidoBuf);
}
