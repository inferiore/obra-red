import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

// WebSocket real (socket.io-client) contra el servidor Nest levantado en un
// puerto efímero: handshake autenticado, aislamiento entre usuarios y
// notificacion:nueva / solicitud:actualizada tras una acción REST.
describe('Tiempo real (e2e)', () => {
  let app: INestApplication;
  let url: string;
  let clienteToken: string;
  let trabajadorToken: string;
  let otroToken: string;
  const sockets: Socket[] = [];

  const conectar = (token?: string): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = io(url, {
        path: '/socket.io',
        auth: token ? { token } : {},
        transports: ['websocket'],
        reconnection: false,
      });
      sockets.push(socket);
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });

  const esperarEvento = <T = any>(socket: Socket, evento: string, ms = 3000): Promise<T> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout esperando ${evento}`)), ms);
      socket.once(evento, (payload: T) => {
        clearTimeout(t);
        resolve(payload);
      });
    });

  const registrar = async (username: string, role: string) => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ username, password: 'password123', name: `E2E ${username}`, role });
    return res.body.token as string;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);
    url = await app.getUrl();
    url = url.replace('[::1]', 'localhost');

    const suffix = Date.now();
    clienteToken = await registrar(`rt_cliente_${suffix}`, 'cliente');
    trabajadorToken = await registrar(`rt_trabajador_${suffix}`, 'trabajador');
    otroToken = await registrar(`rt_otro_${suffix}`, 'cliente');
  });

  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    await app.close();
  });

  it('rechaza el handshake sin token y con token inválido', async () => {
    for (const token of [undefined, 'no-es-un-jwt']) {
      const socket = io(url, {
        path: '/socket.io',
        auth: token ? { token } : {},
        transports: ['websocket'],
        reconnection: false,
      });
      sockets.push(socket);
      const motivo = await new Promise<string>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no se desconectó')), 3000);
        socket.on('disconnect', (reason) => {
          clearTimeout(t);
          resolve(reason);
        });
      });
      expect(motivo).toBe('io server disconnect');
    }
  });

  it('el cliente recibe notificacion:nueva y solicitud:actualizada al recibir una oferta; otro usuario no recibe nada', async () => {
    const cliente = await conectar(clienteToken);
    const otro = await conectar(otroToken);
    const trabajador = await conectar(trabajadorToken);

    const recibidosPorOtro: string[] = [];
    otro.onAny((evento) => recibidosPorOtro.push(evento));
    const recibidosPorTrabajador: string[] = [];
    trabajador.onAny((evento) => recibidosPorTrabajador.push(evento));

    const solicitud = await request(app.getHttpServer())
      .post('/solicitudes')
      .set('Authorization', `Bearer ${clienteToken}`)
      .send({
        tipo: 'plomeria',
        descripcion: 'Fuga en el baño principal',
        presupuesto: 250000,
        ubicacion: 'Manga, Cartagena',
        estado: 'publicado',
      });
    expect(solicitud.status).toBe(201);

    const notificacion = esperarEvento(cliente, 'notificacion:nueva');
    const actualizada = esperarEvento(cliente, 'solicitud:actualizada');

    const oferta = await request(app.getHttpServer())
      .post('/ofertas')
      .set('Authorization', `Bearer ${trabajadorToken}`)
      .send({
        solicitudId: solicitud.body.id,
        precio: 230000,
        mensaje: 'Puedo hacerlo con garantía.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });
    expect(oferta.status).toBe(201);

    const n = await notificacion;
    expect(n).toMatchObject({
      tipo: 'nueva_oferta',
      solicitudId: solicitud.body.id,
      objectId: oferta.body.id,
      leido: false,
    });
    expect(n.id).toBeDefined();
    expect(await actualizada).toEqual({ solicitudId: solicitud.body.id, estado: 'publicado' });

    // Margen para que un evento mal enrutado llegara.
    await new Promise((r) => setTimeout(r, 300));
    expect(recibidosPorOtro).toEqual([]);
    expect(recibidosPorTrabajador).toEqual([]);
  });
});
