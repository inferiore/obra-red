import { createHmac } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { Pago } from '../src/pagos/pago.entity';

// Prueba el pipeline HTTP real de bootstrap.ts (json({ verify: ... }) +
// req.rawBody) junto con PagosController/PagosService — los tests unitarios
// de procesarWebhook mockean el Buffer directamente y nunca ejercitan el
// middleware de Express/Nest que lo produce.
describe('POST /pagos/webhook (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let trabajadorToken: string;

  // Mismo algoritmo que BoldPaymentProvider.verificarFirmaWebhook: base64 del
  // body crudo -> HMAC-SHA256 (hex) con la secret key.
  const firmarBody = (rawBody: string): string =>
    createHmac('sha256', process.env.BOLD_SECRET_KEY as string)
      .update(Buffer.from(rawBody).toString('base64'))
      .digest('hex');

  const crearPagoPendiente = async (
    solicitudId: string,
    ofertaId: string,
    boldReferenceId: string,
  ): Promise<string> => {
    const pagosRepo = dataSource.getRepository(Pago);
    const pago = pagosRepo.create({
      solicitudId,
      ofertaId,
      monto: 230000,
      estado: 'pendiente',
      boldPaymentIntentId: 'pi_test',
      boldReferenceId,
    });
    const guardado = await pagosRepo.save(pago);
    return guardado.id;
  };

  const crearSolicitudConOferta = async (
    descripcion: string,
  ): Promise<{ solicitudId: string; ofertaId: string }> => {
    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion,
        presupuesto: 230000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });

    const oferta = await request(app.getHttpServer())
      .post('/ofertas')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({
        solicitudId: solicitud.body.id,
        precio: 230000,
        mensaje: 'Puedo hacer el trabajo con garantía incluida.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });

    return { solicitudId: solicitud.body.id, ofertaId: oferta.body.id };
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);

    const suffix = Date.now();

    const cliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_pago_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Pago',
      role: 'cliente',
    });
    clienteToken = cliente.body.token;

    const trabajador = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_trabajador_pago_${suffix}`,
      password: 'password123',
      name: 'E2E Trabajador Pago',
      role: 'trabajador',
    });
    trabajadorToken = trabajador.body.token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('procesa un SALE_APPROVED válido de punta a punta: retiene el pago y acepta la oferta', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Webhook SALE_APPROVED de punta a punta.',
    );
    const pagoId = await crearPagoPendiente(solicitudId, ofertaId, 'ref-sale-approved-1');

    const payload = {
      type: 'SALE_APPROVED',
      data: { payment_id: 'ref-sale-approved-1' },
    };
    const rawBody = JSON.stringify(payload);
    const firma = firmarBody(rawBody);

    const res = await request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firma)
      .send(rawBody);

    expect(res.status).toBe(200);

    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('retenido');

    const solicitud = await request(app.getHttpServer())
      .get(`/solicitudes/${solicitudId}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(solicitud.body.estado).toBe('ejecucion');
  });

  it('rechaza con 401 un webhook con firma inválida y no toca el pago', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Webhook con firma inválida no debe procesar nada.',
    );
    const pagoId = await crearPagoPendiente(solicitudId, ofertaId, 'ref-firma-mala-1');

    const payload = {
      type: 'SALE_APPROVED',
      data: { payment_id: 'ref-firma-mala-1' },
    };
    const rawBody = JSON.stringify(payload);

    const res = await request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', 'esta-firma-no-es-valida')
      .send(rawBody);

    expect(res.status).toBe(401);

    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('pendiente');
  });

  it('rechaza con 401 si el body fue alterado después de firmarlo', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Webhook con body alterado no debe procesar nada.',
    );
    const pagoId = await crearPagoPendiente(solicitudId, ofertaId, 'ref-body-alterado-1');

    const payloadOriginal = {
      type: 'SALE_APPROVED',
      data: { payment_id: 'ref-body-alterado-1' },
    };
    // Firma calculada sobre un payload distinto al que realmente se envía.
    const firma = firmarBody(JSON.stringify(payloadOriginal));
    const rawBodyAlterado = JSON.stringify({
      type: 'SALE_APPROVED',
      data: { payment_id: 'ref-body-alterado-1', extra: 'manipulado' },
    });

    const res = await request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firma)
      .send(rawBodyAlterado);

    expect(res.status).toBe(401);

    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('pendiente');
  });
});
