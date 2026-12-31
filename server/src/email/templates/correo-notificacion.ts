import { CorreoRenderizado, layoutBase } from './layout-base';

// Lista blanca: solo estos tipos de notificación generan correo. Cualquier tipo
// nuevo es solo in-app hasta agregarlo aquí explícitamente.
export const ASUNTOS_CORREO: Readonly<Record<string, string>> = {
  nueva_oferta: 'Recibiste una nueva oferta en tu solicitud',
  pago_aprobado: 'Tu pago fue aprobado',
  solicitud_abandonada: 'El trabajador abandonó tu solicitud',
  solicitud_cancelada: 'Una solicitud fue cancelada',
  solicitud_en_disputa: 'Una solicitud pasó a disputa',
  disputa_resuelta: 'Se resolvió la disputa de una solicitud',
  oferta_aceptada: 'Tu oferta fue aceptada',
  solicitud_finalizada: 'Tu trabajo fue aprobado',
  pago_sin_confirmar_admin: 'Acción requerida: pago sin confirmar',
  pago_conflicto_webhook_admin: 'Acción requerida: conflicto en un pago',
  pago_solicitud_cancelada_admin: 'Acción requerida: pago sobre solicitud cancelada',
};

export function tipoTieneCorreo(tipo: string): boolean {
  return Object.prototype.hasOwnProperty.call(ASUNTOS_CORREO, tipo);
}

export interface RenderCorreoParams {
  tipo: string;
  mensaje: string;
  appUrl: string;
  // Modo prueba (EMAIL_REDIRIGIR_A): destinatario real al que iba dirigido.
  destinatarioOriginal?: string;
}

export function renderCorreoNotificacion({
  tipo,
  mensaje,
  appUrl,
  destinatarioOriginal,
}: RenderCorreoParams): CorreoRenderizado & { asunto: string } {
  const asuntoBase = ASUNTOS_CORREO[tipo];
  if (!asuntoBase) {
    throw new Error(`El tipo '${tipo}' no tiene correo`);
  }
  const base = appUrl.replace(/\/+$/, '');
  const asunto = destinatarioOriginal
    ? `[Para: ${destinatarioOriginal}] ${asuntoBase}`
    : asuntoBase;
  const { html, texto } = layoutBase({
    titulo: asuntoBase,
    cuerpo: mensaje,
    ctaTexto: 'Ver en ObraRed',
    ctaUrl: `${base}/dashboard`,
    nota: destinatarioOriginal
      ? `Modo prueba: este correo iba dirigido a ${destinatarioOriginal}.`
      : undefined,
  });
  return { asunto, html, texto };
}
