import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Автонумерация бэклога: колонка `task_backlog.num` (уникальная).
 *
 * num — стабильный человеческий идентификатор записи («B-12»): назначается
 * сервисом при создании как MAX(num)+1 и НИКОГДА не переиспользуется после
 * удаления. Существующим записям номер присваивается бэкфиллом по возрастанию
 * id (порядок создания). Диалект-агностик по образцу AddTaskBacklog:
 * sqlite не умеет ALTER SET NOT NULL — колонка остаётся nullable на уровне БД,
 * NOT NULL гарантирован сервисом (всегда пишет num).
 */
export class AddTaskBacklogNum1798500000000 implements MigrationInterface {
  name = 'AddTaskBacklogNum1798500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';

    await queryRunner.query('ALTER TABLE "task_backlog" ADD COLUMN "num" integer');
    // Бэкфилл по возрастанию id = хронологии создания.
    if (isSqlite) {
      await queryRunner.query(
        'UPDATE "task_backlog" SET "num" = (SELECT COUNT(*) FROM "task_backlog" t2 WHERE t2.id <= "task_backlog".id)',
      );
    } else {
      await queryRunner.query(
        'UPDATE "task_backlog" SET "num" = t.rn FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn FROM "task_backlog") t WHERE "task_backlog".id = t.id',
      );
      await queryRunner.query('ALTER TABLE "task_backlog" ALTER COLUMN "num" SET NOT NULL');
    }
    await queryRunner.query('CREATE UNIQUE INDEX "IDX_task_backlog_num" ON "task_backlog" ("num")');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_task_backlog_num"');
    if (isSqlite) {
      // sqlite не умеет DROP COLUMN в старых версиях — оставляем колонку пустой
      // в down-ветке только для новых движков; для честности пробуем классику.
      await queryRunner.query('ALTER TABLE "task_backlog" DROP COLUMN "num"').catch(() => undefined);
    } else {
      await queryRunner.query('ALTER TABLE "task_backlog" DROP COLUMN "num"');
    }
  }
}
