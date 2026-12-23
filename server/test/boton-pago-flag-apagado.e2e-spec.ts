import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { Pago } from '../src/pagos/pago.entity';

// Spec separado de pagos.e2e-spec.ts porque necesita su propia instancia de
// la app con FEATURE_BOTON_PAGOS='false' desde antes de app.init() —
// ConfigService construye su snapshot de process.env al arrancar, así que
// no se puede togglear el flag dentro de un describe que comparte app con
// otros tests que sí lo necesitan en 'true'.
describe('POST /pagos/boton con FEATURE_BOTON_PAGOS apagado (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let trabajadorToken: string;
  const featureFlagOriginal = process.env.FEATURE_BOTON_PAGOS;

  beforeAll(async () => {
    process.env.FEATURE_BOTON_PAGOS = 'false';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);

    const suffix = Date.now();

    const cliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_boton_off_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Boton Off',
      role: 'cliente',
    });
    clienteToken = cliente.body.token;

    const trabajador = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_trabajador_boton_off_${suffix}`,
      password: 'password123',
      name: 'E2E Trabajador Boton Off',
      role: 'trabajador',
    });
    trabajadorToken = trabajador.body.token;
  });

  afterAll(async () => {
    await app.close();
    process.env.FEATURE_BOTON_PAGOS = featureFlagOriginal;
  });

  it('rechaza POST /pagos/boton y no crea ningún Pago', async () => {
    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Pago por Botón de pagos con el flag apagado.',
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

    const pagosAntes = await dataSource.getRepository(Pago).count();

    const res = await request(app.getHttpServer())
      .post('/pagos/boton')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({ ofertaId: oferta.body.id });

    expect(res.status).toBe(409);

    const pagosDespues = await dataSource.getRepository(Pago).count();
    expect(pagosDespues).toBe(pagosAntes);
  });
});
