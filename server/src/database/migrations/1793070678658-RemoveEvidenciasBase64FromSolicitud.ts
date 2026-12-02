import { MigrationInterface, QueryRunner } from "typeorm";

export class RemoveEvidenciasBase64FromSolicitud1793070678658 implements MigrationInterface {
    name = 'RemoveEvidenciasBase64FromSolicitud1793070678658'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "temporary_solicitudes" ("id" varchar PRIMARY KEY NOT NULL, "clienteUsername" varchar NOT NULL, "clienteNombre" varchar NOT NULL, "tipo" varchar NOT NULL, "descripcion" text NOT NULL, "presupuesto" integer NOT NULL, "ubicacion" varchar NOT NULL, "estado" varchar NOT NULL DEFAULT ('borrador'), "trabajadorAsignado" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "evidenciaNota" text, "correcciones" text NOT NULL DEFAULT ('[]'), "correccionesCount" integer NOT NULL DEFAULT (0), "resolucionDisputa" varchar, "codigoVerificacion" varchar)`);
        await queryRunner.query(`INSERT INTO "temporary_solicitudes"("id", "clienteUsername", "clienteNombre", "tipo", "descripcion", "presupuesto", "ubicacion", "estado", "trabajadorAsignado", "createdAt", "evidenciaNota", "correcciones", "correccionesCount", "resolucionDisputa", "codigoVerificacion") SELECT "id", "clienteUsername", "clienteNombre", "tipo", "descripcion", "presupuesto", "ubicacion", "estado", "trabajadorAsignado", "createdAt", "evidenciaNota", "correcciones", "correccionesCount", "resolucionDisputa", "codigoVerificacion" FROM "solicitudes"`);
        await queryRunner.query(`DROP TABLE "solicitudes"`);
        await queryRunner.query(`ALTER TABLE "temporary_solicitudes" RENAME TO "solicitudes"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "solicitudes" RENAME TO "temporary_solicitudes"`);
        await queryRunner.query(`CREATE TABLE "solicitudes" ("id" varchar PRIMARY KEY NOT NULL, "clienteUsername" varchar NOT NULL, "clienteNombre" varchar NOT NULL, "tipo" varchar NOT NULL, "descripcion" text NOT NULL, "presupuesto" integer NOT NULL, "ubicacion" varchar NOT NULL, "fotos" text NOT NULL DEFAULT ('[]'), "estado" varchar NOT NULL DEFAULT ('borrador'), "trabajadorAsignado" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "evidenciaAntes" text NOT NULL DEFAULT ('[]'), "evidenciaDurante" text NOT NULL DEFAULT ('[]'), "evidenciaDespues" text NOT NULL DEFAULT ('[]'), "evidenciaNota" text, "correcciones" text NOT NULL DEFAULT ('[]'), "correccionesCount" integer NOT NULL DEFAULT (0), "evidenciaDisputa" text NOT NULL DEFAULT ('[]'), "resolucionDisputa" varchar, "codigoVerificacion" varchar)`);
        await queryRunner.query(`INSERT INTO "solicitudes"("id", "clienteUsername", "clienteNombre", "tipo", "descripcion", "presupuesto", "ubicacion", "estado", "trabajadorAsignado", "createdAt", "evidenciaNota", "correcciones", "correccionesCount", "resolucionDisputa", "codigoVerificacion") SELECT "id", "clienteUsername", "clienteNombre", "tipo", "descripcion", "presupuesto", "ubicacion", "estado", "trabajadorAsignado", "createdAt", "evidenciaNota", "correcciones", "correccionesCount", "resolucionDisputa", "codigoVerificacion" FROM "temporary_solicitudes"`);
        await queryRunner.query(`DROP TABLE "temporary_solicitudes"`);
    }

}
