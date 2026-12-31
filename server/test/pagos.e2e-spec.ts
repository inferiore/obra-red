import { createHmac } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { Pago } from '../src/pagos/pago.entity';
import { BoldEvento } from '../src/pagos/bold-evento.entity';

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

  // Misma mecánica, pero firmada con la llave secreta de Botón de pagos
  // (BotonPagoAdapter.verificarFirmaWebhook) en vez de la de API Pagos en
  // Línea.
  const firmarBodyBoton = (rawBody: string): string =>
    createHmac('sha256', process.env.BOLD_BOTON_SECRET_KEY as string)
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

  const crearPagoBotonPendiente = async (
    solicitudId: string,
    ofertaId: string,
    ordenId: string,
  ): Promise<string> => {
    const pagosRepo = dataSource.getRepository(Pago);
    const pago = pagosRepo.create({
      solicitudId,
      ofertaId,
      monto: 230000,
      estado: 'pendiente',
      metodo: 'boton',
      ordenId,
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

    // Bitácora: el POST quedó guardado tal cual llegó, con su resultado.
    const evento = await dataSource
      .getRepository(BoldEvento)
      .findOne({ where: { paymentId: 'ref-sale-approved-1' } });
    expect(evento).toMatchObject({
      tipo: 'SALE_APPROVED',
      cuerpo: rawBody,
      firma,
      firmaValida: true,
      resultado: 'aplicado',
      pagoId,
    });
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

    // Aun con firma inválida, el POST queda en la bitácora.
    const evento = await dataSource
      .getRepository(BoldEvento)
      .findOne({ where: { paymentId: 'ref-firma-mala-1' } });
    expect(evento).toMatchObject({
      cuerpo: rawBody,
      firmaValida: false,
      resultado: 'firma_invalida',
      pagoId: null,
    });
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

  it('procesa un SALE_APPROVED de Botón de pagos firmado con su propia llave, localizando el Pago por ordenId (metadata.reference)', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Webhook de Botón de pagos localizado por ordenId.',
    );
    const ordenId = 'orden-boton-e2e-1';
    const pagoId = await crearPagoBotonPendiente(solicitudId, ofertaId, ordenId);

    const payload = {
      type: 'SALE_APPROVED',
      data: {
        payment_id: 'payment-id-real-de-bold-1',
        metadata: { reference: ordenId },
      },
    };
    const rawBody = JSON.stringify(payload);
    const firma = firmarBodyBoton(rawBody);

    const res = await request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firma)
      .send(rawBody);

    expect(res.status).toBe(200);

    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('retenido');
    expect(pago?.boldReferenceId).toBe('payment-id-real-de-bold-1');

    const solicitud = await request(app.getHttpServer())
      .get(`/solicitudes/${solicitudId}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(solicitud.body.estado).toBe('ejecucion');
  });

  it('rechaza con 401 un webhook de Botón de pagos que no valida ni con la llave de Botón ni con la de API Pagos en Línea', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Webhook de Botón de pagos con una firma que no es de ninguna de las dos llaves.',
    );
    const ordenId = 'orden-boton-e2e-2';
    const pagoId = await crearPagoBotonPendiente(solicitudId, ofertaId, ordenId);

    const payload = {
      type: 'SALE_APPROVED',
      data: {
        payment_id: 'payment-id-real-de-bold-2',
        metadata: { reference: ordenId },
      },
    };
    const rawBody = JSON.stringify(payload);

    const res = await request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', 'esta-firma-no-es-valida-para-ninguna-llave')
      .send(rawBody);

    expect(res.status).toBe(401);

    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('pendiente');
  });
});

// FEATURE_BOTON_PAGOS está en 'true' en jest-e2e-setup.ts, que cubre el
// describe de arriba — este describe prueba el endpoint con el flag
// activo de punta a punta vía HTTP real.
describe('POST /pagos/boton (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let otroClienteToken: string;
  let trabajadorToken: string;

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
      username: `e2e_cliente_boton_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Boton',
      role: 'cliente',
    });
    clienteToken = cliente.body.token;

    const otroCliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_otro_cliente_boton_${suffix}`,
      password: 'password123',
      name: 'E2E Otro Cliente Boton',
      role: 'cliente',
    });
    otroClienteToken = otroCliente.body.token;

    const trabajador = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_trabajador_boton_${suffix}`,
      password: 'password123',
      name: 'E2E Trabajador Boton',
      role: 'trabajador',
    });
    trabajadorToken = trabajador.body.token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('con el flag activo, crea un Pago pendiente con metodo boton y responde los datos para renderizar el botón', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(
      'Pago por Botón de pagos feliz.',
    );

    const res = await request(app.getHttpServer())
      .post('/pagos/boton')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({ ofertaId });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      apiKey: process.env.BOLD_BOTON_IDENTITY_KEY,
      // Oferta nueva con la tarifa por defecto (1%): 230000 + 2300.
      amount: 232300,
      currency: 'COP',
    });
    expect(res.body.orderId).toBeTruthy();
    expect(res.body.integritySignature).toBeTruthy();
    expect(res.body.pagoId).toBeTruthy();

    const pago = await dataSource
      .getRepository(Pago)
      .findOne({ where: { id: res.body.pagoId } });
    expect(pago).toMatchObject({
      solicitudId,
      ofertaId,
      estado: 'pendiente',
      metodo: 'boton',
      ordenId: res.body.orderId,
      monto: 232300,
      montoBase: 230000,
      tarifaServicio: 2300,
    });
  });

  it('rechaza con 403/404 si el cliente que llama no es dueño de la solicitud', async () => {
    const { ofertaId } = await crearSolicitudConOferta(
      'Pago por Botón de pagos de otro cliente.',
    );

    const res = await request(app.getHttpServer())
      .post('/pagos/boton')
      .set('Authorization', `Bearer ${otroClienteToken}`)
      .send({ ofertaId });

    expect(res.status).toBe(403);
  });
});

// Monitoreo y resolución manual de pagos sin confirmar.
describe('Pagos sin confirmar: admin (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let trabajadorToken: string;
  let adminToken: string;

  const firmarBody = (rawBody: string): string =>
    createHmac('sha256', process.env.BOLD_SECRET_KEY as string)
      .update(Buffer.from(rawBody).toString('base64'))
      .digest('hex');

  const enviarWebhook = (payload: object) => {
    const rawBody = JSON.stringify(payload);
    return request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firmarBody(rawBody))
      .send(rawBody);
  };

  const crearSolicitudConOferta = async (descripcion: string) => {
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

  const crearPago = async (
    solicitudId: string,
    ofertaId: string,
    estado: 'pendiente' | 'sin_confirmar',
    boldReferenceId: string,
  ): Promise<string> => {
    const repo = dataSource.getRepository(Pago);
    const guardado = await repo.save(
      repo.create({
        solicitudId, ofertaId, monto: 230000, montoBase: 230000, tarifaServicio: 0, estado, boldReferenceId,
      }),
    );
    return guardado.id;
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
    const reg = async (prefix: string, role: string) =>
      request(app.getHttpServer())
        .post('/auth/register')
        .send({ username: `${prefix}_${suffix}`, password: 'password123', name: prefix, role });
    clienteToken = (await reg('e2e_cli_sc', 'cliente')).body.token;
    trabajadorToken = (await reg('e2e_trab_sc', 'trabajador')).body.token;
    adminToken = (await reg('e2e_adm_sc', 'admin')).body.token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('403 para un no-admin en listado y resolución', async () => {
    const lista = await request(app.getHttpServer())
      .get('/pagos/admin/por-resolver')
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(lista.status).toBe(403);

    const resolver = await request(app.getHttpServer())
      .patch('/pagos/cualquiera/resolver-manual')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({ resultado: 'aprobado' });
    expect(resolver.status).toBe(403);
  });

  it('GET /pagos/admin/por-solicitud/:id: 403 a no-admin, null sin pago y desglose con pago', async () => {
    const prohibido = await request(app.getHttpServer())
      .get('/pagos/admin/por-solicitud/x')
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(prohibido.status).toBe(403);

    const { solicitudId, ofertaId } = await crearSolicitudConOferta('Desglose admin por solicitud.');
    const sinPago = await request(app.getHttpServer())
      .get(`/pagos/admin/por-solicitud/${solicitudId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sinPago.status).toBe(200);
    // Nest serializa null como cuerpo vacío (supertest lo ve como {}).
    expect(sinPago.text).toBe('');

    const repo = dataSource.getRepository(Pago);
    const pago = await repo.save(
      repo.create({
        solicitudId, ofertaId, monto: 232300, montoBase: 230000, tarifaServicio: 2300,
        estado: 'retenido', boldReferenceId: 'ref-desglose',
      }),
    );
    const conPago = await request(app.getHttpServer())
      .get(`/pagos/admin/por-solicitud/${solicitudId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(conPago.status).toBe(200);
    expect(conPago.body).toEqual({
      id: pago.id, estado: 'retenido', metodo: 'api_pagos_en_linea',
      monto: 232300, montoBase: 230000, tarifaServicio: 2300,
      origenConciliacion: null, estadoAntesConciliacion: null, conciliadoPor: null,
      conciliadoEn: null, resultadoConciliacion: null, montoDevueltoCliente: null,
      montoPagadoTrabajador: null, montoRetenidoObraRed: null, referenciaConciliacion: null,
      notaConciliacion: null,
    });
  });

  it('400 si el resultado no es aprobado/rechazado y 404 si el pago no existe', async () => {
    const malo = await request(app.getHttpServer())
      .patch('/pagos/x/resolver-manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resultado: 'otro' });
    expect(malo.status).toBe(400);

    const noExiste = await request(app.getHttpServer())
      .patch('/pagos/no-existe/resolver-manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resultado: 'aprobado' });
    expect(noExiste.status).toBe(404);
  });

  it('lista los sin_confirmar con el contrato del spec y excluye pendientes recientes', async () => {
    const a = await crearSolicitudConOferta('Listado por resolver (sin_confirmar).');
    const b = await crearSolicitudConOferta('Listado por resolver (pendiente reciente).');
    const pagoSinConfirmar = await crearPago(a.solicitudId, a.ofertaId, 'sin_confirmar', 'ref-lista-1');
    const pagoReciente = await crearPago(b.solicitudId, b.ofertaId, 'pendiente', 'ref-lista-2');

    const res = await request(app.getHttpServer())
      .get('/pagos/admin/por-resolver')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const ids = res.body.map((p: { id: string }) => p.id);
    expect(ids).toContain(pagoSinConfirmar);
    expect(ids).not.toContain(pagoReciente);
    const fila = res.body.find((p: { id: string }) => p.id === pagoSinConfirmar);
    expect(Object.keys(fila).sort()).toEqual(
      [
        'boldReferenceId', 'clienteUsername', 'createdAt', 'estado', 'id', 'metodo',
        'monto', 'montoBase', 'ofertaId', 'ordenId', 'solicitudId', 'tarifaServicio',
        'trabajadorUsername',
      ].sort(),
    );
    expect(fila).toMatchObject({ estado: 'sin_confirmar', ofertaId: a.ofertaId });
  });

  it('resolver-manual aprobado: acepta la oferta, retiene el pago y deja la auditoría; luego un webhook que contradice lo marca para reconciliación', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta('Resolución manual aprobada.');
    const pagoId = await crearPago(solicitudId, ofertaId, 'sin_confirmar', 'ref-manual-1');

    const res = await request(app.getHttpServer())
      .patch(`/pagos/${pagoId}/resolver-manual`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resultado: 'aprobado' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ estado: 'retenido', resolucionManual: 'aprobado' });
    const solicitud = await request(app.getHttpServer())
      .get(`/solicitudes/${solicitudId}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(solicitud.body.estado).toBe('ejecucion');
    const enBd = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(enBd?.resueltoManualmentePor).toBeTruthy();
    expect(enBd?.resueltoManualmenteEn).toBeTruthy();

    // Segundo intento de resolver: 409 sin efectos.
    const otra = await request(app.getHttpServer())
      .patch(`/pagos/${pagoId}/resolver-manual`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resultado: 'rechazado' });
    expect(otra.status).toBe(409);

    // Webhook que coincide: 200, nada cambia.
    const coincide = await enviarWebhook({ type: 'SALE_APPROVED', data: { payment_id: 'ref-manual-1' } });
    expect(coincide.status).toBe(200);
    expect((await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } }))?.estado).toBe('retenido');

    // Webhook que contradice: 200 y queda para reconciliación manual.
    const contradice = await enviarWebhook({ type: 'SALE_REJECTED', data: { payment_id: 'ref-manual-1' } });
    expect(contradice.status).toBe(200);
    const final = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(final?.estado).toBe('pendiente_reconciliacion_manual');
    expect(final?.conflictoWebhook).toBe('SALE_REJECTED');

    const admins = await request(app.getHttpServer())
      .get('/notificaciones')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admins.body.some((n: { tipo: string; objectId: string }) =>
      n.tipo === 'pago_conflicto_webhook_admin' && n.objectId === pagoId)).toBe(true);
  });

  it('resolver-manual rechazado: pago rechazado y la oferta/solicitud no cambian; un webhook tardío SALE_APPROVED contradice', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta('Resolución manual rechazada.');
    const pagoId = await crearPago(solicitudId, ofertaId, 'sin_confirmar', 'ref-manual-2');

    const res = await request(app.getHttpServer())
      .patch(`/pagos/${pagoId}/resolver-manual`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resultado: 'rechazado' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('rechazado');

    const solicitud = await request(app.getHttpServer())
      .get(`/solicitudes/${solicitudId}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(solicitud.body.estado).toBe('publicado');

    const tardio = await enviarWebhook({ type: 'SALE_APPROVED', data: { payment_id: 'ref-manual-2' } });
    expect(tardio.status).toBe(200);
    const final = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(final?.estado).toBe('pendiente_reconciliacion_manual');
    expect(final?.conflictoWebhook).toBe('SALE_APPROVED');
    const sol2 = await request(app.getHttpServer())
      .get(`/solicitudes/${solicitudId}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(sol2.body.estado).toBe('publicado');
  });

  it('un webhook tardío resuelve un pago sin_confirmar como si fuera pendiente', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta('Webhook sobre sin_confirmar.');
    const pagoId = await crearPago(solicitudId, ofertaId, 'sin_confirmar', 'ref-tardio-1');

    const res = await enviarWebhook({ type: 'SALE_APPROVED', data: { payment_id: 'ref-tardio-1' } });
    expect(res.status).toBe(200);
    expect((await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } }))?.estado).toBe('retenido');
  });

  it('crear un pago nuevo para una oferta con un pago sin_confirmar responde 409', async () => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta('Bloqueo por sin_confirmar.');
    await crearPago(solicitudId, ofertaId, 'sin_confirmar', 'ref-bloqueo-1');

    const res = await request(app.getHttpServer())
      .post('/pagos/boton')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({ ofertaId });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Ya hay un pago en verificación');
  });
});

// Conciliación manual de pagos en pendiente_reconciliacion_manual.
describe('Conciliación manual de pagos (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let trabajadorToken: string;
  let adminToken: string;

  const firmarBody = (rawBody: string): string =>
    createHmac('sha256', process.env.BOLD_SECRET_KEY as string)
      .update(Buffer.from(rawBody).toString('base64'))
      .digest('hex');

  const enviarWebhook = (payload: object) => {
    const rawBody = JSON.stringify(payload);
    return request(app.getHttpServer())
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firmarBody(rawBody))
      .send(rawBody);
  };

  const crearSolicitudConOferta = async (descripcion: string) => {
    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion,
        presupuesto: 100000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });
    const oferta = await request(app.getHttpServer())
      .post('/ofertas')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({
        solicitudId: solicitud.body.id,
        precio: 100000,
        mensaje: 'Puedo hacer el trabajo con garantía incluida.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });
    return { solicitudId: solicitud.body.id, ofertaId: oferta.body.id };
  };

  const crearPagoPorConciliar = async (
    descripcion: string,
    over: Partial<Pago> = {},
  ): Promise<{ pagoId: string; solicitudId: string }> => {
    const { solicitudId, ofertaId } = await crearSolicitudConOferta(descripcion);
    const repo = dataSource.getRepository(Pago);
    const guardado = await repo.save(
      repo.create({
        solicitudId, ofertaId, monto: 101000, montoBase: 100000, tarifaServicio: 1000,
        estado: 'pendiente_reconciliacion_manual', estadoAntesConciliacion: 'retenido',
        origenConciliacion: 'disputa_mitad', boldReferenceId: `ref-conc-${Math.random()}`,
        ...over,
      }),
    );
    return { pagoId: guardado.id, solicitudId };
  };

  const conciliar = (token: string, pagoId: string, body: object) =>
    request(app.getHttpServer())
      .patch(`/pagos/${pagoId}/conciliar`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const cuerpoValido = {
    huboCobro: true,
    montoDevueltoCliente: 50500,
    montoPagadoTrabajador: 50000,
    montoRetenidoObraRed: 500,
    referencia: 'REF-123',
    nota: 'Devolución parcial hecha desde el panel de Bold.',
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
    const reg = async (prefix: string, role: string) =>
      request(app.getHttpServer())
        .post('/auth/register')
        .send({ username: `${prefix}_${suffix}`, password: 'password123', name: prefix, role });
    clienteToken = (await reg('e2e_cli_cn', 'cliente')).body.token;
    trabajadorToken = (await reg('e2e_trab_cn', 'trabajador')).body.token;
    adminToken = (await reg('e2e_adm_cn', 'admin')).body.token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('403 para cliente y trabajador en listado y conciliación; 401 sin token', async () => {
    for (const token of [clienteToken, trabajadorToken]) {
      const lista = await request(app.getHttpServer())
        .get('/pagos/admin/por-conciliar')
        .set('Authorization', `Bearer ${token}`);
      expect(lista.status).toBe(403);
      expect((await conciliar(token, 'x', cuerpoValido)).status).toBe(403);
    }
    expect((await request(app.getHttpServer()).get('/pagos/admin/por-conciliar')).status).toBe(401);
  });

  it('404 si el pago no existe y 400 por validación de DTO', async () => {
    expect((await conciliar(adminToken, 'no-existe', cuerpoValido)).status).toBe(404);
    const { pagoId } = await crearPagoPorConciliar('DTO invalido.');
    const sinNota = await conciliar(adminToken, pagoId, { ...cuerpoValido, nota: '' });
    expect(sinNota.status).toBe(400);
    const noEntero = await conciliar(adminToken, pagoId, { ...cuerpoValido, montoDevueltoCliente: 1.5 });
    expect(noEntero.status).toBe(400);
    const negativo = await conciliar(adminToken, pagoId, { ...cuerpoValido, montoRetenidoObraRed: -1 });
    expect(negativo.status).toBe(400);
    const noSuma = await conciliar(adminToken, pagoId, { ...cuerpoValido, montoRetenidoObraRed: 1 });
    expect(noSuma.status).toBe(400);
    const sinRef = await conciliar(adminToken, pagoId, { ...cuerpoValido, referencia: undefined });
    expect(sinRef.status).toBe(400);
    expect(
      (await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } }))?.estado,
    ).toBe('pendiente_reconciliacion_manual');
  });

  it('lista por conciliar con el contrato (incluye solicitudes con soft delete) y conciliar lo saca de la lista', async () => {
    const a = await crearPagoPorConciliar('Listado conciliar A.');
    const b = await crearPagoPorConciliar('Listado conciliar B.', {
      origenConciliacion: 'cancelacion', estadoAntesConciliacion: 'pendiente',
    });
    await dataSource.query(`UPDATE solicitudes SET deletedAt = datetime('now') WHERE id = ?`, [b.solicitudId]);

    const lista = await request(app.getHttpServer())
      .get('/pagos/admin/por-conciliar')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(lista.status).toBe(200);
    const filaA = lista.body.find((p: { id: string }) => p.id === a.pagoId);
    const filaB = lista.body.find((p: { id: string }) => p.id === b.pagoId);
    expect(filaA).toMatchObject({
      estado: 'pendiente_reconciliacion_manual', monto: 101000, montoBase: 100000, tarifaServicio: 1000,
      solicitudId: a.solicitudId, solicitudEliminada: false, origenConciliacion: 'disputa_mitad',
      estadoAntesConciliacion: 'retenido', cobroConfirmado: 'si',
    });
    expect(filaA.clienteUsername).toContain('e2e_cli_cn');
    expect(filaA.trabajadorUsername).toContain('e2e_trab_cn');
    expect(filaA.contexto).toBeDefined();
    expect(filaB).toMatchObject({ solicitudEliminada: true, cobroConfirmado: 'desconocido' });
    const ids = lista.body.map((p: { createdAt: string }) => new Date(p.createdAt).getTime());
    expect([...ids].sort((x, y) => x - y)).toEqual(ids);

    const ok = await conciliar(adminToken, a.pagoId, cuerpoValido);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      id: a.pagoId, estado: 'conciliado', resultadoConciliacion: 'repartido',
      montoDevueltoCliente: 50500, montoPagadoTrabajador: 50000, montoRetenidoObraRed: 500,
      referenciaConciliacion: 'REF-123',
    });
    expect(ok.body.conciliadoPor).toContain('e2e_adm_cn');

    const despues = await request(app.getHttpServer())
      .get('/pagos/admin/por-conciliar')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(despues.body.some((p: { id: string }) => p.id === a.pagoId)).toBe(false);
    expect(despues.body.some((p: { id: string }) => p.id === b.pagoId)).toBe(true);

    // Segunda conciliación del mismo pago: 409 sin efectos.
    expect((await conciliar(adminToken, a.pagoId, cuerpoValido)).status).toBe(409);

    // Desglose admin refleja el resultado.
    const desglose = await request(app.getHttpServer())
      .get(`/pagos/admin/por-solicitud/${a.solicitudId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(desglose.body).toMatchObject({ estado: 'conciliado', resultadoConciliacion: 'repartido' });

    // Notificaciones: cada parte ve solo su monto.
    const notisCliente = await request(app.getHttpServer())
      .get('/notificaciones')
      .set('Authorization', `Bearer ${clienteToken}`);
    const notiCli = notisCliente.body.find(
      (n: { tipo: string; objectId: string }) => n.tipo === 'pago_conciliado' && n.objectId === a.pagoId,
    );
    expect(notiCli?.mensaje).toMatch(/50[.,]500/);
    expect(notiCli?.mensaje).not.toContain('Devolución parcial');
    const notisTrab = await request(app.getHttpServer())
      .get('/notificaciones')
      .set('Authorization', `Bearer ${trabajadorToken}`);
    const notiTrab = notisTrab.body.find(
      (n: { tipo: string; objectId: string }) => n.tipo === 'pago_conciliado' && n.objectId === a.pagoId,
    );
    expect(notiTrab?.mensaje).toMatch(/50[.,]000/);
  });

  it('un SALE_APPROVED sobre un pago conciliado como sin_cobro lo reabre; uno coherente no cambia nada', async () => {
    const { pagoId } = await crearPagoPorConciliar('Reapertura por webhook.', {
      estadoAntesConciliacion: 'sin_confirmar', boldReferenceId: 'ref-reabre-1',
    });
    const res = await conciliar(adminToken, pagoId, {
      huboCobro: false, montoDevueltoCliente: 0, montoPagadoTrabajador: 0, montoRetenidoObraRed: 0,
      nota: 'Bold no cobró.',
    });
    expect(res.status).toBe(200);
    expect(res.body.resultadoConciliacion).toBe('sin_cobro');

    const rechazo = await enviarWebhook({ type: 'SALE_REJECTED', data: { payment_id: 'ref-reabre-1' } });
    expect(rechazo.status).toBe(200);
    expect((await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } }))?.estado).toBe('conciliado');

    const aprobado = await enviarWebhook({ type: 'SALE_APPROVED', data: { payment_id: 'ref-reabre-1' } });
    expect(aprobado.status).toBe(200);
    const pago = await dataSource.getRepository(Pago).findOne({ where: { id: pagoId } });
    expect(pago?.estado).toBe('pendiente_reconciliacion_manual');
    expect(pago?.conflictoWebhook).toBe('SALE_APPROVED');
    expect(pago?.resultadoConciliacion).toBe('sin_cobro'); // se conserva hasta la nueva conciliación

    const admins = await request(app.getHttpServer())
      .get('/notificaciones')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(
      admins.body.some((n: { tipo: string; objectId: string }) =>
        n.tipo === 'pago_conflicto_webhook_admin' && n.objectId === pagoId),
    ).toBe(true);

    // Se puede conciliar de nuevo.
    const de_nuevo = await conciliar(adminToken, pagoId, {
      ...cuerpoValido, montoDevueltoCliente: 101000, montoPagadoTrabajador: 0, montoRetenidoObraRed: 0,
    });
    expect(de_nuevo.status).toBe(200);
    expect(de_nuevo.body.resultadoConciliacion).toBe('reembolso_total');
  });
});
