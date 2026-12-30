import {
  filtrarOfertasPara,
  primerNombre,
  puedeVerSolicitud,
  recortarDatosCliente,
  recortarUbicacion,
  UBICACION_FALLBACK,
} from './visibilidad-solicitudes';

const u = (role: string, username: string) => ({ role, username });

describe('puedeVerSolicitud', () => {
  const s = (estado: any, trabajadorAsignado: string | null = null) => ({
    estado,
    clienteUsername: 'cliente1',
    trabajadorAsignado,
  });

  it('admin ve todo, incluido borrador', () => {
    expect(puedeVerSolicitud(u('admin', 'a'), s('borrador'), false)).toBe(true);
  });

  it('cliente solo ve las suyas', () => {
    expect(puedeVerSolicitud(u('cliente', 'cliente1'), s('borrador'), false)).toBe(true);
    expect(puedeVerSolicitud(u('cliente', 'cliente2'), s('publicado'), false)).toBe(false);
  });

  it.each([
    ['publicado sin relación', 'publicado', null, false, true],
    ['borrador sin relación', 'borrador', null, false, false],
    ['ejecucion de otro', 'ejecucion', 'otro', false, false],
    ['ejecucion asignado', 'ejecucion', 't1', false, true],
    ['cancelado asignado', 'cancelado', 't1', false, true],
    ['cancelado con oferta', 'cancelado', null, true, true],
    ['finalizado con oferta', 'finalizado', 'otro', true, true],
    ['cancelado sin oferta', 'cancelado', null, false, false],
  ])('trabajador: %s', (_n, estado, asignado, tieneOferta, esperado) => {
    expect(puedeVerSolicitud(u('trabajador', 't1'), s(estado) && { ...s(estado), trabajadorAsignado: asignado }, tieneOferta)).toBe(esperado);
  });

  it('rol desconocido no ve nada', () => {
    expect(puedeVerSolicitud(u('x', 'x'), s('publicado'), true)).toBe(false);
  });
});

describe('filtrarOfertasPara', () => {
  const ofertas = [{ trabajadorUsername: 't1' }, { trabajadorUsername: 't2' }];
  const sol = { clienteUsername: 'cliente1' };

  it('admin y cliente dueño ven todas', () => {
    expect(filtrarOfertasPara(u('admin', 'a'), sol, ofertas)).toHaveLength(2);
    expect(filtrarOfertasPara(u('cliente', 'cliente1'), sol, ofertas)).toHaveLength(2);
  });
  it('cliente ajeno no ve ninguna', () => {
    expect(filtrarOfertasPara(u('cliente', 'cliente2'), sol, ofertas)).toEqual([]);
  });
  it('trabajador solo las suyas', () => {
    expect(filtrarOfertasPara(u('trabajador', 't1'), sol, ofertas)).toEqual([{ trabajadorUsername: 't1' }]);
    expect(filtrarOfertasPara(u('trabajador', 't9'), sol, ofertas)).toEqual([]);
  });
});

describe('recortarUbicacion', () => {
  it.each([
    ['Calle 45 #12-34, Chapinero, Bogotá', 'Bogotá'],
    ['Calle 45 #12-34,   Bogotá  ', 'Bogotá'],
    ['Manga, Cartagena', 'Cartagena'],
    ['Calle 45 #12-34 Chapinero Bogotá', UBICACION_FALLBACK],
    ['Calle 1, Apto 502', UBICACION_FALLBACK],
    ['Calle 1 #2-3,', UBICACION_FALLBACK],
    ['Calle 1 #2-3,   ', UBICACION_FALLBACK],
    ['', UBICACION_FALLBACK],
  ])('%j -> %j', (entrada, esperado) => {
    expect(recortarUbicacion(entrada)).toBe(esperado);
  });
});

describe('primerNombre', () => {
  it.each([
    ['Ana', 'Ana'],
    ['Ana María Pérez', 'Ana'],
    ['  Luis   Gómez ', 'Luis'],
    ['', 'Cliente'],
    ['   ', 'Cliente'],
  ])('%j -> %j', (entrada, esperado) => {
    expect(primerNombre(entrada)).toBe(esperado);
  });
});

describe('recortarDatosCliente', () => {
  const sol = { ubicacion: 'Calle 1 #2, Bogotá', clienteNombre: 'Ana Perez', trabajadorAsignado: 't1' };

  it('recorta para un trabajador no asignado sin mutar la entrada', () => {
    const r = recortarDatosCliente(u('trabajador', 't2'), sol);
    expect(r).toMatchObject({ ubicacion: 'Bogotá', clienteNombre: 'Ana' });
    expect(sol.ubicacion).toBe('Calle 1 #2, Bogotá');
  });
  it('no recorta para el trabajador asignado, cliente ni admin', () => {
    for (const lector of [u('trabajador', 't1'), u('cliente', 'c'), u('admin', 'a')]) {
      expect(recortarDatosCliente(lector, sol)).toEqual(sol);
    }
  });
});
