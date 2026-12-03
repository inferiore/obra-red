import { createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { BoldPaymentProvider } from './bold-payment.provider';

describe('BoldPaymentProvider', () => {
  const secretKey = 'secreto-de-prueba';
  let configService: { get: jest.Mock };
  let provider: BoldPaymentProvider;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'BOLD_SECRET_KEY') return secretKey;
        if (key === 'BOLD_IDENTITY_KEY') return 'identity-de-prueba';
        return undefined;
      }),
    };
    provider = new BoldPaymentProvider(configService as unknown as ConfigService);
  });

  describe('verificarFirmaWebhook', () => {
    const firmaValidaPara = (rawBody: Buffer) =>
      createHmac('sha256', secretKey).update(rawBody.toString('base64')).digest('hex');

    it('acepta una firma válida calculada sobre el base64 del body crudo', () => {
      const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
      const firma = firmaValidaPara(rawBody);

      expect(provider.verificarFirmaWebhook(rawBody, firma)).toBe(true);
    });

    it('rechaza una firma inválida', () => {
      const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));

      expect(provider.verificarFirmaWebhook(rawBody, 'firma-incorrecta')).toBe(false);
    });

    it('rechaza una firma calculada sobre un body distinto (detecta manipulación)', () => {
      const rawBodyOriginal = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));
      const rawBodyManipulado = Buffer.from(JSON.stringify({ type: 'SALE_REJECTED' }));
      const firma = firmaValidaPara(rawBodyOriginal);

      expect(provider.verificarFirmaWebhook(rawBodyManipulado, firma)).toBe(false);
    });

    it('rechaza si no hay header de firma', () => {
      const rawBody = Buffer.from(JSON.stringify({ type: 'SALE_APPROVED' }));

      expect(provider.verificarFirmaWebhook(rawBody, '')).toBe(false);
    });

    it('rechaza si no hay body crudo', () => {
      expect(
        provider.verificarFirmaWebhook(undefined as unknown as Buffer, 'cualquier-firma'),
      ).toBe(false);
    });
  });

  describe('crearIntento', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('llama a POST /v1/payment-intent con el header x-api-key de la identity key', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ payment_intent_id: 'pi_123' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const resultado = await provider.crearIntento({
        ofertaId: 'oferta-1',
        monto: 100000,
        deviceFingerprint: { device_type: 'DESKTOP' },
      });

      expect(resultado).toEqual({ boldPaymentIntentId: 'pi_123' });
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.online.payments.bold.co/v1/payment-intent',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'x-api-key identity-de-prueba',
          }),
        }),
      );
    });

    it('lanza un error si Bold responde con un status no exitoso', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue({ ok: false, status: 400 }) as unknown as typeof fetch;

      await expect(
        provider.crearIntento({
          ofertaId: 'oferta-1',
          monto: 100000,
          deviceFingerprint: {},
        }),
      ).rejects.toThrow('No se pudo crear el intento de pago con Bold');
    });
  });

  describe('reembolsar', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('manda transaction_id/reason/reason_description, sin ningún campo de monto', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ refund_id: 'rf_1' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const resultado = await provider.reembolsar({
        boldReferenceId: 'ref_1',
        motivo: 'Disputa resuelta a favor del cliente',
      });

      expect(resultado).toEqual({ refundId: 'rf_1' });
      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(init.body);
      expect(body).toEqual({
        transaction_id: 'ref_1',
        reason: 'OTHER',
        reason_description: 'Disputa resuelta a favor del cliente',
      });
      expect(body.amount).toBeUndefined();
    });
  });
});
