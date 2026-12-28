#!/usr/bin/env node
/**
 * Группировка племенных регионов США в двухуровневые (решение пользователя
 * 2026-12-28): у США 116 регионов перенесены move-regions.mjs внутрь страны
 * вперемешку — штаты и ~65 племенных образований («Нация чероки»,
 * «Племя чиппева Сагино», «Номерные знаки индейцев: по штатам»…). Штаты —
 * 50 известных имён + округ Колумбия; ВСЁ остальное среди US-регионов —
 * племенное (всё, чего нет в списке штатов; без хрупкого keyword-матчинга;
 * ключевые слова — только справочная сверка в отчёте).
 *
 * Действия:
 *   1. Племенные записи США: plate_type.region = «Номерные знаки коренных
 *      жителей / <текущий region>», regionEn = «Native American Plates /
 *      <nameEn псевдо-страны>». nameEn берётся из бэкапа
 *      tmp/database.pre-move-regions.sqlite (country.nameRu/nameEn удалённых
 *      псевдо-стран; соответствие region↔country — через audit move_region и
 *      прямое совпадение nameRu; во всём бэкапе nameRu уникальны — проверено).
 *   2. Бэкфилл regionEn для ВСЕХ остальных типов с заполненным region и пустым
 *      regionEn (штаты/провинции других стран: 'Alabama' и т.д. из бэкапа).
 *      Регионы без источника в бэкапе — в отчёт, не трогаем.
 *
 * Идемпотентно: повторный прогон после --apply находит 0 изменений
 * (регион уже с префиксом, regionEn заполнен).
 *
 * Запуск: node scripts/group-native-regions.mjs [--apply]
 *   без флага — сухой прогон; с --apply — запись в БД.
 *   Пути БД/бэкапа — та же конвенция, что у backfill-period-titles.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const BACKUP_PATH = process.env.BACKUP_SQLITE_PATH
  ? path.resolve(ROOT, process.env.BACKUP_SQLITE_PATH)
  : path.join(ROOT, 'tmp', 'database.pre-move-regions.sqlite');
const APPLY = process.argv.includes('--apply');

const US_SLUG = 'united-states-of-america';
const FOLDER_RU = 'Номерные знаки коренных жителей';
const FOLDER_EN = 'Native American Plates';
const SEP = ' / ';

// 50 штатов (RU-имена как в БД) + округ Колумбия — «не племенные».
const STATES = new Set([
  'Айдахо', 'Айова', 'Алабама', 'Аляска', 'Аризона', 'Арканзас', 'Вашингтон',
  'Вашингтон (округ Колумбия)', 'Вайоминг', 'Вермонт', 'Виргиния', 'Висконсин',
  'Гавайи', 'Делавэр', 'Западная Виргиния', 'Иллинойс', 'Индиана', 'Калифорния',
  'Канзас', 'Кентукки', 'Колорадо', 'Коннектикут', 'Луизиана', 'Массачусетс',
  'Мен', 'Мичиган', 'Миннесота', 'Миссисипи', 'Миссури', 'Монтана', 'Мэн',
  'Мэриленд', 'Небраска', 'Невада', 'Нью-Гэмпшир', 'Нью-Джерси', 'Нью-Йорк',
  'Нью-Мексико', 'Огайо', 'Оклахома', 'Орегон', 'Пенсильвания', 'Род-Айленд',
  'Северная Дакота', 'Северная Каролина', 'Теннесси', 'Техас', 'Флорида',
  'Южная Дакота', 'Южная Каролина', 'Юта',
]);
// Справочная сверка (отчёт): племенное имя обычно содержит одно из слов.
const TRIBAL_HINT = /(Наци|Племен|Племя|Индейц|Банд|Чиппева|Оджибв|Оджибва|Семинол|Чероки|Апач|Шошон|Пуэбло|Непризнанные образования|Номерные знаки индейцев)/i;

if (!fs.existsSync(BACKUP_PATH)) {
  console.error(`✗ бэкап не найден: ${BACKUP_PATH} — нечем заполнить regionEn`);
  process.exit(1);
}

const db = new sqlite3.Database(DB_PATH);
const bak = new sqlite3.Database(BACKUP_PATH, sqlite3.OPEN_READONLY);
const all = (conn, sql, params = []) =>
  new Promise((resolve, reject) =>
    conn.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))),
  );
const run = (sql, params = []) =>
  new Promise((resolve, reject) =>
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    }),
  );

// --- Источник EN-имён: country бэкапа (nameRu → nameEn) -------------------
const bakCountries = await all(bak, 'SELECT id, nameRu, nameEn FROM country');
const nameToEn = new Map();
for (const c of bakCountries) {
  if (!c.nameRu || !c.nameRu.trim()) continue;
  const prev = nameToEn.get(c.nameRu);
  if (prev !== undefined && prev !== c.nameEn) {
    console.error(`✗ дублирующийся nameRu в бэкапе с разным nameEn: «${c.nameRu}» — источник неоднозначен`);
    db.close();
    bak.close();
    process.exit(1);
  }
  nameToEn.set(c.nameRu, c.nameEn ?? null);
}

const parents = await all(db, 'SELECT id, slug FROM country WHERE slug = ?', [US_SLUG]);
if (!parents.length) {
  console.error(`✗ страна «${US_SLUG}» не найдена в БД`);
  db.close();
  bak.close();
  process.exit(1);
}
const usId = parents[0].id;

// --- Текущие US-регионы (grouped) -----------------------------------------
const regionRows = await all(
  db,
  `SELECT t.region AS region, COUNT(t.id) AS typesCount
   FROM plate_type t JOIN period p ON p.id = t.periodId
   WHERE p.countryId = ? AND t.region IS NOT NULL AND t.region <> ''
   GROUP BY t.region ORDER BY t.region`,
  [usId],
);

const statesFound = [];
const tribes = [];
const alreadyDone = [];
const missingStates = [...STATES];
for (const r of regionRows) {
  const region = r.region;
  if (region.startsWith(FOLDER_RU + SEP)) {
    alreadyDone.push(region);
  } else if (STATES.has(region)) {
    statesFound.push(region);
    missingStates.splice(missingStates.indexOf(region), 1);
  } else {
    tribes.push(r);
  }
}

console.log(`Регионов США: ${regionRows.length} (штатов найдено ${statesFound.length}, племенных ${tribes.length}, уже сгруппировано ${alreadyDone.length}).`);
if (missingStates.length) {
  console.log(`· штаты без типов в БД (не ошибка): ${missingStates.join(', ')}`);
}
const noHint = tribes.filter((t) => !TRIBAL_HINT.test(t.region)).map((t) => t.region);
if (noHint.length) {
  console.log(`· племенные без ключевого слова-подсказки (всё равно в папку — комплемент штатов): ${noHint.join(', ')}`);
}

// --- План переименований ---------------------------------------------------
const renames = [];
const unresolved = [];
for (const t of tribes) {
  const en = nameToEn.get(t.region);
  if (!en) {
    unresolved.push(t.region);
    continue;
  }
  renames.push({
    oldRegion: t.region,
    newRegion: FOLDER_RU + SEP + t.region,
    newRegionEn: FOLDER_EN + SEP + en,
    typesCount: Number(t.typesCount),
  });
}
if (unresolved.length) {
  console.error(`✗ нет nameEn в бэкапе у ${unresolved.length} регионов — они НЕ переименованы: ${unresolved.join(', ')}`);
}

// --- План бэкфилла regionEn (все остальные регионы всех стран) -------------
const needsEn = await all(
  db,
  `SELECT t.region AS region, COUNT(t.id) AS typesCount
   FROM plate_type t
   WHERE t.region IS NOT NULL AND t.region <> ''
     AND (t.regionEn IS NULL OR trim(t.regionEn) = '')
   GROUP BY t.region ORDER BY t.region`,
);
const renameSet = new Set(renames.map((r) => r.oldRegion));
const backfills = [];
const unfilled = [];
for (const r of needsEn) {
  if (renameSet.has(r.region)) continue; // regionEn ставит переименование
  let en = nameToEn.get(r.region);
  if (!en && r.region.startsWith(FOLDER_RU + SEP)) {
    // defensively: уже с префиксом, но regionEn пуст — собираем из суффикса
    const suffix = r.region.slice(FOLDER_RU.length + SEP.length);
    en = FOLDER_EN + SEP + (nameToEn.get(suffix) ?? suffix);
  }
  if (!en) {
    unfilled.push(`${r.region} (${r.typesCount})`);
    continue;
  }
  backfills.push({ region: r.region, regionEn: en, typesCount: Number(r.typesCount) });
}

// --- Вывод плана ------------------------------------------------------------
const hashInput = [];
console.log(`\n${APPLY ? 'Применено' : 'Сухой прогон (без --apply)'}:`);
for (const r of renames) {
  console.log(`• ${r.oldRegion} → ${r.newRegion} | regionEn: ${r.newRegionEn} (типов ${r.typesCount})`);
  hashInput.push(`R|${r.oldRegion}|${r.newRegion}|${r.newRegionEn}`);
}
for (const b of backfills) {
  console.log(`· regionEn «${b.region}» → «${b.regionEn}» (типов ${b.typesCount})`);
  hashInput.push(`B|${b.region}|${b.regionEn}`);
}

// --- Запись -----------------------------------------------------------------
if (APPLY) {
  for (const r of renames) {
    await run(
      `UPDATE plate_type SET region = ?, regionEn = ?, updatedAt = datetime('now')
       WHERE region = ? AND periodId IN (SELECT id FROM period WHERE countryId = ?)`,
      [r.newRegion, r.newRegionEn, r.oldRegion, usId],
    );
  }
  for (const b of backfills) {
    await run(
      `UPDATE plate_type SET regionEn = ?, updatedAt = datetime('now')
       WHERE region = ? AND (regionEn IS NULL OR trim(regionEn) = '')`,
      [b.regionEn, b.region],
    );
  }
}

// --- Итоги ------------------------------------------------------------------
hashInput.sort();
const hash = createHash('sha256').update(hashInput.join('\n')).digest('hex');
console.log(
  `\nИтого: переименовано племенных ${renames.length}/${tribes.length}, ` +
    `бэкфилл regionEn ${backfills.length} групп; без источника в бэкапе: ${unfilled.length}; уже сделано ранее: ${alreadyDone.length}.`,
);
for (const u of unfilled) console.log(`  ! regionEn не заполнен (нет имени в бэкапе): ${u}`);
console.log(`Контрольный хэш изменений (sha256): ${hash}`);
db.close();
bak.close();