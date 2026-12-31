import { INestApplication, ValidationPipe } from '@nestjs/common';
import { uploadsDir } from './files/uploads-dir';
import { json, static as serveStatic, urlencoded, Request } from 'express';

// Histórico: este límite se subió a 50mb cuando fotos/evidencias se mandaban
// como base64 directo en el body JSON. Ese patrón se eliminó por completo
// (ver spec 2026-10-27-migrar-evidencias-a-files.md) — todas las fotos ahora
// se suben vía POST /files (multipart) y ya no pasan por este body parser.
// Se deja el límite como margen general de seguridad para otros payloads de
// texto, no por necesidad de fotos.
export const BODY_SIZE_LIMIT = '50mb';

export function configureApp(app: INestApplication): void {
  app.use(
    json({
      limit: BODY_SIZE_LIMIT,
      // Captura el body crudo antes de que el parser JSON lo consuma — lo
      // necesita el webhook de Bold (POST /pagos/webhook) para verificar la
      // firma HMAC, que se calcula sobre el buffer exacto que Bold envió.
      verify: (req: Request, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: BODY_SIZE_LIMIT }));
  app.use('/uploads', serveStatic(uploadsDir()));
  app.enableCors();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
}
