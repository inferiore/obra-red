import { MigrationInterface, QueryRunner } from "typeorm";

export class TarifaServicio1797995984689 implements MigrationInterface {
    name = 'TarifaServicio1797995984689'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "temporary_ofertas" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "trabajadorUsername" varchar NOT NULL, "precio" integer NOT NULL, "tiempoEstimadoDias" integer, "mensaje" text NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "fechaInicio" date, "tarifaServicioPorcentaje" real NOT NULL DEFAULT (0), CONSTRAINT "FK_b89436df81ede6ef4c99e3b3557" FOREIGN KEY ("solicitudId") REFERENCES "solicitudes" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_ofertas"("id", "solicitudId", "trabajadorUsername", "precio", "tiempoEstimadoDias", "mensaje", "estado", "createdAt", "fechaInicio") SELECT "id", "solicitudId", "trabajadorUsername", "precio", "tiempoEstimadoDias", "mensaje", "estado", "createdAt", "fechaInicio" FROM "ofertas"`);
        await queryRunner.query(`DROP TABLE "ofertas"`);
        await queryRunner.query(`ALTER TABLE "temporary_ofertas" RENAME TO "ofertas"`);
        await queryRunner.query(`CREATE TABLE "temporary_pagos" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "ofertaId" varchar NOT NULL, "monto" integer NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "boldPaymentIntentId" varchar, "boldReferenceId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "metodo" varchar NOT NULL DEFAULT ('api_pagos_en_linea'), "ordenId" varchar, "resueltoManualmentePor" varchar, "resueltoManualmenteEn" datetime, "resolucionManual" varchar, "conflictoWebhook" varchar, "montoBase" integer NOT NULL DEFAULT (0), "tarifaServicio" integer NOT NULL DEFAULT (0))`);
        await queryRunner.query(`INSERT INTO "temporary_pagos"("id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId", "resueltoManualmentePor", "resueltoManualmenteEn", "resolucionManual", "conflictoWebhook") SELECT "id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId", "resueltoManualmentePor", "resueltoManualmenteEn", "resolucionManual", "conflictoWebhook" FROM "pagos"`);
        await queryRunner.query(`DROP TABLE "pagos"`);
        await queryRunner.query(`ALTER TABLE "temporary_pagos" RENAME TO "pagos"`);
        // Backfill: los pagos existentes no tuvieron tarifa (monto es el precio base).
        // Las ofertas existentes quedan en 0 por el DEFAULT de la columna.
        await queryRunner.query(`UPDATE "pagos" SET "montoBase" = "monto", "tarifaServicio" = 0`);
        await queryRunner.query(`UPDATE "ofertas" SET "tarifaServicioPorcentaje" = 0`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "pagos" RENAME TO "temporary_pagos"`);
        await queryRunner.query(`CREATE TABLE "pagos" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "ofertaId" varchar NOT NULL, "monto" integer NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "boldPaymentIntentId" varchar, "boldReferenceId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "metodo" varchar NOT NULL DEFAULT ('api_pagos_en_linea'), "ordenId" varchar, "resueltoManualmentePor" varchar, "resueltoManualmenteEn" datetime, "resolucionManual" varchar, "conflictoWebhook" varchar)`);
        await queryRunner.query(`INSERT INTO "pagos"("id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId", "resueltoManualmentePor", "resueltoManualmenteEn", "resolucionManual", "conflictoWebhook") SELECT "id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId", "resueltoManualmentePor", "resueltoManualmenteEn", "resolucionManual", "conflictoWebhook" FROM "temporary_pagos"`);
        await queryRunner.query(`DROP TABLE "temporary_pagos"`);
        await queryRunner.query(`ALTER TABLE "ofertas" RENAME TO "temporary_ofertas"`);
        await queryRunner.query(`CREATE TABLE "ofertas" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "trabajadorUsername" varchar NOT NULL, "precio" integer NOT NULL, "tiempoEstimadoDias" integer, "mensaje" text NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "fechaInicio" date, CONSTRAINT "FK_b89436df81ede6ef4c99e3b3557" FOREIGN KEY ("solicitudId") REFERENCES "solicitudes" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "ofertas"("id", "solicitudId", "trabajadorUsername", "precio", "tiempoEstimadoDias", "mensaje", "estado", "createdAt", "fechaInicio") SELECT "id", "solicitudId", "trabajadorUsername", "precio", "tiempoEstimadoDias", "mensaje", "estado", "createdAt", "fechaInicio" FROM "temporary_ofertas"`);
        await queryRunner.query(`DROP TABLE "temporary_ofertas"`);
    }

}
