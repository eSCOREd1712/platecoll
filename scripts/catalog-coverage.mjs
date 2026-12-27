#!/usr/bin/env node
/**
 * Задача 21: статистика покрытия каталога перед большим наполнением.
 *
 * Читает локальную SQLite (apps/backend/data/database.sqlite или env
 * DB_SQLITE_PATH — та же конвенция, что у scripts/seed-test-users.mjs),
 * печатает отчёт и пишет docs/catalog-coverage.md:
 *  - страны всего / страны с типами;
 *  - типов всего / типов с годами (fromYear/toYear на period);
 *  - разбивка по континентам (country.continent — поле схемы; если NULL → «без континента»).
 *
 * Запуск: node scripts/catalog-coverage.mjs (read-only к БД, запись только в docs/).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const OUT_PATH = path.join(ROOT, 'docs', 'catalog-coverage.md');

// ── SQLite helpers (как seed-test-users.mjs) ─────────────────────

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(db)));
  });
}
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.error(`БД не найдена: ${DB_PATH}\n(подними backend или укажи DB_SQLITE_PATH)`);
    process.exit(1);
  }
  const db = await openDb();
  try {
    // Типы висят на period, период — на стране: «страна с типами» = цепочка country→period→plate_type.
    const [countryTotal] = await all(db, 'SELECT COUNT(*) AS n FROM country');
    const [countriesWithTypes] = await all(
      db,
      `SELECT COUNT(DISTINCT c.id) AS n
         FROM country c
         JOIN period p ON p.countryId = c.id
         JOIN plate_type t ON t.periodId = p.id`,
    );
    const [typesTotal] = await all(db, 'SELECT COUNT(*) AS n FROM plate_type');
    const [typesWithYears] = await all(
      db,
      `SELECT COUNT(*) AS n
         FROM plate_type t
         JOIN period p ON p.id = t.periodId
        WHERE p.fromYear IS NOT NULL OR p.toYear IS NOT NULL`,
    );
    // Разбивка по континентам: страны и типы отдельными GROUP BY (JOIN Types раздул бы счётчик стран).
    const byContinentCountries = await all(
      db,
      `SELECT COALESCE(NULLIF(continent, ''), '(без континента)') AS continent, COUNT(*) AS countries
         FROM country GROUP BY continent ORDER BY countries DESC`,
    );
    const byContinentTypes = await all(
      db,
      `SELECT COALESCE(NULLIF(c.continent, ''), '(без континента)') AS continent, COUNT(t.id) AS types
         FROM plate_type t
         JOIN period p ON p.id = t.periodId
         JOIN country c ON c.id = p.countryId
        GROUP BY c.continent`,
    );
    const typeByCont = new Map(byContinentTypes.map((r) => [r.continent, r.types]));
    const continents = byContinentCountries.map((r) => ({
      continent: r.continent,
      countries: r.countries,
      types: typeByCont.get(r.continent) ?? 0,
    }));

    const now = new Date().toISOString();
    const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');
    const lines = [
      '# Покрытие каталога',
      '',
      `Сгенерировано: ${now} (scripts/catalog-coverage.mjs, read-only к \`${path.relative(ROOT, DB_PATH)}\`)`,
      '',
      '| Метрика | Значение | Доля |',
      '|---|---|---|',
      `| Стран всего | ${countryTotal.n} | |`,
      `| Стран с типами | ${countriesWithTypes.n} | ${pct(countriesWithTypes.n, countryTotal.n)} |`,
      `| Типов всего | ${typesTotal.n} | |`,
      `| Типов с годами (fromYear/toYear) | ${typesWithYears.n} | ${pct(typesWithYears.n, typesTotal.n)} |`,
      '',
      '## По континентам',
      '',
      '| Континент | Стран | Типов |',
      '|---|---|---|',
      ...continents.map((c) => `| ${c.continent} | ${c.countries} | ${c.types} |`),
      '',
    ];
    const md = lines.join('\n');
    fs.writeFileSync(OUT_PATH, md, 'utf8');
    console.log(md);
    console.log(`Записано: ${path.relative(ROOT, OUT_PATH)}`);
  } finally {
    db.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});