#!/usr/bin/env node
// =============================================================================
// pg-dialect-check.mjs — проверка PG-диалекта (задача 14, п.9 задачи 02).
//
// ЗАПУСК НА СЕРВЕРЕ при первом деплое (выполнить на хосте, внутри backend-
// контейнера — там node + pg + typeorm + dist):
//
//   cd /opt/platecoll/docker
//   SLOT=$(cat .active-slot 2>/dev/null || echo blue)
//   docker compose -p platecoll -f docker-compose.prod.yml \
//     cp ../scripts/pg-dialect-check.mjs "backend-$SLOT":/app/pg-dialect-check.mjs
//   docker compose -p platecoll -f docker-compose.prod.yml \
//     exec -T "backend-$SLOT" node /app/pg-dialect-check.mjs
//
// Что проверяет (на ЧИСТОЙ тестовой БД platecoll_dialect_check, создаётся и
// удаляется скриптом — рабочую БД не трогает):
//   1. migration:run — все миграции TypeORM с нуля на чистой PG;
//   2. jsonb / text[] / numeric / date — чтение-запись round-trip;
//   3. migration:revert — откат миграций.
//
// Exit 0 = все проверки пройдены; !=0 = провал (какая — в выводе).
// Env: DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD (из контейнера),
//      PG_DIALECT_TEST_DB (имя тестовой БД, по умолчанию platecoll_dialect_check).
// =============================================================================
import { Client } from 'pg';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const TEST_DB = process.env.PG_DIALECT_TEST_DB || 'platecoll_dialect_check';
if (!/^[a-z0-9_]+$/.test(TEST_DB)) {
  console.error('✗ Некорректное имя тестовой БД (PG_DIALECT_TEST_DB): ' + TEST_DB);
  process.exit(1);
}

// Параметры подключения — из env контейнера (DB_*).
const conn = {
  host: process.env.DB_HOST || 'postgres',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD || '',
};

// Путь к data-source: внутри backend-контейнера (WORKDIR /app, dist скопирован).
const DS_PATH = process.env.PG_DIALECT_DS || 'apps/backend/dist/data-source.js';

function fail(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}
function ok(msg) {
  console.log('✓ ' + msg);
}

// --- 0. Чистая тестовая БД (создать; подчистить остатки прошлых прогонов) ---
const admin = new Client({ ...conn, database: 'postgres' });
try {
  await admin.connect();
} catch (e) {
  fail('Не удалось подключиться к PG (БД postgres): ' + e.message);
}
await admin
  .query(`DROP DATABASE IF EXISTS ${TEST_DB}`)
  .catch(async () => {
    // БД существует с активными соединениями — сбросить и повторить
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${TEST_DB}'`,
    );
    await admin.query(`DROP DATABASE ${TEST_DB}`);
  });
await admin.query(`CREATE DATABASE ${TEST_DB}`);
await admin.end();
ok(`Тестовая БД ${TEST_DB} создана (чистая)`);

// --- 1. migration:run на чистой PG ---
const run = spawnSync(
  'npx',
  ['typeorm', 'migration:run', '-d', DS_PATH],
  {
    env: { ...process.env, DB_DATABASE: TEST_DB },
    stdio: 'inherit',
    cwd: '/app',
  },
);
if (run.status !== 0) fail('migration:run провалился на чистой PG');
ok('migration:run — все миграции накатаны с нуля');

// --- 2. jsonb / text[] / numeric / date: чтение-запись round-trip ---
const client = new Client({ ...conn, database: TEST_DB });
try {
  await client.connect();
} catch (e) {
  fail('Не удалось подключиться к тестовой БД: ' + e.message);
}

await client.query(`
  CREATE TABLE dialect_check (
    id serial PRIMARY KEY,
    data jsonb,
    tags text[],
    price numeric(12,2),
    created_at timestamptz,
    d date
  )
`);

const now = new Date();
const data = { nested: { arr: [1, 2, 3] }, flag: true, ru: ' platecoll ' };
// numeric — строкой (точная передача без float-потерь); pg сам приведёт к numeric.
await client.query(
  'INSERT INTO dialect_check (data, tags, price, created_at, d) VALUES ($1, $2, $3, $4, $5)',
  [JSON.stringify(data), ['red', 'green'], '1234.56', now, '2026-12-27'],
);

const sel = await client.query(
  'SELECT data, tags, price, created_at, d FROM dialect_check',
);
if (sel.rowCount !== 1) fail('Ожидалась 1 строка, получено: ' + sel.rowCount);
const row = sel.rows[0];

// jsonb: объект с вложенностью (pg парсит jsonb в JS-объект)
if (
  typeof row.data !== 'object' ||
  row.data === null ||
  !Array.isArray(row.data.nested?.arr) ||
  row.data.nested.arr[2] !== 3 ||
  row.data.flag !== true
) {
  fail('jsonb round-trip провален: ' + JSON.stringify(row.data));
}
ok('jsonb: вложенный объект round-trip OK');

// text[]: массив строк (pg сериализует JS-массив в ARRAY)
if (!Array.isArray(row.tags) || row.tags.length !== 2 || row.tags[1] !== 'green') {
  fail('text[] round-trip провален: ' + JSON.stringify(row.tags));
}
ok('text[]: массив round-trip OK');

// numeric(12,2): pg возвращает numeric строкой (без float-потерь)
if (parseFloat(row.price) !== 1234.56) {
  fail('numeric round-trip провален: ' + String(row.price));
}
ok('numeric(12,2): точное значение round-trip OK');

// timestamptz: Date-объект, часовой пояс сохранён
if (!(row.created_at instanceof Date) || Math.abs(row.created_at.getTime() - now.getTime()) > 5000) {
  fail('timestamptz round-trip провален: ' + String(row.created_at));
}
ok('timestamptz: Date round-trip OK');

// date: строка или Date — оба варианта pg acceptable; сверяем календарную дату
const dStr =
  row.d instanceof Date ? row.d.toISOString().slice(0, 10) : String(row.d).slice(0, 10);
if (dStr !== '2026-12-27') fail('date round-trip провален: ' + String(row.d));
ok('date: календарная дата round-trip OK');

await client.end();

// --- 3. migration:revert (откат) ---
const rev = spawnSync(
  'npx',
  ['typeorm', 'migration:revert', '-d', DS_PATH],
  {
    env: { ...process.env, DB_DATABASE: TEST_DB },
    stdio: 'inherit',
    cwd: '/app',
  },
);
if (rev.status !== 0) fail('migration:revert провалился');
ok('migration:revert — откат выполнен');

// --- Подчистка тестовой БД ---
const admin2 = new Client({ ...conn, database: 'postgres' });
await admin2.connect();
await admin2.query(
  `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${TEST_DB}'`,
);
await admin2.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
await admin2.end();
ok(`Тестовая БД ${TEST_DB} удалена`);

console.log('\n✅ Все проверки PG-диалекта пройдены (migration:run/revert + jsonb/text[]/numeric/date).');