// Contrato de proveedor de pagos: el resto del código de negocio (aceptar
// oferta, resolver disputa) depende solo de esta interfaz, nunca de Bold
// directamente, para poder cambiar de proveedor más adelante sin tocar esa
// lógica — solo escribiendo un nuevo adaptador.

// Objeto armado por el frontend con señales del navegador (ver DeviceFingerprint
// en el esquema de Bold) — el backend solo le añade/sobreescribe `ip` antes de
// reenviarlo, nunca lo inspecciona campo por campo.
export type DeviceFingerprint = Record<string, unknown>;

export interface TarjetaInput {
  numero: string;
  vencimiento: string;
  cvv: string;
  titular: string;
}

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface PaymentProvider {
  crearIntento(params: {
    ofertaId: string;
    monto: number;
    deviceFingerprint: DeviceFingerprint;
  }): Promise<{ boldPaymentIntentId: string }>;

  ejecutarPago(params: {
    boldPaymentIntentId: string;
    tarjeta: TarjetaInput;
    deviceFingerprint: DeviceFingerprint;
    ip: string;
  }): Promise<{ boldReferenceId: string }>;

  consultarEstado(boldReferenceId: string): Promise<string>;

  reembolsar(params: {
    boldReferenceId: string;
    motivo: string;
  }): Promise<{ refundId: string }>;

  verificarFirmaWebhook(rawBody: Buffer, signatureHeader: string): boolean;
}
