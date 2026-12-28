#!/usr/bin/env node
/**
 * Слияние дублей-стран каталога (решение пользователя 2026-12-28): 11 пар
 * «WLP-слаги vs Wikipedia» (проверено sqlite 2026-12-28). Для каждой пары:
 *   primary = страна с БОЛЬШЕ типов (типы plate_type идут за периодами);
 *   tie-break при равенстве: больше периодов, затем порядок в списке пар.
 *   UPDATE period SET countryId=primary WHERE countryId=secondary (типы
 *   наследуют страну через период — отдельных переездов у типов нет);
 *   слияние имён: nameRu/nameEn primary из secondary заполняются только если
 *   у primary поле пустое (NULL/''); continent — остаётся у primary, берётся
 *   из secondary только если у primary NULL/'' а у secondary заполнен;
 *   DELETE secondary country; audit-запись (action=merge_country, ids в
 *   detailsJsonb). Всё в одной транзакции на пару.
 *
 * Проверено beforehand: у secondary нет дочерних стран (parent_country_id),
 * членства в country_group_member и прямых FK — удаление безопасно; ссылки
 * коллекций на страну идут только через period.
 *
 * Запуск: node scripts/merge-countries.mjs [--apply]
 *   без флага — сухой прогон (что переедет/удалится), с --apply — запись в БД.
 *   БД та же конвенция, что у fill-continents.mjs / catalog-coverage.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const APPLY = process.argv.includes('--apply');

// Пары дублей: [WLP-слаги, Wikipedia-слаги] (проверено sqlite 2026-12-28).
const PAIRS = [
  ['b-nin', 'benin'],
  ['bosnia-herzegovina', 'bosnia-and-herzegovina'],
  ['panam-canal-zone', 'canal-zone'],
  ['macao', 'macau'],
  ['republic-of-congo', 'republic-of-the-congo'],
  ['m-xico', 'mexico'],
  ['panam', 'panama'],
  ['s-o-tom-and-principe', 's-o-tom-and-pr-ncipe'],
  ['t-rkiye', 'turkey'],
  ['turks-and-caicos', 'turks-and-caicos-islands'],
  ['vatican', 'vatican-city'],
];

const db = new sqlite3.Database(DB_PATH);
const all = (sql, params = []) =>
  new Promise((resolve, reject) =>
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))),
  );
const run = (sql, params = []) =>
  new Promise((resolve, reject) =>
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    }),
  );
const get = (sql, params = []) => all(sql, params).then((rows) => rows[0] ?? null);

const typeCount = (countryId) =>
  get(
    `SELECT COUNT(t.id) AS cnt FROM plate_type t
     JOIN period p ON p.id = t.periodId WHERE p.countryId = ?`,
    [countryId],
  ).then((r) => Number(r.cnt));

const periodCount = (countryId) =>
  get('SELECT COUNT(*) AS cnt FROM period WHERE countryId = ?', [countryId]).then(
    (r) => Number(r.cnt),
  );

const isEmpty = (v) => v == null || String(v).trim() === '';

let totalPeriods = 0;
let totalTypes = 0;
const deleted = [];

for (const [slugA, slugB] of PAIRS) {
  const rows = await all('SELECT * FROM country WHERE slug IN (?, ?)', [slugA, slugB]);
  if (rows.length !== 2) {
    console.error(`✗ пара ${slugA}/${slugB}: страна не найдена (есть ${rows.length} из 2)`);
    process.exitCode = 1;
    continue;
  }
  const [a, b] = rows;

  // primary = больше типов; tie-break: больше периодов, затем порядок в паре.
  const stats = [];
  for (const c of [a, b]) {
    stats.push({ c, types: await typeCount(c.id), periods: await periodCount(c.id) });
  }
  const [s1, s2] = stats;
  const [primary, secondary] =
    s1.types !== s2.types
      ? s1.types > s2.types
        ? [s1, s2]
        : [s2, s1]
      : s1.periods !== s2.periods
        ? s1.periods > s2.periods
          ? [s1, s2]
          : [s2, s1]
        : [s1, s2];

  const p = primary.c;
  const s = secondary.c;
  const movedPeriods = secondary.periods;
  const movedTypes = secondary.types;

  // Слияние полей primary (только пустые — из secondary).
  const nameRu = isEmpty(p.nameRu) && !isEmpty(s.nameRu) ? s.nameRu : p.nameRu;
  const nameEn = isEmpty(p.nameEn) && !isEmpty(s.nameEn) ? s.nameEn : p.nameEn;
  const continent =
    isEmpty(p.continent) && !isEmpty(s.continent) ? s.continent : p.continent;
  const fieldsChanged = nameRu !== p.nameRu || nameEn !== p.nameEn || continent !== p.continent;

  console.log(
    `• ${p.slug} (id ${p.id}, ${primary.types} типов) ← ${s.slug} (id ${s.id}, ${secondary.types} типов): ` +
      `periods ${movedPeriods}, types ${movedTypes}` +
      (fieldsChanged
        ? `; nameRu=${JSON.stringify(nameRu)}, nameEn=${JSON.stringify(nameEn)}, continent=${JSON.stringify(continent)}`
        : ''),
  );

  if (!APPLY) {
    totalPeriods += movedPeriods;
    totalTypes += movedTypes;
    deleted.push(s.slug);
    continue;
  }

  // Транзакция на пару: периоды → поля primary → удаление secondary → audit.
  await run('BEGIN');
  try {
    await run("UPDATE period SET countryId = ?, updatedAt = datetime('now') WHERE countryId = ?", [
      p.id,
      s.id,
    ]);
    if (fieldsChanged) {
      await run("UPDATE country SET nameRu = ?, nameEn = ?, continent = ?, updatedAt = datetime('now') WHERE id = ?", [
        nameRu,
        nameEn,
        continent,
        p.id,
      ]);
    }
    await run('DELETE FROM country WHERE id = ?', [s.id]);
    await run(
      `INSERT INTO audit_log (actorId, action, entity, entityId, detailsJsonb, createdAt)
       VALUES (NULL, 'merge_country', 'country', ?, ?, datetime('now'))`,
      [
        p.id,
        JSON.stringify({
          primaryId: p.id,
          primarySlug: p.slug,
          secondaryId: s.id,
          secondarySlug: s.slug,
          periodsMoved: movedPeriods,
          typesMoved: movedTypes,
        }),
      ],
    );
    await run('COMMIT');
  } catch (e) {
    await run('ROLLBACK');
    throw e;
  }

  totalPeriods += movedPeriods;
  totalTypes += movedTypes;
  deleted.push(s.slug);
}

console.log(
  `\n${APPLY ? 'Применено' : 'Сухой прогон (без --apply)'}: ${PAIRS.length} пар, ` +
    `периодов переехало: ${totalPeriods}, типов: ${totalTypes} (идут за периодами).`,
);
console.log(`Удалено стран (${deleted.length}): ${deleted.join(', ') || '—'}`);
db.close();