import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Колонка `translation.field` varchar(64) → varchar(100): для entity='ui'
 * field — dotted-ключ UI-строки (паттерн ≤100 симв., Бэклог №1). SQLite
 * длину не проверяет, но метаданные и prod (postgres) должны совпадать;
 * диалект-агностик по образцу AddRegionEn. Dev (synchronize=true) подхватит
 * через рестарт; prod — эта миграция.
 */
export class WidenTranslationField1798600000000 implements MigrationInterface {
  name = 'WidenTranslationField1798600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.connection.options.type === 'sqlite') {
      // SQLite не умеет ALTER COLUMN — пересоздание таблицы с сохранением данных.
      await queryRunner.query(`
        CREATE TABLE "translation_new" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "entity" varchar(64) NOT NULL,
          "entityId" integer NOT NULL,
          "field" varchar(100) NOT NULL,
          "lang" varchar(8) NOT NULL,
          "value" text NOT NULL,
          "source" varchar(8) NOT NULL DEFAULT 'auto',
          CONSTRAINT "CK_tr_source" CHECK ("source" IN ('auto', 'manual'))
        )
      `);
      await queryRunner.query(`
        INSERT INTO "translation_new" ("id", "entity", "entityId", "field", "lang", "value", "source")
        SELECT "id", "entity", "entityId", "field", "lang", "value", "source" FROM "translation"
      `);
      await queryRunner.query(`DROP TABLE "translation"`);
      await queryRunner.query(`ALTER TABLE "translation_new" RENAME TO "translation"`);
      await queryRunner.query(`
        CREATE UNIQUE INDEX "UQ_translation_entity_field_lang"
        ON "translation" ("entity", "entityId", "field", "lang")
      `);
    } else {
      await queryRunner.query(
        `ALTER TABLE "translation" ALTER COLUMN "field" TYPE character varying(100)`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.connection.options.type === 'sqlite') {
      await queryRunner.query(`
        CREATE TABLE "translation_old" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "entity" varchar(64) NOT NULL,
          "entityId" integer NOT NULL,
          "field" varchar(64) NOT NULL,
          "lang" varchar(8) NOT NULL,
          "value" text NOT NULL,
          "source" varchar(8) NOT NULL DEFAULT 'auto',
          CONSTRAINT "CK_tr_source" CHECK ("source" IN ('auto', 'manual'))
        )
      `);
      await queryRunner.query(`
        INSERT INTO "translation_old" ("id", "entity", "entityId", "field", "lang", "value", "source")
        SELECT "id", "entity", "entityId", "field", "lang", "value", "source" FROM "translation"
      `);
      await queryRunner.query(`DROP TABLE "translation"`);
      await queryRunner.query(`ALTER TABLE "translation_old" RENAME TO "translation"`);
      await queryRunner.query(`
        CREATE UNIQUE INDEX "UQ_translation_entity_field_lang"
        ON "translation" ("entity", "entityId", "field", "lang")
      `);
    } else {
      await queryRunner.query(
        `ALTER TABLE "translation" ALTER COLUMN "field" TYPE character varying(64)`,
      );
    }
  }
}