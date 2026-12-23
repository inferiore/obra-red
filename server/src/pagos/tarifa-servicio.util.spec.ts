import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { calcularTarifaServicio, leerPorcentajeTarifa } from './tarifa-servicio.util';

describe('calcularTarifaServicio', () => {
  it.each([
    [150000, 1, 1500, 151500],
    [150050, 1, 1501, 151551],
    [100, 1.5, 2, 102],
    [150000, 1.5, 2250, 152250],
    [150000, 0, 0, 150000],
    [1, 1, 1, 2],
    [0, 1, 0, 0],
  ])('precio %d al %d%% -> tarifa %d, total %d', (precio, pct, tarifa, total) => {
    expect(calcularTarifaServicio(precio, pct)).toEqual({
      montoBase: precio,
      tarifaServicio: tarifa,
      total,
    });
  });

  it('no sube un peso de más por error de punto flotante (0.07% de 100000 = 70 exactos)', () => {
    // 100000 * 0.07 / 100 en flotante da 70.00000000000001 y Math.ceil daría 71
    expect(100000 * 0.07 / 100).toBeGreaterThan(70);
    expect(calcularTarifaServicio(100000, 0.07).tarifaServicio).toBe(70);
  });

  it('1.1% de 1000 es exactamente 11', () => {
    expect(calcularTarifaServicio(1000, 1.1).tarifaServicio).toBe(11);
  });
});

describe('leerPorcentajeTarifa', () => {
  const logger = { warn: jest.fn() } as unknown as Logger;
  const cfg = (v: unknown) => ({ get: jest.fn().mockReturnValue(v) }) as unknown as ConfigService;

  beforeEach(() => (logger.warn as jest.Mock).mockClear());

  it('ausente -> 1 con warning', () => {
    expect(leerPorcentajeTarifa(cfg(undefined), logger)).toBe(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it.each(['abc', '-2', 'NaN', 'Infinity', ''])('inválido %p -> 1 con warning', (v) => {
    expect(leerPorcentajeTarifa(cfg(v), logger)).toBe(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('0 es válido y no avisa', () => {
    expect(leerPorcentajeTarifa(cfg('0'), logger)).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('acepta decimales', () => {
    expect(leerPorcentajeTarifa(cfg('1.5'), logger)).toBe(1.5);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
