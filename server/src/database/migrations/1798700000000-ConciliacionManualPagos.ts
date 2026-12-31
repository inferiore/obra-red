import { MigrationInterface, QueryRunner } from "typeorm";

// Solo ADD/DROP COLUMN (todas nullable) en vez del rebuild de tabla que genera
// TypeORM para SQLite: su revert hace DROP TABLE y, con FKs activas, el ON
// DELETE CASCADE borra filas hijas. El nuevo estado `conciliado` es un valor
// de la columna varchar `estado`, no requiere cambio de esquema.
export class ConciliacionManualPagos1798700000000 implements MigrationInterface {
    name = 'ConciliacionManualPagos1798700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "origenConciliacion" varchar`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "estadoAntesConciliacion" varchar`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "conciliadoPor" varchar`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "conciliadoEn" datetime`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "resultadoConciliacion" varchar`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "montoDevueltoCliente" integer`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "montoPagadoTrabajador" integer`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "montoRetenidoObraRed" integer`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "referenciaConciliacion" varchar`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "notaConciliacion" text`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "notaConciliacion"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "referenciaConciliacion"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "montoRetenidoObraRed"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "montoPagadoTrabajador"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "montoDevueltoCliente"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "resultadoConciliacion"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "conciliadoEn"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "conciliadoPor"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "estadoAntesConciliacion"`);
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "origenConciliacion"`);
    }

}
