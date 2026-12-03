import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { OfertasService } from '../src/ofertas/ofertas.service';

// Regresión de un bug real en producción: PATCH /solicitudes/:id/evidencias
// solía aceptar fotos de antes/durante/después como base64 directamente en
// el body, lo que generaba payloads de ~30MB por solicitud (ver spec
// 2026-10-27-migrar-evidencias-a-files.md). Ahora las fotos se suben por
// separado vía POST /files y este endpoint solo recibe una nota de texto
// para confirmar y transicionar el estado.
const makeBase64Photo = (sizeBytes: number) => `data:image/png;base64,${'A'.repeat(sizeBytes)}`;

describe('PATCH /solicitudes/:id/evidencias (e2e)', () => {
  let app: INestApplication;
  let clienteToken: string;
  let trabajadorToken: string;
  let solicitudId: string;
  let solicitudId2: string;

  const crearSolicitudEnEjecucion = async (descripcion: string): Promise<string> => {
    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion,
        presupuesto: 250000,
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

    // PATCH /ofertas/:id/aceptar ya no existe como endpoint HTTP público (se
    // eliminó por seguridad: aceptar una oferta ahora depende de que el
    // webhook de pago de Bold confirme el cobro) — se invoca el método del
    // service directamente, igual que lo haría el handler del webhook.
    await app.get(OfertasService).aceptar(oferta.body.id);

    return solicitud.body.id;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    const suffix = Date.now();

    const cliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_ev_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Evidencias',
      role: 'cliente',
    });
    clienteToken = cliente.body.token;

    const trabajador = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_trabajador_ev_${suffix}`,
      password: 'password123',
      name: 'E2E Trabajador Evidencias',
      role: 'trabajador',
    });
    trabajadorToken = trabajador.body.token;

    solicitudId = await crearSolicitudEnEjecucion(
      'Solicitud para probar la confirmación de evidencias con nota.',
    );
    solicitudId2 = await crearSolicitudEnEjecucion(
      'Solicitud para probar que las fotos legacy en base64 se ignoran.',
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('confirma la evidencia con solo una nota de texto y transiciona a revision', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${solicitudId}/evidencias`)
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({ nota: 'Trabajo terminado según lo acordado.' });

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('revision');
    expect(res.body.evidenciaNota).toBe('Trabajo terminado según lo acordado.');
    expect(res.body.evidenciaAntes).toBeUndefined();
    expect(res.body.evidenciaDurante).toBeUndefined();
    expect(res.body.evidenciaDespues).toBeUndefined();
    expect(res.body.fotos).toBeUndefined();
  });

  it('ignora fotos legacy en base64 si se envían en el body (ya no son parte del contrato)', async () => {
    const antes = [makeBase64Photo(1000)];
    const durante = [makeBase64Photo(1000)];
    const despues = [makeBase64Photo(1000)];

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${solicitudId2}/evidencias`)
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({ antes, durante, despues, nota: 'Nota real, las fotos se ignoran.' });

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('revision');
    expect(res.body.evidenciaNota).toBe('Nota real, las fotos se ignoran.');
    expect(res.body.evidenciaDespues).toBeUndefined();
  });
});
