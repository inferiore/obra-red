import { createHmac } from 'crypto';
import * as fs from 'fs';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { Pago } from '../src/pagos/pago.entity';
import { Oferta } from '../src/ofertas/oferta.entity';
import { Solicitud } from '../src/solicitudes/solicitud.entity';

// Spec 2026-12-22-cancelacion-solicitud.md: cancelar (cliente/admin), abandonar
// (trabajador) y webhook tardío, contra el pipeline HTTP real.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

describe('Cancelación y abandono de solicitudes (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let clienteToken: string;
  let trabajadorToken: string;
  let trabajador2Token: string;
  let adminToken: string;
  const usuarios: Record<string, string> = {};
  const creados: string[] = [];
  let contador = 0;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const registrar = async (username: string, role: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ username, password: 'password123', name: username, role });
    usuarios[role + username] = username;
    return res.body.token as string;
  };

  const firmar = (rawBody: string) =>
    createHmac('sha256', process.env.BOLD_SECRET_KEY as string)
      .update(Buffer.from(rawBody).toString('base64'))
      .digest('hex');

  const webhook = (type: string, paymentId: string) => {
    const raw = JSON.stringify({ type, data: { payment_id: paymentId } });
    return http()
      .post('/pagos/webhook')
      .set('Content-Type', 'application/json')
      .set('x-bold-signature', firmar(raw))
      .send(raw);
  };

  const crearSolicitud = async (descripcion: string, estado = 'publicado') => {
    const res = await http()
      .post('/solicitudes')
      .set(auth(clienteToken))
      .send({ tipo: 'plomeria', descripcion, presupuesto: 230000, ubicacion: 'Manga, Cartagena', estado });
    return res.body.id as string;
  };

  const ofertar = async (solicitudId: string, token = trabajadorToken) => {
    const res = await http()
      .post('/ofertas')
      .set(auth(token))
      .send({
        solicitudId,
        precio: 230000,
        mensaje: 'Puedo hacer el trabajo con garantía incluida.',
        fechaInicio: new Date().toISOString().slice(0, 10),
      });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  const crearPago = async (solicitudId: string, ofertaId: string, ref: string) => {
    const repo = dataSource.getRepository(Pago);
    const pago = await repo.save(
      repo.create({
        solicitudId,
        ofertaId,
        monto: 230000,
        montoBase: 230000,
        estado: 'pendiente',
        boldPaymentIntentId: 'pi_test',
        boldReferenceId: ref,
      }),
    );
    return pago.id;
  };

  const pagoDe = (id: string) => dataSource.getRepository(Pago).findOneOrFail({ where: { id } });
  const unico = () => `${Date.now()}-${++contador}`;

  // Solicitud publicada + oferta + pago pagado vía webhook => ejecucion/retenido.
  const solicitudPagada = async (descripcion: string) => {
    const solicitudId = await crearSolicitud(descripcion);
    const ofertaId = await ofertar(solicitudId);
    const ref = `ref-canc-${unico()}`;
    const pagoId = await crearPago(solicitudId, ofertaId, ref);
    expect((await webhook('SALE_APPROVED', ref)).status).toBe(200);
    expect((await pagoDe(pagoId)).estado).toBe('retenido');
    return { solicitudId, ofertaId, pagoId, ref };
  };

  const notificaciones = async (token: string) =>
    (await http().get('/notificaciones').set(auth(token))).body as Array<{
      tipo: string;
      mensaje: string;
      solicitudId: string;
    }>;

  beforeAll(async () => {
    fs.mkdirSync(process.env.UPLOADS_DIR as string, { recursive: true });
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);

    const suffix = Date.now();
    clienteToken = await registrar(`e2e_cli_canc_${suffix}`, 'cliente');
    trabajadorToken = await registrar(`e2e_trab_canc_${suffix}`, 'trabajador');
    trabajador2Token = await registrar(`e2e_trab2_canc_${suffix}`, 'trabajador');
    adminToken = await registrar(`e2e_admin_canc_${suffix}`, 'admin');
  });

  afterAll(async () => {
    for (const nombre of creados) fs.rmSync(`${process.env.UPLOADS_DIR}/${nombre}`, { force: true });
    await app.close();
  });

  it('GET /solicitudes/motivos-cancelacion devuelve la lista por rol (no lo captura :id)', async () => {
    const res = await http().get('/solicitudes/motivos-cancelacion').set(auth(clienteToken));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['admin', 'cliente', 'trabajador']);
    expect(res.body.cliente[0]).toEqual({ codigo: 'ya_no_necesito', texto: 'Ya no necesito el servicio' });
    expect((await http().get('/solicitudes/motivos-cancelacion')).status).toBe(401);
  });

  describe('PATCH /solicitudes/:id/cancelar', () => {
    it('400 con motivo ajeno al rol o "otro" sin detalle', async () => {
      const id = await crearSolicitud('Para probar validación de motivo.');
      const cancelar = (body: object) =>
        http().patch(`/solicitudes/${id}/cancelar`).set(auth(clienteToken)).send(body);

      expect((await cancelar({ motivo: 'sin_disponibilidad' })).status).toBe(400);
      expect((await cancelar({ motivo: 'otro' })).status).toBe(400);
      expect((await cancelar({})).status).toBe(400);
    });

    it('publicada sin ofertas: borrado físico, 204 sin cuerpo y sin notificar', async () => {
      const id = await crearSolicitud('Sin ofertas, se borra físicamente.');
      const antes = (await notificaciones(adminToken)).length;

      const res = await http()
        .patch(`/solicitudes/${id}/cancelar`)
        .set(auth(clienteToken))
        .send({ motivo: 'ya_no_necesito' });

      expect(res.status).toBe(204);
      expect(res.body).toEqual({});
      expect(await dataSource.getRepository(Solicitud).findOne({ where: { id }, withDeleted: true })).toBeNull();
      expect((await notificaciones(adminToken)).length).toBe(antes);
    });

    it('publicada con ofertas: soft delete (204), oferta pendiente rechazada, pago en curso a manual, trabajador y admins notificados', async () => {
      const id = await crearSolicitud('Con oferta y pago en curso.');
      const ofertaId = await ofertar(id);
      const pagoId = await crearPago(id, ofertaId, `ref-soft-${unico()}`);

      const res = await http()
        .patch(`/solicitudes/${id}/cancelar`)
        .set(auth(clienteToken))
        .send({ motivo: 'otro', detalle: 'cambié de planes' });

      expect(res.status).toBe(204);
      expect((await http().get(`/solicitudes/${id}`).set(auth(clienteToken))).status).toBe(404);
      const fila = await dataSource
        .getRepository(Solicitud)
        .findOneOrFail({ where: { id }, withDeleted: true });
      expect(fila.deletedAt).toBeTruthy();
      expect(fila).toMatchObject({
        canceladaRol: 'cliente',
        motivoCancelacion: 'otro',
        motivoCancelacionDetalle: 'cambié de planes',
      });
      expect((await dataSource.getRepository(Oferta).findOneOrFail({ where: { id: ofertaId } })).estado).toBe(
        'rechazada',
      );
      expect((await pagoDe(pagoId)).estado).toBe('pendiente_reconciliacion_manual');

      const deTrabajador = await notificaciones(trabajadorToken);
      expect(deTrabajador.find((n) => n.tipo === 'oferta_rechazada_por_cancelacion' && n.solicitudId === id)?.mensaje)
        .toContain('cambié de planes');
      expect((await notificaciones(adminToken)).some((n) => n.tipo === 'solicitud_cancelada_admin' && n.solicitudId === id)).toBe(true);
    });

    it('con pago retenido en ejecucion: queda cancelado (200), pago a manual, oferta aceptada intacta, chat de solo lectura', async () => {
      const { solicitudId, ofertaId, pagoId } = await solicitudPagada('Pagada y luego cancelada por el cliente.');

      const res = await http()
        .patch(`/solicitudes/${solicitudId}/cancelar`)
        .set(auth(clienteToken))
        .send({ motivo: 'trabajador_no_se_presento' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: solicitudId,
        estado: 'cancelado',
        canceladaRol: 'cliente',
        motivoCancelacion: 'trabajador_no_se_presento',
      });
      expect((await pagoDe(pagoId)).estado).toBe('pendiente_reconciliacion_manual');
      expect((await dataSource.getRepository(Oferta).findOneOrFail({ where: { id: ofertaId } })).estado).toBe(
        'aceptada',
      );
      // Sigue visible para las partes.
      const detalle = await http().get(`/solicitudes/${solicitudId}`).set(auth(trabajadorToken));
      expect(detalle.status).toBe(200);
      expect(detalle.body.estado).toBe('cancelado');
      expect(
        (await notificaciones(trabajadorToken)).some((n) => n.tipo === 'solicitud_cancelada' && n.solicitudId === solicitudId),
      ).toBe(true);
      // Chat: lectura sí, envío 409.
      expect((await http().get(`/solicitudes/${solicitudId}/mensajes`).set(auth(clienteToken))).status).toBe(200);
      expect(
        (await http().post(`/solicitudes/${solicitudId}/mensajes`).set(auth(clienteToken)).send({ contenido: 'hola' })).status,
      ).toBe(409);
      // Es de solo lectura: segunda cancelación 409, subir archivos 403, PATCH 409.
      expect(
        (await http().patch(`/solicitudes/${solicitudId}/cancelar`).set(auth(clienteToken)).send({ motivo: 'ya_no_necesito' })).status,
      ).toBe(409);
      expect(
        (
          await http()
            .post('/files')
            .set(auth(trabajadorToken))
            .field('object', 'evidencia-antes')
            .field('objectId', solicitudId)
            .attach('files', PNG, { filename: 'x.png', contentType: 'image/png' })
        ).status,
      ).toBe(403);
    });

    it('un webhook SALE_APPROVED tardío tras cancelar no reactiva nada y avisa a los admins (idempotente)', async () => {
      const id = await crearSolicitud('Cancelada con checkout abierto.');
      const ofertaId = await ofertar(id);
      const ref = `ref-tardio-${unico()}`;
      const pagoId = await crearPago(id, ofertaId, ref);
      await http().patch(`/solicitudes/${id}/cancelar`).set(auth(clienteToken)).send({ motivo: 'ya_no_necesito' });

      const antes = (await notificaciones(adminToken)).filter((n) => n.tipo === 'pago_solicitud_cancelada_admin').length;
      expect((await webhook('SALE_APPROVED', ref)).status).toBe(200);
      expect((await webhook('SALE_APPROVED', ref)).status).toBe(200); // reintento de Bold

      const pago = await pagoDe(pagoId);
      expect(pago.estado).toBe('pendiente_reconciliacion_manual');
      expect(pago.eventoWebhookTrasCancelacion).toBe('SALE_APPROVED');
      const fila = await dataSource.getRepository(Solicitud).findOneOrFail({ where: { id }, withDeleted: true });
      expect(fila.estado).toBe('publicado'); // nunca pasó a ejecucion
      expect(fila.trabajadorAsignado).toBeNull();
      expect((await dataSource.getRepository(Oferta).findOneOrFail({ where: { id: ofertaId } })).estado).toBe('rechazada');
      const avisos = (await notificaciones(adminToken)).filter((n) => n.tipo === 'pago_solicitud_cancelada_admin');
      expect(avisos.length).toBe(antes + 1);
      expect(avisos[0].mensaje).toContain('Bold cobró');
    });

    it('403 al cliente en revision (solo admin) y el admin cancela; 409 en disputa', async () => {
      const { solicitudId } = await solicitudPagada('Entrega en revisión.');
      await dataSource.getRepository(Solicitud).update({ id: solicitudId }, { estado: 'revision' });

      const comoCliente = await http()
        .patch(`/solicitudes/${solicitudId}/cancelar`)
        .set(auth(clienteToken))
        .send({ motivo: 'ya_no_necesito' });
      expect(comoCliente.status).toBe(403);

      const comoAdmin = await http()
        .patch(`/solicitudes/${solicitudId}/cancelar`)
        .set(auth(adminToken))
        .send({ motivo: 'problema_de_pago' });
      expect(comoAdmin.status).toBe(200);
      expect(comoAdmin.body).toMatchObject({ estado: 'cancelado', canceladaRol: 'admin' });
      const deCliente = await notificaciones(clienteToken);
      expect(deCliente.some((n) => n.tipo === 'solicitud_cancelada' && n.solicitudId === solicitudId)).toBe(true);

      const { solicitudId: enDisputa } = await solicitudPagada('Entrega en disputa.');
      await dataSource.getRepository(Solicitud).update({ id: enDisputa }, { estado: 'disputa' });
      for (const token of [clienteToken, adminToken]) {
        expect(
          (await http().patch(`/solicitudes/${enDisputa}/cancelar`).set(auth(token)).send({ motivo: token === adminToken ? 'problema_de_pago' : 'ya_no_necesito' })).status,
        ).toBe(409);
      }
    });

    it('otro cliente recibe 403 y un trabajador también', async () => {
      const id = await crearSolicitud('Ajena.');
      const otro = await registrar(`e2e_cli2_canc_${unico()}`, 'cliente');
      expect(
        (await http().patch(`/solicitudes/${id}/cancelar`).set(auth(otro)).send({ motivo: 'ya_no_necesito' })).status,
      ).toBe(403);
      expect(
        (await http().patch(`/solicitudes/${id}/cancelar`).set(auth(trabajadorToken)).send({ motivo: 'sin_disponibilidad' })).status,
      ).toBe(403);
    });
  });

  describe('DELETE /solicitudes/:id', () => {
    it('409 si la solicitud tiene ofertas; el admin puede borrar una sin ofertas', async () => {
      const conOfertas = await crearSolicitud('DELETE con ofertas.');
      await ofertar(conOfertas);
      expect((await http().delete(`/solicitudes/${conOfertas}`).set(auth(clienteToken))).status).toBe(409);
      expect((await http().delete(`/solicitudes/${conOfertas}`).set(auth(adminToken))).status).toBe(409);

      const sinOfertas = await crearSolicitud('DELETE sin ofertas.');
      expect((await http().delete(`/solicitudes/${sinOfertas}`).set(auth(adminToken))).status).toBe(200);
    });
  });

  describe('PATCH /solicitudes/:id/abandonar', () => {
    it('abandono completo: vuelve a publicado, evidencias conservadas, nueva oferta y nuevo pago', async () => {
      const { solicitudId, ofertaId: ofertaViejaId, pagoId: pagoViejoId } = await solicitudPagada(
        'Trabajo que el trabajador abandona.',
      );
      // El trabajador deja una foto "antes" ligada a la solicitud.
      const subida = await http()
        .post('/files')
        .set(auth(trabajadorToken))
        .field('object', 'evidencia-antes')
        .field('objectId', solicitudId)
        .attach('files', PNG, { filename: 'antes.png', contentType: 'image/png' });
      expect(subida.status).toBe(201);
      creados.push((subida.body.path[0] as string).replace('/uploads/', ''));

      // Solo el trabajador asignado, solo con motivo válido.
      expect(
        (await http().patch(`/solicitudes/${solicitudId}/abandonar`).set(auth(trabajador2Token)).send({ motivo: 'sin_disponibilidad' })).status,
      ).toBe(403);
      expect(
        (await http().patch(`/solicitudes/${solicitudId}/abandonar`).set(auth(trabajadorToken)).send({ motivo: 'ya_no_necesito' })).status,
      ).toBe(400);
      expect(
        (await http().patch(`/solicitudes/${solicitudId}/abandonar`).set(auth(clienteToken)).send({ motivo: 'sin_disponibilidad' })).status,
      ).toBe(403);

      const res = await http()
        .patch(`/solicitudes/${solicitudId}/abandonar`)
        .set(auth(trabajadorToken))
        .send({ motivo: 'motivo_personal' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: solicitudId, estado: 'publicado' });
      expect(res.body.trabajadorAsignado).toBeNull();
      expect(res.body.codigoVerificacion).toBeNull();
      expect(res.body.correccionesCount).toBe(0);

      // Oferta abandonada con su motivo; pago viejo a conciliación manual.
      const ofertaVieja = await dataSource.getRepository(Oferta).findOneOrFail({ where: { id: ofertaViejaId } });
      expect(ofertaVieja).toMatchObject({ estado: 'abandonada', motivoAbandono: 'motivo_personal' });
      expect(ofertaVieja.abandonadaAt).toBeTruthy();
      expect((await pagoDe(pagoViejoId)).estado).toBe('pendiente_reconciliacion_manual');

      // Cliente y admin ven la evidencia como "abandonada-antes"; el trabajador (incluso el que abandonó) y otros no.
      expect(
        (await http().get(`/files?object=evidencia-antes&objectId=${solicitudId}`).set(auth(clienteToken))).body,
      ).toHaveLength(0);
      const evidencia = await http().get(`/files?object=abandonada-antes&objectId=${ofertaViejaId}`).set(auth(clienteToken));
      expect(evidencia.status).toBe(200);
      expect(evidencia.body).toHaveLength(1);
      expect(
        (await http().get(`/files?object=abandonada-antes&objectId=${ofertaViejaId}`).set(auth(adminToken))).status,
      ).toBe(200);
      for (const token of [trabajadorToken, trabajador2Token]) {
        expect(
          (await http().get(`/files?object=abandonada-antes&objectId=${ofertaViejaId}`).set(auth(token))).status,
        ).toBe(403);
      }
      // Nadie puede subir a abandonada-*.
      expect(
        (
          await http()
            .post('/files')
            .set(auth(adminToken))
            .field('object', 'abandonada-antes')
            .field('objectId', ofertaViejaId)
            .attach('files', PNG, { filename: 'z.png', contentType: 'image/png' })
        ).status,
      ).toBe(403);

      // Notificaciones: cliente y admins.
      expect(
        (await notificaciones(clienteToken)).some((n) => n.tipo === 'solicitud_abandonada' && n.solicitudId === solicitudId),
      ).toBe(true);
      expect(
        (await notificaciones(adminToken)).some((n) => n.tipo === 'solicitud_abandonada_admin' && n.solicitudId === solicitudId),
      ).toBe(true);

      // El trabajador que abandonó vuelve a ofertar, y otro trabajador también.
      const ofertaNuevaId = await ofertar(solicitudId, trabajadorToken);
      const ofertaOtroId = await ofertar(solicitudId, trabajador2Token);

      // El cliente ve la abandonada y la marca solo en la nueva oferta del que abandonó.
      const comoCliente = (await http().get(`/ofertas?solicitudId=${solicitudId}`).set(auth(clienteToken))).body;
      expect(comoCliente.find((o: any) => o.id === ofertaViejaId)).toMatchObject({
        estado: 'abandonada',
        motivoAbandono: 'motivo_personal',
      });
      expect(comoCliente.find((o: any) => o.id === ofertaNuevaId).abandonoPrevio).toBe(true);
      expect(comoCliente.find((o: any) => o.id === ofertaOtroId).abandonoPrevio).toBe(false);
      // GET /solicitudes embebe lo mismo, con la misma visibilidad por rol.
      const lista = (await http().get('/solicitudes').set(auth(clienteToken))).body.find((s: any) => s.id === solicitudId);
      expect(lista.ofertas.map((o: any) => o.id)).toContain(ofertaViejaId);
      const listaTrab = (await http().get('/solicitudes').set(auth(trabajador2Token))).body.find((s: any) => s.id === solicitudId);
      expect(listaTrab.ofertas.map((o: any) => o.id)).not.toContain(ofertaViejaId);
      // Los trabajadores no ven abandonadas ni la marca (ni sobre su propia oferta).
      for (const token of [trabajadorToken, trabajador2Token]) {
        const comoTrab = (await http().get(`/ofertas?solicitudId=${solicitudId}`).set(auth(token))).body;
        expect(comoTrab.map((o: any) => o.id)).not.toContain(ofertaViejaId);
        expect(comoTrab.every((o: any) => o.abandonoPrevio === false)).toBe(true);
      }

      // El cliente paga la nueva oferta: nuevo Pago, la abandonada queda intacta.
      const ref = `ref-nuevo-${unico()}`;
      const pagoNuevoId = await crearPago(solicitudId, ofertaNuevaId, ref);
      expect((await webhook('SALE_APPROVED', ref)).status).toBe(200);

      const solicitud = await http().get(`/solicitudes/${solicitudId}`).set(auth(clienteToken));
      expect(solicitud.body).toMatchObject({ estado: 'ejecucion' });
      expect(solicitud.body.trabajadorAsignado).toBe(usuarios['trabajador' + solicitud.body.trabajadorAsignado]);
      // El detalle ya no expone el código; sale solo por su endpoint dedicado.
      expect(solicitud.body).not.toHaveProperty('codigoVerificacion');
      const codigo = await http().get(`/solicitudes/${solicitudId}/codigo-verificacion`).set(auth(clienteToken));
      expect(codigo.body.codigo).toMatch(/^\d{4}$/);
      expect((await pagoDe(pagoNuevoId)).estado).toBe('retenido');
      expect((await pagoDe(pagoViejoId)).estado).toBe('pendiente_reconciliacion_manual');
      const ofertas = dataSource.getRepository(Oferta);
      expect((await ofertas.findOneOrFail({ where: { id: ofertaViejaId } })).estado).toBe('abandonada');
      expect((await ofertas.findOneOrFail({ where: { id: ofertaNuevaId } })).estado).toBe('aceptada');
      expect((await ofertas.findOneOrFail({ where: { id: ofertaOtroId } })).estado).toBe('rechazada');
    });

    it('403 si quien abandona no es el trabajador asignado (solicitud publicada)', async () => {
      const id = await crearSolicitud('Publicada, no hay nada que abandonar.');
      expect(
        (await http().patch(`/solicitudes/${id}/abandonar`).set(auth(trabajadorToken)).send({ motivo: 'sin_disponibilidad' })).status,
      ).toBe(403); // no es el asignado
    });
  });
});
