import { MigrationInterface, QueryRunner } from "typeorm";

// Tabla nueva e independiente (sin FKs): bitácora de los POST recibidos en el
// webhook de Bold. No toca tablas existentes, así que up/down no arriesgan datos.
export class BoldEventos1798900000000 implements MigrationInterface {
    name = 'BoldEventos1798900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "bold_eventos" ("id" varchar PRIMARY KEY NOT NULL, "recibidoEn" datetime NOT NULL DEFAULT (datetime('now')), "tipo" varchar, "paymentId" varchar, "referencia" varchar, "firmaValida" boolean NOT NULL DEFAULT (0), "resultado" varchar NOT NULL DEFAULT ('recibido'), "pagoId" varchar, "firma" varchar, "cuerpo" text NOT NULL, "error" text)`);
        await queryRunner.query(`CREATE INDEX "IDX_ab7c1265d481902f1f9f1137d3" ON "bold_eventos" ("recibidoEn") `);
        await queryRunner.query(`CREATE INDEX "IDX_19781b02f5fa859782e96123a7" ON "bold_eventos" ("referencia") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_19781b02f5fa859782e96123a7"`);
        await queryRunner.query(`DROP INDEX "IDX_ab7c1265d481902f1f9f1137d3"`);
        await queryRunner.query(`DROP TABLE "bold_eventos"`);
    }

}
