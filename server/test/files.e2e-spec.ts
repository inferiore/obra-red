import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as fs from 'fs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { OfertasService } from '../src/ofertas/ofertas.service';

// Spec 2026-12-23-proteger-endpoint-files.md: /files exige JWT y permisos por
// tipo de object y rol.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

describe('/files (e2e)', () => {
  let app: INestApplication;
  let clienteToken: string;
  let trabajadorToken: string;
  let ajenoToken: string;
  let adminToken: string;
  let solicitudPublicada: string;
  let solicitudEjecucion: string;
  const creados: string[] = [];

  const http = () => request(app.getHttpServer());
  const archivosEnDisco = () => new Set(fs.readdirSync(process.env.UPLOADS_DIR as string));

  const registrar = async (username: string, role: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ username, password: 'password123', name: username, role });
    return res.body.token as string;
  };

  const crearSolicitud = async (descripcion: string) => {
    const res = await http()
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion,
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });
    return res.body.id as string;
  };

  beforeAll(async () => {
    fs.mkdirSync(process.env.UPLOADS_DIR as string, { recursive: true });
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    const suffix = Date.now();
    clienteToken = await registrar(`e2e_cli_files_${suffix}`, 'cliente');
    trabajadorToken = await registrar(`e2e_trab_files_${suffix}`, 'trabajador');
    ajenoToken = await registrar(`e2e_ajeno_files_${suffix}`, 'trabajador');
    adminToken = await registrar(`e2e_admin_files_${suffix}`, 'admin');

    solicitudPublicada = await crearSolicitud('Solicitud publicada para probar /files.');
    solicitudEjecucion = await crearSolicitud('Solicitud en ejecución para probar /files.');
    const oferta = await http()
      .post('/ofertas')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({
        solicitudId: solicitudEjecucion,
        precio: 230000,
        mensaje: 'Puedo hacer el trabajo con garantía incluida.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });
    await app.get(OfertasService).aceptar(oferta.body.id);
  });

  afterAll(async () => {
    for (const nombre of creados) fs.rmSync(`${process.env.UPLOADS_DIR}/${nombre}`, { force: true });
    await app.close();
  });

  it('GET/POST/DELETE sin token devuelven 401', async () => {
    expect((await http().get(`/files?object=solicitud&objectId=${solicitudPublicada}`)).status).toBe(401);
    expect(
      (await http().post('/files').field('object', 'solicitud').field('objectId', solicitudPublicada).attach('files', PNG, 'a.png')).status,
    ).toBe(401);
    expect((await http().delete('/files').send({ ids: [] })).status).toBe(401);
  });

  it('400 con object desconocido y 404 con solicitud inexistente', async () => {
    const auth = { Authorization: `Bearer ${clienteToken}` };
    expect((await http().get(`/files?object=foo&objectId=${solicitudPublicada}`).set(auth)).status).toBe(400);
    expect((await http().get('/files?object=solicitud&objectId=no-existe').set(auth)).status).toBe(404);
  });

  it('trabajador ajeno listando evidencias recibe 403', async () => {
    const res = await http()
      .get(`/files?object=evidencia-disputa&objectId=${solicitudEjecucion}`)
      .set('Authorization', `Bearer ${ajenoToken}`);
    expect(res.status).toBe(403);
  });

  it('cualquier trabajador lista las fotos de una solicitud publicada (200) pero no de una en ejecución ajena', async () => {
    const auth = { Authorization: `Bearer ${ajenoToken}` };
    expect((await http().get(`/files?object=solicitud&objectId=${solicitudPublicada}`).set(auth)).status).toBe(200);
    expect((await http().get(`/files?object=solicitud&objectId=${solicitudEjecucion}`).set(auth)).status).toBe(403);
  });

  it('cliente dueño sube fotos solicitud (201), el binario existe y luego se lista', async () => {
    const res = await http()
      .post('/files')
      .set('Authorization', `Bearer ${clienteToken}`)
      .field('object', 'solicitud')
      .field('objectId', solicitudPublicada)
      .attach('files', PNG, { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    const nombre = (res.body.path[0] as string).replace('/uploads/', '');
    creados.push(nombre);
    expect(fs.existsSync(`${process.env.UPLOADS_DIR}/${nombre}`)).toBe(true);

    const lista = await http()
      .get(`/files?object=solicitud&objectId=${solicitudPublicada}`)
      .set('Authorization', `Bearer ${clienteToken}`);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
  });

  it('trabajador sube solicitud: 403 y el binario no queda huérfano en disco', async () => {
    const antes = archivosEnDisco();
    const res = await http()
      .post('/files')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .field('object', 'solicitud')
      .field('objectId', solicitudPublicada)
      .attach('files', PNG, { filename: 'b.png', contentType: 'image/png' });
    expect(res.status).toBe(403);
    const nuevos = [...archivosEnDisco()].filter((f) => !antes.has(f));
    expect(nuevos).toEqual([]);
  });

  it('DELETE por no-admin devuelve 403 y admin lo permite', async () => {
    const del = (token: string) =>
      http().delete('/files').set('Authorization', `Bearer ${token}`).send({ ids: [] });
    expect((await del(clienteToken)).status).toBe(403);
    expect((await del(trabajadorToken)).status).toBe(403);
    expect((await del(adminToken)).status).toBe(200);
  });
});
