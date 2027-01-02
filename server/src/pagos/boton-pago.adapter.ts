import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { verificarFirmaHmac } from './verificar-firma-hmac.util';

// "Botón de pagos" (producto autoservicio de Bold, distinto de "API Pagos en
// Línea"): Bold cobra en su propia UI embebida, no hay payment-intent del
// lado del servidor ni reembolso documentado — por eso este adaptador NO
// implementa PaymentProvider (payment-provider.interface.ts), esa interfaz
// asume crearIntento/ejecutarPago/consultarEstado/reembolsar, ninguno de los
// cuales aplica aquí.
export const BOTON_PAGO_ADAPTER = Symbol('BOTON_PAGO_ADAPTER');

export interface BotonPagoDatos {
  apiKey: string;
  integritySignature: string;
}

// Transacción tal como la reporta Bold al consultar por referencia (order-id).
// payment_status: PROCESSING | PENDING | APPROVED | REJECTED | FAILED |
// VOIDED | NO_TRANSACTION_FOUND.
export interface TransaccionBotonBold {
  estado: string;
  monto: number | null;
  metodoPago: string | null;
  // OJO: transaction_date de payment-voucher resultó ser la hora de la
  // consulta, no la del pago (verificado en producción el 2026-12-31). No
  // mostrarla como fecha de la transacción.
  fecha: string | null;
  transaccionId: string | null;
  referencia: string;
}

export interface BotonPagoAdapterInterface {
  prepararDatosBoton(params: { ordenId: string; monto: number }): BotonPagoDatos;
  verificarFirmaWebhook(rawBody: Buffer, signatureHeader: string): boolean;
  // null si Bold no conoce la referencia (aún no hubo intento de pago).
  consultarTransaccion(ordenId: string): Promise<TransaccionBotonBold | null>;
}

const BOLD_PAYMENT_VOUCHER_URL = 'https://payments.api.bold.co/v2/payment-voucher';

const textoONull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

@Injectable()
export class BotonPagoAdapter implements BotonPagoAdapterInterface {
  constructor(private readonly configService: ConfigService) {}

  // Las llaves se leen vía ConfigService en cada llamada (nunca a nivel de
  // módulo/campo estático) — mismo gotcha de orden de carga de variables de
  // entorno documentado en CLAUDE.md para JWT_SECRET.
  private identityKey(): string {
    const key = this.configService.get<string>('BOLD_BOTON_IDENTITY_KEY');
    if (!key) {
      throw new Error('BOLD_BOTON_IDENTITY_KEY no está configurada');
    }
    return key;
  }

  private secretKey(): string {
    const key = this.configService.get<string>('BOLD_BOTON_SECRET_KEY');
    if (!key) {
      throw new Error('BOLD_BOTON_SECRET_KEY no está configurada');
    }
    return key;
  }

  // `apiKey` es la llave pública (Identity Key) de Botón de pagos, segura de
  // enviar al frontend. `integritySignature` ata el monto al pedido para que
  // el frontend no pueda alterarlo: SHA256(ordenId + monto + 'COP' +
  // secretKey), hex — un hash simple de integridad, no HMAC, distinto del
  // que firma el webhook.
  prepararDatosBoton(params: { ordenId: string; monto: number }): BotonPagoDatos {
    const integritySignature = createHash('sha256')
      .update(`${params.ordenId}${params.monto}COP${this.secretKey()}`)
      .digest('hex');

    return {
      apiKey: this.identityKey(),
      integritySignature,
    };
  }

  verificarFirmaWebhook(rawBody: Buffer, signatureHeader: string): boolean {
    return verificarFirmaHmac(rawBody, signatureHeader, this.secretKey());
  }

  // Consulta activa documentada para Botón de pagos (developers.bold.co →
  // consulta-de-transacciones): GET /v2/payment-voucher/<order-id> con la
  // llave de identidad. Bold responde 404 si la referencia no existe.
  async consultarTransaccion(ordenId: string): Promise<TransaccionBotonBold | null> {
    const url = `${BOLD_PAYMENT_VOUCHER_URL}/${encodeURIComponent(ordenId)}`;
    const res = await fetch(url, {
      headers: { Authorization: `x-api-key ${this.identityKey()}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Bold respondió ${res.status} al consultar la transacción`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const estado = textoONull(data.payment_status) ?? '';
    if (estado === 'NO_TRANSACTION_FOUND') return null;
    return {
      estado,
      monto: typeof data.total === 'number' ? data.total : null,
      metodoPago: textoONull(data.payment_method),
      fecha: textoONull(data.transaction_date),
      transaccionId: textoONull(data.transaction_id),
      referencia: textoONull(data.reference_id) ?? ordenId,
    };
  }
}
