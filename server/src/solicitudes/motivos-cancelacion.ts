import { BadRequestException } from '@nestjs/common';

// Fuente única de los motivos de cancelación/abandono, por rol. El backend
// valida con esta lista y la expone en GET /solicitudes/motivos-cancelacion
// para que el frontend muestre exactamente los mismos textos.
export type RolMotivo = 'cliente' | 'trabajador' | 'admin';

export interface MotivoCancelacion {
  codigo: string;
  texto: string;
}

export const MOTIVOS_CANCELACION: Record<RolMotivo, MotivoCancelacion[]> = {
  cliente: [
    { codigo: 'ya_no_necesito', texto: 'Ya no necesito el servicio' },
    { codigo: 'resolvi_por_otro_medio', texto: 'Lo resolví por otro medio' },
    {
      codigo: 'ofertas_no_convencen',
      texto: 'Las ofertas no me convencen (precio/plazo)',
    },
    {
      codigo: 'trabajador_no_se_presento',
      texto: 'El trabajador no se presentó o no responde',
    },
    {
      codigo: 'problema_con_trabajador',
      texto: 'Tuve un problema con el trabajador',
    },
    { codigo: 'otro', texto: 'Otro (texto libre)' },
  ],
  trabajador: [
    { codigo: 'sin_disponibilidad', texto: 'No tengo disponibilidad para hacerlo' },
    { codigo: 'trabajo_distinto', texto: 'El trabajo es distinto a lo descrito' },
    {
      codigo: 'cliente_no_responde',
      texto: 'El cliente no responde o no da acceso al lugar',
    },
    { codigo: 'motivo_personal', texto: 'Motivo personal o de salud' },
    { codigo: 'otro', texto: 'Otro (texto libre)' },
  ],
  admin: [
    { codigo: 'duplicada_o_prueba', texto: 'Solicitud duplicada o de prueba' },
    { codigo: 'incumple_terminos', texto: 'Fraude o incumplimiento de términos' },
    {
      codigo: 'pedido_por_soporte',
      texto: 'A pedido del cliente o del trabajador vía soporte',
    },
    { codigo: 'problema_de_pago', texto: 'Problema con el pago' },
    { codigo: 'otro', texto: 'Otro (texto libre)' },
  ],
};

export interface MotivoValidado {
  codigo: string;
  detalle: string | null;
  // Texto para mostrar en notificaciones: texto del motivo + detalle si lo hay.
  descripcion: string;
}

// Valida que el motivo pertenezca al rol y que `otro` traiga detalle (400).
export function validarMotivo(
  rol: RolMotivo,
  codigo: string,
  detalle?: string,
): MotivoValidado {
  const motivo = MOTIVOS_CANCELACION[rol].find((m) => m.codigo === codigo);
  if (!motivo) {
    throw new BadRequestException('El motivo no es válido para tu rol');
  }
  const detalleLimpio = detalle?.trim() ? detalle.trim() : null;
  if (codigo === 'otro' && !detalleLimpio) {
    throw new BadRequestException('Debes describir el motivo cuando eliges "Otro"');
  }
  const descripcion =
    codigo === 'otro'
      ? `Otro: ${detalleLimpio}`
      : detalleLimpio
        ? `${motivo.texto}. ${detalleLimpio}`
        : motivo.texto;
  return { codigo, detalle: detalleLimpio, descripcion };
}
