#!/usr/bin/env node
/**
 * Перенос каталога (страны, типы, переводы, периоды и т.д.)
 * из локальной SQLite на сервер PostgreSQL.
 *
 * Запуск: node scripts/migrate-catalog.mjs
 * Вывод: tmp/migrate-catalog.sql — скрипт для psql на сервере.
 *
 * Переносит: country_group, country_group_member, country, plate_type,
 * plate_type_attribute_def, period, type_category, translation, app_setting,
 * import_job, import_source.
 */
import sqlite3 from 'sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const OUT_PATH = path.join(ROOT, 'tmp', 'migrate-catalog.sql');

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, err => err ? reject(err) : resolve(db));
  });
}
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));

function bool(val) {
  return val ? 'true' : 'false';
}

async function main() {
  const db = await openDb();
  const sql = [];

  sql.push('SET session_replication_role = replica;');
  sql.push('');

  // Таблицы в порядке FK-зависимостей
  const TABLES = [
    { name: 'country_group', orderBy: 'id' },
    { name: 'country_group_member', orderBy: 'groupId' },
    { name: 'country', orderBy: 'id' },
    { name: 'type_category', orderBy: 'id' },
    { name: 'period', orderBy: 'id' },
    { name: 'plate_type', orderBy: 'id' },
    { name: 'plate_type_attribute_def', orderBy: 'id' },
    { name: 'translation', orderBy: 'id' },
    { name: 'app_setting', orderBy: 'key' },
    { name: 'import_source', orderBy: 'id' },
    { name: 'import_job', orderBy: 'id' },
  ];

  for (const tbl of TABLES) {
    // Получаем список колонок (исключая id для автоинкремента — оставляем для стабильности ссылок)
    const cols = await all(db, `PRAGMA table_info("${tbl.name}")`);
    const colNames = cols.map(c => c.name);

    const rows = await all(db, `SELECT * FROM "${tbl.name}" ORDER BY ${tbl.orderBy}`);
    console.error(`${tbl.name}: ${rows.length} rows`);

    if (rows.length === 0) continue;

    // Очищаем таблицу на сервере перед вставкой
    sql.push(`DELETE FROM "${tbl.name}";`);

    for (const row of rows) {
      const values = colNames.map(c => {
        const v = row[c];
        if (v === null || v === undefined) return 'NULL';

        // Определяем тип колонки
        const colDef = cols.find(col => col.name === c);
        const type = (colDef?.type || '').toUpperCase();

        if (type.includes('INT') || type.includes('NUMERIC')) {
          return String(v);
        }
        if (type.includes('BOOL')) {
          return bool(v);
        }
        return `'${String(v).replace(/'/g, "''")}'`;
      });

      sql.push(`INSERT INTO "${tbl.name}" ("${colNames.join('", "')}") VALUES (${values.join(', ')});`);
    }

    // Обновляем последовательность (только для таблиц с serial id)
    const hasSerial = cols.some(c => c.name === 'id' && c.pk);
    if (hasSerial) {
      sql.push(`SELECT setval('${tbl.name}_id_seq', (SELECT MAX(id) FROM "${tbl.name}"));`);
    }
    sql.push('');
  }

  sql.push('SET session_replication_role = origin;');
  sql.push('');

  fs.writeFileSync(OUT_PATH, sql.join('\n'), 'utf8');
  console.error(`SQL сохранён: ${OUT_PATH} (${(fs.statSync(OUT_PATH).size / 1024 / 1024).toFixed(1)} MB, ${sql.length} строк)`);
  console.log(OUT_PATH);
  db.close();
}

main().catch(e => { console.error(e); process.exit(1); });