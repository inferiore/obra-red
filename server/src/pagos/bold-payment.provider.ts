import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  DeviceFingerprint,
  PaymentProvider,
  TarjetaInput,
} from './payment-provider.interface';

const BOLD_API_BASE = 'https://api.online.payments.bold.co';

// NOTA de implementación: los nombres de método/URL/header de cada endpoint
// (incluido el body exacto de /v1/payment/refund/v2) están confirmados contra
// la documentación de Bold. Los nombres de campo del body/response de
// payment-intent y payment (más allá de lo explícitamente confirmado) son la
// mejor interpretación disponible de ese esquema y deben verificarse contra
// el sandbox de Bold antes de certificar producción — ver sección de riesgos
// del plan de implementación.
@Injectable()
export class BoldPaymentProvider implements PaymentProvider {
  private readonly logger = new Logger(BoldPaymentProvider.name);

  constructor(private readonly configService: ConfigService) {}

  // Las llaves se leen vía ConfigService en cada llamada (nunca a nivel de
  // módulo/campo estático) para evitar el mismo bug de orden de carga de
  // variables de entorno documentado en CLAUDE.md para JWT_SECRET.
  private identityKey(): string {
    const key = this.configService.get<string>('BOLD_IDENTITY_KEY');
    if (!key) {
      throw new Error('BOLD_IDENTITY_KEY no está configurada');
    }
    return key;
  }

  private secretKey(): string {
    const key = this.configService.get<string>('BOLD_SECRET_KEY');
    if (!key) {
      throw new Error('BOLD_SECRET_KEY no está configurada');
    }
    return key;
  }

  private authHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `x-api-key ${this.identityKey()}`,
    };
  }

  async crearIntento(params: {
    ofertaId: string;
    monto: number;
    deviceFingerprint: DeviceFingerprint;
  }): Promise<{ boldPaymentIntentId: string }> {
    const res = await fetch(`${BOLD_API_BASE}/v1/payment-intent`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({
        amount: { currency: 'COP', total_amount: params.monto },
        description: `Oferta ${params.ofertaId}`,
        device_fingerprint: params.deviceFingerprint,
      }),
    });
    if (!res.ok) {
      this.logger.error(`Bold crearIntento falló con status ${res.status}`);
      throw new Error('No se pudo crear el intento de pago con Bold');
    }
    const data: any = await res.json();
    const boldPaymentIntentId = data.payment_intent_id ?? data.id;
    if (!boldPaymentIntentId) {
      throw new Error('Bold no devolvió un payment_intent_id');
    }
    return { boldPaymentIntentId };
  }

  async ejecutarPago(params: {
    boldPaymentIntentId: string;
    tarjeta: TarjetaInput;
    deviceFingerprint: DeviceFingerprint;
    ip: string;
  }): Promise<{ boldReferenceId: string }> {
    const [expirationMonth, expirationYear] = params.tarjeta.vencimiento
      .split('/')
      .map((part) => part.trim());

    const res = await fetch(`${BOLD_API_BASE}/v1/payment`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({
        payment_intent_id: params.boldPaymentIntentId,
        payment_method: {
          type: 'CARD',
          card: {
            card_number: params.tarjeta.numero,
            card_holder_name: params.tarjeta.titular,
            expiration_month: expirationMonth,
            expiration_year: expirationYear,
            cvc: params.tarjeta.cvv,
          },
        },
        device_fingerprint: { ...params.deviceFingerprint, ip: params.ip },
      }),
    });
    // Nunca loggear `params.tarjeta` ni el body de este request — solo se
    // reenvía a Bold y se descarta inmediatamente después de este fetch.
    if (!res.ok) {
      this.logger.error(`Bold ejecutarPago falló con status ${res.status}`);
      throw new Error('No se pudo ejecutar el pago con Bold');
    }
    const data: any = await res.json();
    const boldReferenceId = data.payment_id ?? data.reference_id ?? data.id;
    if (!boldReferenceId) {
      throw new Error('Bold no devolvió una referencia de pago');
    }
    return { boldReferenceId };
  }

  async consultarEstado(boldReferenceId: string): Promise<string> {
    const res = await fetch(`${BOLD_API_BASE}/v1/payment/${boldReferenceId}`, {
      method: 'GET',
      headers: this.authHeaders(),
    });
    if (!res.ok) {
      this.logger.error(`Bold consultarEstado falló con status ${res.status}`);
      throw new Error('No se pudo consultar el estado del pago en Bold');
    }
    const data: any = await res.json();
    return data.status ?? data.payment_status;
  }

  async reembolsar(params: {
    boldReferenceId: string;
    motivo: string;
  }): Promise<{ refundId: string }> {
    const res = await fetch(`${BOLD_API_BASE}/v1/payment/refund/v2`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({
        transaction_id: params.boldReferenceId,
        reason: 'OTHER',
        reason_description: params.motivo,
      }),
    });
    if (!res.ok) {
      this.logger.error(`Bold reembolsar falló con status ${res.status}`);
      throw new Error('No se pudo reembolsar el pago en Bold');
    }
    const data: any = await res.json();
    const refundId = data.refund_id ?? data.id;
    if (!refundId) {
      throw new Error('Bold no devolvió un refund_id');
    }
    return { refundId };
  }

  // Firma: Base64 del buffer crudo del body -> HMAC-SHA256 (hex) con la llave
  // secreta -> comparación en tiempo constante contra el header recibido.
  verificarFirmaWebhook(rawBody: Buffer, signatureHeader: string): boolean {
    if (!rawBody || !signatureHeader) return false;

    const base64Body = rawBody.toString('base64');
    const firmaEsperada = createHmac('sha256', this.secretKey())
      .update(base64Body)
      .digest('hex');

    const esperadoBuf = Buffer.from(firmaEsperada, 'utf8');
    const recibidoBuf = Buffer.from(signatureHeader, 'utf8');
    if (esperadoBuf.length !== recibidoBuf.length) return false;
    return timingSafeEqual(esperadoBuf, recibidoBuf);
  }
}
