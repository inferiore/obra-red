import { MigrationInterface, QueryRunner } from 'typeorm';

// Limpieza one-off (spec 2026-12-22-eliminar-tomar-trabajo): soft-delete de las
// solicitudes que llegaron a 'ejecucion' por el viejo flujo "Tomar trabajo"
// (sin Pago y sin oferta aceptada). Se estampa una marca fija y reconocible en
// deletedAt para que down() restaure solo estas filas, sin re-evaluar criterios.
const MARCA_SOFT_DELETE = '2000-01-01 00:00:00';

export class SoftDeleteSolicitudesTomarTrabajo1797995300000 implements MigrationInterface {
  name = 'SoftDeleteSolicitudesTomarTrabajo1797995300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // createdAt se guarda como 'YYYY-MM-DD HH:MM:SS' (UTC, datetime('now')),
    // el mismo formato que devuelve datetime('now', '-30 minutes').
    await queryRunner.query(
      `UPDATE "solicitudes" SET "deletedAt" = ?
       WHERE "estado" = 'ejecucion'
         AND "deletedAt" IS NULL
         AND "createdAt" < datetime('now', '-30 minutes')
         AND "id" NOT IN (SELECT "solicitudId" FROM "pagos")
         AND "id" NOT IN (SELECT "solicitudId" FROM "ofertas" WHERE "estado" = 'aceptada')`,
      [MARCA_SOFT_DELETE],
    );
    // El driver sqlite de TypeORM no siempre devuelve el conteo en UPDATE:
    // se cuenta directamente por la marca.
    const [{ total }] = await queryRunner.query(
      `SELECT COUNT(*) AS total FROM "solicitudes" WHERE "deletedAt" = ?`,
      [MARCA_SOFT_DELETE],
    );
    console.log(
      `[SoftDeleteSolicitudesTomarTrabajo] solicitudes afectadas: ${total}`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "solicitudes" SET "deletedAt" = NULL WHERE "deletedAt" = ?`,
      [MARCA_SOFT_DELETE],
    );
  }
}
