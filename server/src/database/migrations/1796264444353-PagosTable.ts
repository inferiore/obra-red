import { MigrationInterface, QueryRunner } from "typeorm";

export class PagosTable1796264444353 implements MigrationInterface {
    name = 'PagosTable1796264444353'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "pagos" ("id" varchar PRIMARY KEY NOT NULL, "solicitudId" varchar NOT NULL, "ofertaId" varchar NOT NULL, "monto" integer NOT NULL, "estado" varchar NOT NULL DEFAULT ('pendiente'), "boldPaymentIntentId" varchar, "boldReferenceId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "pagos"`);
    }

}
