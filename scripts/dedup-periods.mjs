#!/usr/bin/env node
/**
 * Задача 21 (AC «слои данных не дублируются»): склейка дублирующихся периодов.
 *
 * Дубли возникали при импортах из разных источников/батчей: у одной страны
 * появлялись периоды с одинаковыми (fromYear, toYear, titleRu, titleEn).
 * Скрипт: каноничный период группы — с наибольшим числом типов (ничья →
 * минимальный id); типы дублей переводятся на каноничный, пустые дубли удаляются.
 *
 * Запуск: node scripts/dedup-periods.mjs [--check]  (DB — apps/backend/data/database.sqlite
 * или env DB_SQLITE_PATH, как в catalog-coverage.mjs). --check только показывает план.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';

const CHECK_ONLY = process.argv.includes('--check');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');

const db = new sqlite3.Database(DB_PATH, CHECK_ONLY ? sqlite3.OPEN_READONLY : sqlite3.OPEN_READWRITE);
db.run('PRAGMA busy_timeout = 5000');

const all = (sql, params = []) =>
  new Promise((res, rej) => db.all(sql, params, (e, rows) => (e ? rej(e) : res(rows))));
const run = (sql, params = []) =>
  new Promise((res, rej) => db.run(sql, params, function (e) { return e ? rej(e) : res(this.changes); }));

const dupGroups = await all(
  `SELECT "countryId",
          ifnull("fromYear", -1) fy, ifnull("toYear", -1) ty,
          ifnull("titleRu", '') tru, ifnull("titleEn", '') ten,
          group_concat(id) ids, count(*) n
     FROM period GROUP BY 1,2,3,4,5 HAVING count(*) > 1`,
);

if (dupGroups.length === 0) {
  console.log('Дублирующихся периодов нет — чисто.');
  process.exit(0);
}

let mergedTypes = 0;
let deletedPeriods = 0;
for (const g of dupGroups) {
  const ids = g.ids.split(',').map(Number);
  const counts = await all(
    `SELECT "periodId" pid, count(*) n FROM plate_type WHERE "periodId" IN (${ids.join(',')}) GROUP BY 1`,
  );
  const byCount = new Map(counts.map((r) => [r.pid, r.n]));
  const canonical = ids
    .slice()
    .sort((a, b) => (byCount.get(b) ?? 0) - (byCount.get(a) ?? 0) || a - b)[0];
  const dupes = ids.filter((id) => id !== canonical);
  console.log(
    `страна ${g.countryId}: «${g.tru}» канон=${canonical} (${byCount.get(canonical) ?? 0} типов), дубли [${dupes.join(',')}] → перенести`,
  );
  if (CHECK_ONLY) continue;
  for (const dup of dupes) {
    mergedTypes += await run(
      'UPDATE plate_type SET "periodId" = ?, "updatedAt" = datetime(\'now\') WHERE "periodId" = ?',
      [canonical, dup],
    );
  }
  // Удаляем только гарантированно пустые (типы уже переведены).
  const leftovers = await all(
    `SELECT id FROM period WHERE id IN (${dupes.join(',')}) AND EXISTS (SELECT 1 FROM plate_type WHERE "periodId" = period.id)`,
  );
  const deletable = dupes.filter((id) => !leftovers.some((l) => l.id === id));
  if (deletable.length) deletedPeriods += await run(`DELETE FROM period WHERE id IN (${deletable.join(',')})`);
  if (leftovers.length) console.log(`  ! не удалены (остались типы): ${leftovers.map((l) => l.id).join(',')}`);
}

console.log(CHECK_ONLY ? `[--check] групп: ${dupGroups.length}` : `Итог: типов перенесено ${mergedTypes}, периодов удалено ${deletedPeriods}`);
db.close();
