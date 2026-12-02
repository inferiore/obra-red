import { INestApplication, ValidationPipe } from '@nestjs/common';
import { json, static as serveStatic, urlencoded } from 'express';

// Histórico: este límite se subió a 50mb cuando fotos/evidencias se mandaban
// como base64 directo en el body JSON. Ese patrón se eliminó por completo
// (ver spec 2026-10-27-migrar-evidencias-a-files.md) — todas las fotos ahora
// se suben vía POST /files (multipart) y ya no pasan por este body parser.
// Se deja el límite como margen general de seguridad para otros payloads de
// texto, no por necesidad de fotos.
export const BODY_SIZE_LIMIT = '50mb';

export function configureApp(app: INestApplication): void {
  app.use(json({ limit: BODY_SIZE_LIMIT }));
  app.use(urlencoded({ extended: true, limit: BODY_SIZE_LIMIT }));
  app.use('/uploads', serveStatic('./uploads'));
  app.enableCors();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
}
