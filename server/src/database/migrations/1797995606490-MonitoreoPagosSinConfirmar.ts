import { MigrationInterface, QueryRunner } from "typeorm";

export class MonitoreoPagosSinConfirmar1797995606490 implements MigrationInterface {
    name = 'MonitoreoPagosSinConfirmar1797995606490'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "temporary_pagos" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "ofertaId" varchar NOT NULL, "monto" integer NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "boldPaymentIntentId" varchar, "boldReferenceId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "metodo" varchar NOT NULL DEFAULT ('api_pagos_en_linea'), "ordenId" varchar, "resueltoManualmentePor" varchar, "resueltoManualmenteEn" datetime, "resolucionManual" varchar, "conflictoWebhook" varchar)`);
        await queryRunner.query(`INSERT INTO "temporary_pagos"("id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId") SELECT "id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId" FROM "pagos"`);
        await queryRunner.query(`DROP TABLE "pagos"`);
        await queryRunner.query(`ALTER TABLE "temporary_pagos" RENAME TO "pagos"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "pagos" RENAME TO "temporary_pagos"`);
        await queryRunner.query(`CREATE TABLE "pagos" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "ofertaId" varchar NOT NULL, "monto" integer NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "boldPaymentIntentId" varchar, "boldReferenceId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "metodo" varchar NOT NULL DEFAULT ('api_pagos_en_linea'), "ordenId" varchar)`);
        await queryRunner.query(`INSERT INTO "pagos"("id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId") SELECT "id", "solicitudId", "ofertaId", "monto", "estado", "boldPaymentIntentId", "boldReferenceId", "createdAt", "updatedAt", "metodo", "ordenId" FROM "temporary_pagos"`);
        await queryRunner.query(`DROP TABLE "temporary_pagos"`);
    }

}
