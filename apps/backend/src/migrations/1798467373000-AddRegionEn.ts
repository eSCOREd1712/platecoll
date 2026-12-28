import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Колонка `plate_type.regionEn` — английское имя региона (парная локаль
 * `region`; решение 2026-12-28 — группировка племенных регионов и EN-локали
 * каталога). Dev DB_SYNCHRONIZE=true добавляет колонку автоматически;
 * prod (synchronize=false) — эта миграция. Диалект-агностик (развилка по
 * образцу AddUserPasswordFlow — литеральный SQL на каждый диалект).
 */
export class AddRegionEn1798467373000 implements MigrationInterface {
  name = 'AddRegionEn1798467373000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';
    if (isSqlite) {
      await queryRunner.query(
        `ALTER TABLE "plate_type" ADD COLUMN "regionEn" varchar(128) NULL`,
      );
    } else {
      await queryRunner.query(
        `ALTER TABLE "plate_type" ADD COLUMN "regionEn" character varying(128) NULL`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "plate_type" DROP COLUMN "regionEn"`);
  }
}