import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Таблица `task_backlog` — бэклог задач админки (title ≤2000, статус
 * open|done с CHECK, новые записи первыми по createdAt DESC). Dev
 * DB_SYNCHRONIZE=true создаёт таблицу автоматически; prod (synchronize=false)
 * — эта миграция. Диалект-агностик (развилка по образцу AddFileEntity:
 * postgres SERIAL/TIMESTAMP/now(), sqlite AUTOINCREMENT/datetime/CURRENT_TIMESTAMP).
 */
export class AddTaskBacklog1798469100000 implements MigrationInterface {
  name = 'AddTaskBacklog1798469100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';

    if (isSqlite) {
      await queryRunner.query(`
        CREATE TABLE "task_backlog" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "title" varchar(2000) NOT NULL,
          "status" varchar(16) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'done')),
          "createdAt" datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
    } else {
      await queryRunner.query(`
        CREATE TABLE "task_backlog" (
          "id" SERIAL NOT NULL,
          "title" character varying(2000) NOT NULL,
          "status" character varying(16) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'done')),
          "createdAt" TIMESTAMP NOT NULL DEFAULT now()
        )
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('task_backlog');
  }
}