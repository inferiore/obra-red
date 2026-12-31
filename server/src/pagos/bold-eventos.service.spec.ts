import { BoldEventosService } from './bold-eventos.service';

describe('BoldEventosService', () => {
  let repo: { create: jest.Mock; save: jest.Mock; update: jest.Mock; find: jest.Mock };
  let service: BoldEventosService;

  beforeEach(() => {
    repo = {
      create: jest.fn((d) => d),
      save: jest.fn((d) => Promise.resolve({ id: 'ev-1', ...d })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      find: jest.fn().mockResolvedValue([]),
    };
    service = new BoldEventosService(repo as never);
  });

  it('guarda el cuerpo crudo exacto y extrae tipo, payment_id y referencia', async () => {
    const payload = {
      type: 'SALE_APPROVED',
      data: { payment_id: 'T_1', metadata: { reference: 'orden-1' } },
    };
    const raw = Buffer.from(JSON.stringify(payload) + '  ');

    const id = await service.registrar(raw, 'firma-hmac', payload);

    expect(id).toBe('ev-1');
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        tipo: 'SALE_APPROVED',
        paymentId: 'T_1',
        referencia: 'orden-1',
        firma: 'firma-hmac',
        cuerpo: raw.toString('utf8'),
        resultado: 'recibido',
      }),
    );
  });

  it('sin rawBody guarda el JSON del payload', async () => {
    await service.registrar(undefined, undefined, { a: 1 });
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ cuerpo: '{"a":1}', firma: null, tipo: null }),
    );
  });

  it('si guardar falla devuelve null y no lanza', async () => {
    repo.save.mockRejectedValue(new Error('disk full'));
    await expect(service.registrar(Buffer.from('{}'), 'f', {})).resolves.toBeNull();
  });

  it('cerrar anota el resultado; con id null no hace nada; un fallo no lanza', async () => {
    await service.cerrar('ev-1', { resultado: 'aplicado', firmaValida: true, pagoId: 'p1' });
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'ev-1' },
      { resultado: 'aplicado', firmaValida: true, pagoId: 'p1', error: null },
    );

    repo.update.mockClear();
    await service.cerrar(null, { resultado: 'error', firmaValida: false });
    expect(repo.update).not.toHaveBeenCalled();

    repo.update.mockRejectedValue(new Error('x'));
    await expect(
      service.cerrar('ev-1', { resultado: 'error', firmaValida: false }),
    ).resolves.toBeUndefined();
  });

  it('listar acota el límite y ordena del más nuevo al más viejo', async () => {
    await service.listar(1000);
    expect(repo.find).toHaveBeenCalledWith({ order: { recibidoEn: 'DESC' }, take: 200 });
  });
});
