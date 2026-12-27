import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Фича «сброс пароля админом + принудительная смена»: расширение `user` —
 * tokenVersion (версия выданных JWT; расхождение с payload → 401) и
 * mustChangePassword (флаг принудительной смены после входа).
 * Диалект-агностик (развилка по образцу AddFileEntity — литеральный SQL на
 * каждый диалект, без интерполяции): prod DB_SYNCHRONIZE=false — миграции.
 */
export class AddUserPasswordFlow1787760000000 implements MigrationInterface {
  name = 'AddUserPasswordFlow1787760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';
    if (isSqlite) {
      await queryRunner.query(
        `ALTER TABLE "user" ADD COLUMN "tokenVersion" integer NOT NULL DEFAULT (0)`,
      );
      await queryRunner.query(
        `ALTER TABLE "user" ADD COLUMN "mustChangePassword" boolean NOT NULL DEFAULT (0)`,
      );
    } else {
      await queryRunner.query(
        `ALTER TABLE "user" ADD COLUMN "tokenVersion" integer NOT NULL DEFAULT 0`,
      );
      await queryRunner.query(
        `ALTER TABLE "user" ADD COLUMN "mustChangePassword" boolean NOT NULL DEFAULT false`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "mustChangePassword"`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "tokenVersion"`);
  }
}