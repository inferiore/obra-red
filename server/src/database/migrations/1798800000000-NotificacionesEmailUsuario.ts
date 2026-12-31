import { MigrationInterface, QueryRunner } from "typeorm";

// ADD/DROP COLUMN a mano (en vez del rebuild de tabla que genera TypeORM para
// SQLite: su revert hace DROP TABLE y, con FKs activas, el ON DELETE CASCADE
// borra filas hijas). Los usuarios existentes quedan con correos encendidos.
export class NotificacionesEmailUsuario1798800000000 implements MigrationInterface {
    name = 'NotificacionesEmailUsuario1798800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "notificacionesEmail" boolean NOT NULL DEFAULT (1)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "notificacionesEmail"`);
    }

}
