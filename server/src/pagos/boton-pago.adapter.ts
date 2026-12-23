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

export interface BotonPagoAdapterInterface {
  prepararDatosBoton(params: { ordenId: string; monto: number }): BotonPagoDatos;
  verificarFirmaWebhook(rawBody: Buffer, signatureHeader: string): boolean;
}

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
}
