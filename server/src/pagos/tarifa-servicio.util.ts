import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

export const TARIFA_SERVICIO_PORCENTAJE_DEFAULT = 1;

export interface DesgloseTarifa {
  montoBase: number;
  tarifaServicio: number;
  total: number;
}

// tarifa = ceil(precio * porcentaje / 100) en aritmética entera: el porcentaje
// se pasa a puntos básicos enteros (1.5% -> 150) para evitar errores de punto
// flotante (p. ej. 1000.0000001 que subiría un peso de más con Math.ceil).
export function calcularTarifaServicio(
  precio: number,
  porcentaje: number,
): DesgloseTarifa {
  const bp = Math.round(porcentaje * 100);
  const tarifaServicio = Math.floor((precio * bp + 9999) / 10000);
  return { montoBase: precio, tarifaServicio, total: precio + tarifaServicio };
}

// Se lee en cada llamada (nunca a nivel de módulo) para respetar el env actual.
// Ausente, no numérico o negativo -> 1 con warning; 0 y decimales son válidos.
export function leerPorcentajeTarifa(
  configService: ConfigService,
  logger: Logger,
): number {
  const raw = configService.get<string | number>('TARIFA_SERVICIO_PORCENTAJE');
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    logger.warn(
      `TARIFA_SERVICIO_PORCENTAJE no está definida; se usa ${TARIFA_SERVICIO_PORCENTAJE_DEFAULT}`,
    );
    return TARIFA_SERVICIO_PORCENTAJE_DEFAULT;
  }
  const valor = Number(String(raw).trim());
  if (!Number.isFinite(valor) || valor < 0) {
    logger.warn(
      `TARIFA_SERVICIO_PORCENTAJE inválida ("${raw}"); se usa ${TARIFA_SERVICIO_PORCENTAJE_DEFAULT}`,
    );
    return TARIFA_SERVICIO_PORCENTAJE_DEFAULT;
  }
  return valor;
}
