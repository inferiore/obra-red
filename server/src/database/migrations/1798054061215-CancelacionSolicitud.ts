import { MigrationInterface, QueryRunner } from "typeorm";

// Solo agrega columnas nullable (ADD COLUMN) en vez del rebuild de tablas que
// genera TypeORM para SQLite: el rebuild de `solicitudes` hace DROP TABLE y,
// con FKs activas (revert no las desactiva), el ON DELETE CASCADE borraba las
// ofertas. ADD/DROP COLUMN deja los datos intactos en up y en down.
export class CancelacionSolicitud1798054061215 implements MigrationInterface {
    name = 'CancelacionSolicitud1798054061215'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "solicitudes" ADD COLUMN "canceladaPor" varchar`);
        await queryRunner.query(`ALTER TABLE "solicitudes" ADD COLUMN "canceladaRol" varchar`);
        await queryRunner.query(`ALTER TABLE "solicitudes" ADD COLUMN "canceladaAt" datetime`);
        await queryRunner.query(`ALTER TABLE "solicitudes" ADD COLUMN "motivoCancelacion" varchar`);
        await queryRunner.query(`ALTER TABLE "solicitudes" ADD COLUMN "motivoCancelacionDetalle" text`);
        await queryRunner.query(`ALTER TABLE "ofertas" ADD COLUMN "motivoAbandono" varchar`);
        await queryRunner.query(`ALTER TABLE "ofertas" ADD COLUMN "motivoAbandonoDetalle" text`);
        await queryRunner.query(`ALTER TABLE "ofertas" ADD COLUMN "abandonadaAt" datetime`);
        await queryRunner.query(`ALTER TABLE "ofertas" ADD COLUMN "evidenciaNota" text`);
        await queryRunner.query(`ALTER TABLE "pagos" ADD COLUMN "eventoWebhookTrasCancelacion" varchar`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "pagos" DROP COLUMN "eventoWebhookTrasCancelacion"`);
        await queryRunner.query(`ALTER TABLE "ofertas" DROP COLUMN "evidenciaNota"`);
        await queryRunner.query(`ALTER TABLE "ofertas" DROP COLUMN "abandonadaAt"`);
        await queryRunner.query(`ALTER TABLE "ofertas" DROP COLUMN "motivoAbandonoDetalle"`);
        await queryRunner.query(`ALTER TABLE "ofertas" DROP COLUMN "motivoAbandono"`);
        await queryRunner.query(`ALTER TABLE "solicitudes" DROP COLUMN "motivoCancelacionDetalle"`);
        await queryRunner.query(`ALTER TABLE "solicitudes" DROP COLUMN "motivoCancelacion"`);
        await queryRunner.query(`ALTER TABLE "solicitudes" DROP COLUMN "canceladaAt"`);
        await queryRunner.query(`ALTER TABLE "solicitudes" DROP COLUMN "canceladaRol"`);
        await queryRunner.query(`ALTER TABLE "solicitudes" DROP COLUMN "canceladaPor"`);
    }

}
