import { mkdirSync } from 'fs';
import { networkInterfaces, tmpdir } from 'os';
import { join } from 'path';

// Cada worker de Jest usa su propio directorio de uploads: varias suites
// suben archivos en paralelo y los tests comparan el contenido del directorio.
const workerId = process.env.JEST_WORKER_ID ?? '0';
process.env.UPLOADS_DIR = join(tmpdir(), 'obrared-e2e-uploads', `${process.pid}-w${workerId}`);
mkdirSync(process.env.UPLOADS_DIR, { recursive: true });
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';
process.env.BOLD_IDENTITY_KEY = 'test-bold-identity-key';
process.env.BOLD_SECRET_KEY = 'test-bold-secret-key';
process.env.BOLD_BOTON_IDENTITY_KEY = 'test-bold-boton-identity-key';
process.env.BOLD_BOTON_SECRET_KEY = 'test-bold-boton-secret-key';
process.env.FEATURE_BOTON_PAGOS = 'true';

// supertest hace `app.listen(0)` por cada request (Node escucha en el comodín
// `::`) y luego se conecta a 127.0.0.1:<puerto>. En macOS otro proceso de la
// máquina puede estar escuchando en 127.0.0.1 con ese mismo puerto efímero (un
// bind a una IP concreta convive con el comodín y gana al conectar): la
// petición le llega a ese proceso y responde un 404 ajeno ("not found", sin
// x-powered-by), lo que se veía como tests intermitentes. Se reescribe el
// destino a ::1, que el servidor dual-stack también atiende y donde ese
// proceso no escucha. Solo si la máquina tiene loopback IPv6.
const tieneLoopbackIPv6 = Object.values(networkInterfaces()).some((ifs) =>
  ifs?.some((i) => i.family === 'IPv6' && i.address === '::1'),
);
const marca = Symbol.for('obrared.e2e.loopback');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const httpAny = require('http');
if (tieneLoopbackIPv6 && !httpAny[marca]) {
  httpAny[marca] = true;
  const reescribir = (opts: any): any => {
    if (opts && typeof opts === 'object' && !(opts instanceof URL)) {
      for (const k of ['host', 'hostname']) {
        if (opts[k] === '127.0.0.1') opts = { ...opts, [k]: '::1' };
      }
    }
    return opts;
  };
  const request = httpAny.request;
  httpAny.request = (opts: any, ...rest: any[]) => request(reescribir(opts), ...rest);
}
