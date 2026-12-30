import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { OfertasService } from '../src/ofertas/ofertas.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Solicitud } from '../src/solicitudes/solicitud.entity';

const makeBase64Photo = (sizeBytes: number) => `data:image/png;base64,${'A'.repeat(sizeBytes)}`;

// Las fotos de una solicitud ya no se mandan como base64 en este body — se
// suben por separado vía POST /files (object: "solicitud") y se consultan
// por objectId. `fotos` ya no existe en CreateSolicitudDto, así que este
// describe ahora confirma ese nuevo contrato en lugar del límite de tamaño
// de body (ver spec 2026-10-27-migrar-evidencias-a-files.md).
describe('POST /solicitudes fotos contract (e2e)', () => {
  let app: INestApplication;
  let token: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    const register = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_${Date.now()}`,
      password: 'password123',
      name: 'E2E Cliente',
      role: 'cliente',
    });
    token = register.body.token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('crea la solicitud sin necesitar fotos en el body', async () => {
    const res = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Fuga de agua en la cocina, revisar tuberia principal.',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
      });

    expect(res.status).toBe(201);
    expect(res.body.fotos).toBeUndefined();
  });

  it('ignora el campo fotos si se envía (ya no se persiste, debe usarse POST /files)', async () => {
    const fotos = [makeBase64Photo(1000), makeBase64Photo(1000)];

    const res = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Solicitud que manda fotos legacy en el body.',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        fotos,
      });

    expect(res.status).toBe(201);
    expect(res.body.fotos).toBeUndefined();
  });
});

describe('PATCH /solicitudes/:id/resolver-disputa (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects a non-admin caller with 403', async () => {
    const suffix = Date.now();

    const cliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_rd_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Resolver Disputa',
      role: 'cliente',
    });
    const clienteToken = cliente.body.token;

    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Solicitud para probar el guard de resolver-disputa.',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });
    const solicitudId = solicitud.body.id;

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${solicitudId}/resolver-disputa`)
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({ resolucion: 'reanudar' });

    expect(res.status).toBe(403);
  });

  it('allows an admin to resolve a solicitud that is en disputa', async () => {
    const suffix = Date.now();

    const cliente = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_cliente_rd2_${suffix}`,
      password: 'password123',
      name: 'E2E Cliente Resolver Disputa 2',
      role: 'cliente',
    });
    const clienteToken = cliente.body.token;

    const trabajador = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_trabajador_rd_${suffix}`,
      password: 'password123',
      name: 'E2E Trabajador Resolver Disputa',
      role: 'trabajador',
    });
    const trabajadorToken = trabajador.body.token;

    const admin = await request(app.getHttpServer()).post('/auth/register').send({
      username: `e2e_admin_rd_${suffix}`,
      password: 'password123',
      name: 'E2E Admin Resolver Disputa',
      role: 'admin',
    });
    const adminToken = admin.body.token;

    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Solicitud que terminará en disputa para la prueba e2e.',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });
    const solicitudId = solicitud.body.id;

    const oferta = await request(app.getHttpServer())
      .post('/ofertas')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({
        solicitudId,
        precio: 230000,
        mensaje: 'Puedo hacer el trabajo con garantía incluida.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });

    // PATCH /ofertas/:id/aceptar ya no existe como endpoint HTTP público
    // (se eliminó por seguridad: aceptar una oferta ahora depende de que el
    // webhook de pago de Bold confirme el cobro) — para este test, que solo
    // necesita una solicitud en 'ejecucion' para ejercitar resolver-disputa,
    // se invoca el método del service directamente, igual que lo haría el
    // handler del webhook.
    await app.get(OfertasService).aceptar(oferta.body.id);

    const disputa = await request(app.getHttpServer())
      .patch(`/solicitudes/${solicitudId}/abrir-disputa`)
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({ comentario: 'El cliente no responde ni permite el acceso.' });
    expect(disputa.body.estado).toBe('disputa');

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${solicitudId}/resolver-disputa`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resolucion: 'reanudar' });

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('ejecucion');
  });
});

describe('Transiciones de estado restringidas (e2e)', () => {
  let app: INestApplication;
  let clienteToken: string;
  let trabajadorToken: string;
  let otroClienteToken: string;

  const registrar = async (prefijo: string, role: string) => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        username: `e2e_${prefijo}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
        password: 'password123',
        name: `E2E ${prefijo}`,
        role,
      });
    return res.body.token as string;
  };

  const crearSolicitud = async (estado: 'borrador' | 'publicado') => {
    const res = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Solicitud para probar transiciones de estado.',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        estado,
      });
    return res.body.id as string;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    clienteToken = await registrar('cliente_est', 'cliente');
    otroClienteToken = await registrar('cliente_otro', 'cliente');
    trabajadorToken = await registrar('trabajador_est', 'trabajador');
  });

  afterAll(async () => {
    await app.close();
  });

  it('la ruta vieja PATCH /solicitudes/:id/estado ya no existe (404)', async () => {
    const id = await crearSolicitud('publicado');

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/estado`)
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({ estado: 'ejecucion', trabajadorUsername: 'cualquiera' });

    expect(res.status).toBe(404);
    const detalle = await request(app.getHttpServer())
      .get(`/solicitudes/${id}`)
      .set('Authorization', `Bearer ${trabajadorToken}`);
    expect(detalle.body.estado).toBe('publicado');
    expect(detalle.body.trabajadorAsignado ?? null).toBeNull();
  });

  it.each(['publicar', 'aprobar'])('un trabajador recibe 403 en /%s', async (accion) => {
    const id = await crearSolicitud('borrador');

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/${accion}`)
      .set('Authorization', `Bearer ${trabajadorToken}`);

    expect(res.status).toBe(403);
  });

  it('el cliente dueño publica un borrador', async () => {
    const id = await crearSolicitud('borrador');

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/publicar`)
      .set('Authorization', `Bearer ${clienteToken}`);

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('publicado');
  });

  it('otro cliente (no dueño) recibe 403 al publicar', async () => {
    const id = await crearSolicitud('borrador');

    const res = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/publicar`)
      .set('Authorization', `Bearer ${otroClienteToken}`);

    expect(res.status).toBe(403);
  });

  it('publicar una solicitud ya publicada devuelve 409; aprobar fuera de revisión devuelve 409', async () => {
    const id = await crearSolicitud('publicado');

    const publicar = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/publicar`)
      .set('Authorization', `Bearer ${clienteToken}`);
    const aprobar = await request(app.getHttpServer())
      .patch(`/solicitudes/${id}/aprobar`)
      .set('Authorization', `Bearer ${clienteToken}`);

    expect(publicar.status).toBe(409);
    expect(aprobar.status).toBe(409);
  });

  it('una solicitud soft-deleted desaparece de GET /solicitudes y da 404 en GET /solicitudes/:id', async () => {
    const id = await crearSolicitud('publicado');
    await app.get(getRepositoryToken(Solicitud)).softDelete(id);

    const lista = await request(app.getHttpServer())
      .get('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`);
    const detalle = await request(app.getHttpServer())
      .get(`/solicitudes/${id}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    const ofertas = await request(app.getHttpServer())
      .get(`/ofertas?solicitudId=${id}`)
      .set('Authorization', `Bearer ${clienteToken}`);

    expect(lista.status).toBe(200);
    expect(lista.body.find((s: { id: string }) => s.id === id)).toBeUndefined();
    expect(detalle.status).toBe(404);
    expect(ofertas.status).toBe(404);
  });
});

describe('Visibilidad y edición de solicitudes (e2e)', () => {
  let app: INestApplication;
  let clienteToken: string;
  let otroClienteToken: string;
  let trabajadorToken: string;
  let otroTrabajadorToken: string;
  let adminToken: string;
  let adminUsername: string;

  const registrar = async (prefijo: string, role: string) => {
    const username = `e2e_${prefijo}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ username, password: 'password123', name: `Ana Maria ${prefijo}`, role });
    return { token: res.body.token as string, username };
  };
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const crear = async (estado: 'borrador' | 'publicado', token = clienteToken) => {
    const res = await request(app.getHttpServer())
      .post('/solicitudes')
      .set(auth(token))
      .send({
        tipo: 'plomeria',
        descripcion: 'Solicitud para probar visibilidad por rol.',
        presupuesto: 250000,
        ubicacion: 'Calle 45 #12-34, Chapinero, Bogotá',
        estado,
      });
    return res.body.id as string;
  };
  const ofertar = (id: string, token: string) =>
    request(app.getHttpServer())
      .post('/ofertas')
      .set(auth(token))
      .send({ solicitudId: id, precio: 100000, mensaje: 'Puedo hacerlo', fechaInicio: '2030-01-01' });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    clienteToken = (await registrar('vis_cliente', 'cliente')).token;
    otroClienteToken = (await registrar('vis_otro', 'cliente')).token;
    trabajadorToken = (await registrar('vis_trab', 'trabajador')).token;
    otroTrabajadorToken = (await registrar('vis_trab2', 'trabajador')).token;
    const admin = await registrar('vis_admin', 'admin');
    adminToken = admin.token;
    adminUsername = admin.username;
  });

  afterAll(async () => {
    await app.close();
  });

  const lista = async (token: string) =>
    (await request(app.getHttpServer()).get('/solicitudes').set(auth(token))).body as any[];

  it('el cliente solo ve sus solicitudes; el detalle ajeno da 404', async () => {
    const id = await crear('publicado');

    expect((await lista(clienteToken)).some((s) => s.id === id)).toBe(true);
    expect((await lista(otroClienteToken)).some((s) => s.id === id)).toBe(false);
    const detalle = await request(app.getHttpServer()).get(`/solicitudes/${id}`).set(auth(otroClienteToken));
    expect(detalle.status).toBe(404);
    const ofertas = await request(app.getHttpServer()).get(`/ofertas?solicitudId=${id}`).set(auth(otroClienteToken));
    expect(ofertas.status).toBe(404);
  });

  it('el trabajador no ve borradores ajenos pero sí publicadas con datos recortados', async () => {
    const borrador = await crear('borrador');
    const publicada = await crear('publicado');

    const l = await lista(trabajadorToken);
    expect(l.some((s) => s.id === borrador)).toBe(false);
    const p = l.find((s) => s.id === publicada);
    expect(p.ubicacion).toBe('Bogotá');
    expect(p.clienteNombre).toBe('Ana');
    expect((await request(app.getHttpServer()).get(`/solicitudes/${borrador}`).set(auth(trabajadorToken))).status).toBe(404);
  });

  it('el trabajador solo ve su propia oferta, y conserva el historial si la solicitud queda cancelada', async () => {
    const id = await crear('publicado');
    expect((await ofertar(id, trabajadorToken)).status).toBe(201);
    expect((await ofertar(id, otroTrabajadorToken)).status).toBe(201);

    const propio = (await lista(trabajadorToken)).find((s) => s.id === id);
    expect(propio.ofertas).toHaveLength(1);
    const ofertasHttp = await request(app.getHttpServer()).get(`/ofertas?solicitudId=${id}`).set(auth(trabajadorToken));
    expect(ofertasHttp.body).toHaveLength(1);
    const dueno = (await lista(clienteToken)).find((s) => s.id === id);
    expect(dueno.ofertas).toHaveLength(2);

    await app.get(getRepositoryToken(Solicitud)).update(id, { estado: 'cancelado' });
    const historial = (await lista(trabajadorToken)).find((s) => s.id === id);
    expect(historial?.estado).toBe('cancelado');
    expect(historial?.ubicacion).toBe('Bogotá');
  });

  it('el detalle nunca incluye codigoVerificacion y el admin ve todo', async () => {
    const id = await crear('borrador');

    const dueno = await request(app.getHttpServer()).get(`/solicitudes/${id}`).set(auth(clienteToken));
    const admin = await request(app.getHttpServer()).get(`/solicitudes/${id}`).set(auth(adminToken));
    expect(dueno.status).toBe(200);
    expect(dueno.body).not.toHaveProperty('codigoVerificacion');
    expect(admin.status).toBe(200);
    expect(admin.body).not.toHaveProperty('codigoVerificacion');
    expect(admin.body.ubicacion).toBe('Calle 45 #12-34, Chapinero, Bogotá');
  });

  it('PATCH: ajeno y trabajador reciben 403 sin cambios; dueño edita sin cambiar estado', async () => {
    const id = await crear('publicado');
    const patch = (token: string, body: object) =>
      request(app.getHttpServer()).patch(`/solicitudes/${id}`).set(auth(token)).send(body);

    expect((await patch(otroClienteToken, { presupuesto: 1 })).status).toBe(403);
    expect((await patch(trabajadorToken, { presupuesto: 1 })).status).toBe(403);

    const ok = await patch(clienteToken, { presupuesto: 300000, estado: 'borrador', id: 'otra', clienteUsername: 'x' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id, presupuesto: 300000, estado: 'publicado' });
    expect(ok.body.clienteUsername).not.toBe('x');
    expect((await patch(clienteToken, { presupuesto: 0 })).status).toBe(400);
  });

  it('PATCH: con ofertas devuelve 409 también para el admin; sin ofertas el admin edita', async () => {
    const conOfertas = await crear('publicado');
    await ofertar(conOfertas, trabajadorToken);
    const sinOfertas = await crear('publicado');

    const dueno = await request(app.getHttpServer()).patch(`/solicitudes/${conOfertas}`).set(auth(clienteToken)).send({ presupuesto: 5 });
    const admin = await request(app.getHttpServer()).patch(`/solicitudes/${conOfertas}`).set(auth(adminToken)).send({ presupuesto: 5 });
    const adminOk = await request(app.getHttpServer()).patch(`/solicitudes/${sinOfertas}`).set(auth(adminToken)).send({ presupuesto: 5 });

    expect(dueno.status).toBe(409);
    expect(admin.status).toBe(409);
    expect(adminOk.status).toBe(200);
    expect(adminUsername).toBeTruthy();
  });
});
