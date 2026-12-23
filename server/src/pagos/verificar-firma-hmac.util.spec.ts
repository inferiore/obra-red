import { createHmac } from 'crypto';
import { verificarFirmaHmac } from './verificar-firma-hmac.util';

describe('verificarFirmaHmac', () => {
  const secretKey = 'secreto-de-prueba';
  const firmarCon = (key: string, rawBody: Buffer) =>
    createHmac('sha256', key).update(rawBody.toString('base64')).digest('hex');

  it('acepta una firma válida calculada sobre el base64 del body crudo con la misma llave', () => {
    const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
    const firma = firmarCon(secretKey, rawBody);

    expect(verificarFirmaHmac(rawBody, firma, secretKey)).toBe(true);
  });

  it('rechaza una firma calculada con una llave distinta', () => {
    const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
    const firma = firmarCon('otra-llave', rawBody);

    expect(verificarFirmaHmac(rawBody, firma, secretKey)).toBe(false);
  });

  it('rechaza una firma calculada sobre un body distinto (detecta manipulación)', () => {
    const rawBodyOriginal = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
    const rawBodyManipulado = Buffer.from(JSON.stringify({ type: 'SALE_REJECTED' }));
    const firma = firmarCon(secretKey, rawBodyOriginal);

    expect(verificarFirmaHmac(rawBodyManipulado, firma, secretKey)).toBe(false);
  });

  it('rechaza si no hay header de firma', () => {
    const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));

    expect(verificarFirmaHmac(rawBody, '', secretKey)).toBe(false);
  });

  it('rechaza si no hay body crudo', () => {
    expect(
      verificarFirmaHmac(undefined as unknown as Buffer, 'cualquier-firma', secretKey),
    ).toBe(false);
  });
});
