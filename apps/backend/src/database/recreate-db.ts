import '../env';
import { DataSource } from 'typeorm';
import { ENTITIES } from './entities';

/**
 * db:recreate — prod-prep утилита: дроп схемы + накат миграций с нуля.
 *
 * Отказывает на дефолтном dev-SQLite (./data/database.sqlite),
 * чтобы случайно не удалить локальную dev-БД.
 * Работает только через явные DB_* env-переменные (как в референсе).
 */

const dbType = process.env.DB_TYPE || 'sqlite';
const sqlitePath = process.env.DB_SQLITE_PATH || './data/database.sqlite';

/**
 * Guard db:recreate: true, если подключение указывает на дефолтный dev-SQLite
 * (./data/database.sqlite) — единственный кейс, при котором recreate запрещён.
 * Чистая функция без побочных эффектов (юнит-тесты: test/units/recreate-guard.spec.ts).
 */
export function isDefaultDevSqlite(dbType: string, sqlitePath: string): boolean {
  return dbType === 'sqlite' && sqlitePath === './data/database.sqlite';
}

const dataSource = new DataSource(
  dbType === 'postgres'
    ? {
        type: 'postgres' as const,
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        username: process.env.DB_USERNAME || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        database: process.env.DB_DATABASE || 'vibe_setup_ui',
        entities: ENTITIES,
        synchronize: false,
        migrationsRun: false,
        migrations: [__dirname + '/../migrations/*.{ts,js}'],
        logging: process.env.DB_LOGGING === 'true',
      }
    : {
        type: 'sqlite' as const,
        database: sqlitePath,
        entities: ENTITIES,
        synchronize: false,
        migrationsRun: false,
        migrations: [__dirname + '/../migrations/*.{ts,js}'],
        logging: process.env.DB_LOGGING === 'true',
      },
);

async function recreateDatabase() {
  await dataSource.initialize();
  console.log('Connected to database.');

  // Дроп ВСЕХ таблиц (+ таблица миграций) — иначе на существующей БД runMigrations
  // пропустит применённые и схема останется неполной (находка дуальной проверки 2026-12-26).
  const tablesRes = await dataSource.query(
    dbType === 'postgres'
      ? "SELECT tablename FROM pg_tables WHERE schemaname='public'"
      : "SELECT name AS tablename FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  );
  const names: string[] = tablesRes.map((r: { tablename?: string; name?: string }) => r.tablename ?? r.name ?? '');
  // Дроп через QueryRunner ORM — без сырого SQL (Cascade:true => DROP ... CASCADE на PG).
  const q = dataSource.createQueryRunner();
  for (const t of names) {
    if (!t) continue;
    await q.dropTable(t, true);
  }
  await q.release();
  console.log(`Schema dropped (${names.length} tables).`);

  // Накат миграций с нуля
  const migrations = await dataSource.runMigrations();
  console.log(`Applied ${migrations.length} migration(s):`);
  for (const m of migrations) {
    console.log(`  - ${m.name}`);
  }

  await dataSource.destroy();
  console.log('Database recreate complete.');
  process.exit(0);
}

// CLI-точка входа: guard и сам recreate выполняются только при прямом запуске
// скрипта (ts-node src/database/recreate-db.ts). При импорте модуля (unit-тесты,
// который тянет только чистый isDefaultDevSqlite) побочных эффектов нет.
if (require.main === module) {
  // Guard: отказ на дефолтном dev-SQLite
  if (isDefaultDevSqlite(dbType, sqlitePath)) {
    console.error(
      '❌ db:recreate отказано: дефолтный dev-SQLite (./data/database.sqlite).\n' +
        'Укажите DB_SQLITE_PATH (или DB_TYPE=postgres) явно для recreate.',
    );
    process.exit(1);
  }

  recreateDatabase().catch((err) => {
    console.error('Failed to recreate database:', err);
    process.exit(1);
  });
}