import { createHash, createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { BotonPagoAdapter } from './boton-pago.adapter';

describe('BotonPagoAdapter', () => {
  const identityKey = 'identity-boton-de-prueba';
  const secretKey = 'secreto-boton-de-prueba';
  let configService: { get: jest.Mock };
  let adapter: BotonPagoAdapter;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'BOLD_BOTON_IDENTITY_KEY') return identityKey;
        if (key === 'BOLD_BOTON_SECRET_KEY') return secretKey;
        return undefined;
      }),
    };
    adapter = new BotonPagoAdapter(configService as unknown as ConfigService);
  });

  describe('prepararDatosBoton', () => {
    it('devuelve la identity key pública y una firma de integridad SHA256(ordenId+monto+COP+secretKey)', () => {
      const resultado = adapter.prepararDatosBoton({ ordenId: 'orden-1', monto: 230000 });

      const firmaEsperada = createHash('sha256')
        .update(`orden-1230000COP${secretKey}`)
        .digest('hex');

      expect(resultado).toEqual({
        apiKey: identityKey,
        integritySignature: firmaEsperada,
      });
    });

    it('nunca expone la secret key en el resultado', () => {
      const resultado = adapter.prepararDatosBoton({ ordenId: 'orden-1', monto: 230000 });

      expect(JSON.stringify(resultado)).not.toContain(secretKey);
    });

    it('lanza si BOLD_BOTON_IDENTITY_KEY no está configurada', () => {
      configService.get.mockImplementation((key: string) =>
        key === 'BOLD_BOTON_SECRET_KEY' ? secretKey : undefined,
      );

      expect(() =>
        adapter.prepararDatosBoton({ ordenId: 'orden-1', monto: 230000 }),
      ).toThrow('BOLD_BOTON_IDENTITY_KEY no está configurada');
    });

    it('lanza si BOLD_BOTON_SECRET_KEY no está configurada', () => {
      configService.get.mockImplementation((key: string) =>
        key === 'BOLD_BOTON_IDENTITY_KEY' ? identityKey : undefined,
      );

      expect(() =>
        adapter.prepararDatosBoton({ ordenId: 'orden-1', monto: 230000 }),
      ).toThrow('BOLD_BOTON_SECRET_KEY no está configurada');
    });
  });

  describe('verificarFirmaWebhook', () => {
    const firmaValidaPara = (rawBody: Buffer) =>
      createHmac('sha256', secretKey).update(rawBody.toString('base64')).digest('hex');

    it('acepta una firma válida calculada con la secret key de Botón de pagos', () => {
      const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
      const firma = firmaValidaPara(rawBody);

      expect(adapter.verificarFirmaWebhook(rawBody, firma)).toBe(true);
    });

    it('rechaza una firma calculada con la llave de API Pagos en Línea', () => {
      const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
      const firmaConOtraLlave = createHmac('sha256', 'otra-llave-cualquiera')
        .update(rawBody.toString('base64'))
        .digest('hex');

      expect(adapter.verificarFirmaWebhook(rawBody, firmaConOtraLlave)).toBe(false);
    });
  });
});
