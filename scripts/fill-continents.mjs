#!/usr/bin/env node
/**
 * Перестройка каталога «Континент → Страна → (Города) → Типы»
 * (решение пользователя 2026-12-27): заполнение country.continent у стран с NULL
 * (138 строк после Wikipedia-импорта; WLP-импорт континент проставляет сам).
 *
 * Статическая карта slug → код континента каталога (af|am|as|eu|oc);
 * нераспознанные/спорные/артефакты импорта → 'general' (витрина: «Прочее»).
 * Коды совпадают с wlp-parser.ts (continentFromPagePath): 'am' — обе Америки
 * (WLP не дробит на Северную/Южную — решение 2026-12-27).
 *
 * Безопасно: мутируется ТОЛЬКО колонка country.continent (поле entity, не схема);
 * идемпотентно (повторный прогон ничего не меняет).
 *
 * Запуск: node scripts/fill-continents.mjs [--apply]
 *   без флага — сухой прогон (что будет обновлено), с --apply — запись в БД.
 *   БД та же конвенция, что у catalog-coverage.mjs / seed-test-users.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const APPLY = process.argv.includes('--apply');

// ── Карта slug → континент (проверена по списку NULL-стран 2026-12-27) ──────
// Неоднозначные решения:
//  - easter-island → am (суверенитет Чили; UN M49: Южная Америка, географически Полинезия);
//  - turkey, abkhazia, south-ossetia → as (Западная Азия/Кавказ, UN M49);
//  - svalbard, azores, madeira, faroe-islands → eu (Европа политически/конвенционально);
//  - british-indian-ocean-territory, saint-helena-and-dependencies → af (индийские о-ва/Атлантика у Африки);
//  - штаты Австралии и FSM (new-south-wales, chuuk, kosrae, yap…) → своя страна-владелец
//    (артефакты Wikipedia-импорта: административные единицы заведены как страны);
//  - искусственные записи импортa (letter-spacing «A F R I C A», «O C E A N S»,
//    islamic-state, territories-of-the-united-states, антарктический сектор) → general/свой континент по имени.
const CONTINENT_MAP = {
  // Африка
  benin: 'af', 'british-indian-ocean-territory': 'af', 'cape-verde': 'af', comoros: 'af',
  'ivory-coast': 'af', mauritius: 'af', mayotte: 'af', 'r-union': 'af',
  'republic-of-the-congo': 'af', 's-o-tom-and-pr-ncipe': 'af', 'sahrawi-arab-democratic-republic': 'af',
  'saint-helena-and-dependencies': 'af', seychelles: 'af', somaliland: 'af', 'a-f-r-i-c-a': 'af',
  // Америки (WLP 'am' = Северная+Южная, не дробим)
  anguilla: 'am', 'antigua-and-barbuda': 'am', aruba: 'am', bahamas: 'am',
  'bahamas-islands-and-districts': 'am', barbados: 'am', belize: 'am', bermuda: 'am',
  bonaire: 'am', 'british-honduras': 'am', 'british-virgin-islands': 'am', 'canal-zone': 'am',
  'cayman-islands': 'am', 'caribbean-netherlands': 'am', 'costa-rica': 'am', cuba: 'am',
  'cura-ao': 'am', dominica: 'am', 'dominican-republic': 'am', 'collectivity-of-saint-martin': 'am',
  'easter-island': 'am', 'el-salvador': 'am', 'falkland-islands': 'am', greenland: 'am',
  grenada: 'am', guadeloupe: 'am', guatemala: 'am', haiti: 'am', honduras: 'am',
  jamaica: 'am', martinique: 'am', mexico: 'am', montserrat: 'am', nicaragua: 'am',
  panam: 'am', 'panam-canal-zone': 'am', panama: 'am', 'puerto-rico': 'am', saba: 'am',
  'saint-barth-lemy': 'am', 'saint-kitts-and-nevis': 'am', 'saint-lucia': 'am', 'saint-martin': 'am',
  'saint-vincent-and-the-grenadines': 'am', 'sint-eustatius': 'am', 'sint-maarten': 'am',
  'trinidad-and-tobago': 'am', 'turks-and-caicos': 'am', 'turks-and-caicos-islands': 'am',
  'united-states-virgin-islands': 'am', 'a-m-e-r-i-c-a-s': 'am',
  // Азия
  abkhazia: 'as', macau: 'as', maldives: 'as', 'south-ossetia': 'as',
  'timor-leste': 'as', turkey: 'as', 'a-s-i-a': 'as',
  // Европа
  alderney: 'eu', azores: 'eu', 'bosnia-and-herzegovina': 'eu', 'bailiwick-of-guernsey': 'eu',
  'british-overseas-territories': 'eu', 'channel-islands': 'eu', 'donetsk-people-s-republic': 'eu',
  'e-u-r-o-p-e': 'eu', 'faroe-islands': 'eu', 'german-democratic-republic': 'eu', guernsey: 'eu',
  jersey: 'eu', 'luhansk-people-s-republic': 'eu', madeira: 'eu', 'northern-ireland': 'eu',
  sark: 'eu', svalbard: 'eu', transnistria: 'eu', 'vatican-city': 'eu',
  // Океания (вкл. Микронезию по UN M49 и штаты Австралии)
  'american-samoa': 'oc', australia: 'oc', 'australian-capital-territory': 'oc', chuuk: 'oc',
  'christmas-island': 'oc', 'cocos-keeling-islands': 'oc', 'cook-islands': 'oc',
  'federated-states-of-micronesia': 'oc', fiji: 'oc', 'french-polynesia': 'oc', guam: 'oc',
  kiribati: 'oc', kosrae: 'oc', 'marshall-islands': 'oc', micronesia: 'oc', 'midway-island': 'oc',
  nauru: 'oc', 'new-caledonia': 'oc', 'new-south-wales': 'oc', 'new-zealand': 'oc', niue: 'oc',
  'norfolk-island': 'oc', 'northern-mariana-islands': 'oc', 'northern-territory': 'oc', palau: 'oc',
  'palau-states': 'oc', 'pitcairn-islands': 'oc', 'pohnpei-ponape': 'oc', queensland: 'oc',
  samoa: 'oc', 'solomon-islands': 'oc', 'south-australia': 'oc', tasmania: 'oc', tonga: 'oc',
  tuvalu: 'oc', vanuatu: 'oc', victoria: 'oc', 'wake-island': 'oc', 'wallis-and-futuna': 'oc',
  'western-australia': 'oc', yap: 'oc', 'trust-territory-of-the-pacific-islands': 'oc',
  // Прочее (антарктический сектор, искусственные записи, собирательные названия)
  'islamic-state': 'general', 'o-c-e-a-n-s': 'general',
  'french-southern-and-antarctic-territory-kerguelen-islands': 'general',
  'territories-of-the-united-states': 'general',
};

// ── SQLite helpers (как catalog-coverage.mjs) ─────────────────────

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, (err) => (err ? reject(err) : resolve(db)));
  });
}
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
const run = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

async function main() {
  const db = await openDb();
  try {
    const nulls = await all(db, 'SELECT id, slug FROM country WHERE continent IS NULL ORDER BY slug');
    console.log(`Стран с NULL-континентом: ${nulls.length}`);
    if (nulls.length === 0) {
      console.log('Нечего заполнять — готово.');
      return;
    }

    const unmapped = [];
    const updates = [];
    for (const row of nulls) {
      const code = CONTINENT_MAP[row.slug];
      if (code) updates.push({ id: row.id, code, slug: row.slug });
      else unmapped.push(row.slug);
    }
    if (unmapped.length) {
      console.log(`Не распознано (${unmapped.length}) → 'general':`);
      for (const s of unmapped) console.log(`  - ${s}`);
      // остаток проверен вручную 2026-12-27: микро-государства/спорные/артефакты → general
      for (const row of nulls) {
        if (!CONTINENT_MAP[row.slug]) updates.push({ id: row.id, code: 'general', slug: row.slug });
      }
    }

    // Сводка по континентам что собираемсяписать
    const byCode = {};
    for (const u of updates) byCode[u.code] = (byCode[u.code] ?? 0) + 1;
    console.log(`План обновления (${APPLY ? 'APPLY' : 'dry-run'}):`, JSON.stringify(byCode));

    if (!APPLY) {
      console.log('Сухой прогон: БД не изменена. Повторите с --apply для записи.');
      return;
    }

    await run(db, 'BEGIN IMMEDIATE');
    try {
      for (const u of updates) {
        await run(db, 'UPDATE country SET continent = ? WHERE id = ? AND continent IS NULL', [u.code, u.id]);
      }
      await run(db, 'COMMIT');
    } catch (e) {
      await run(db, 'ROLLBACK').catch(() => {});
      throw e;
    }

    const left = await all(db, "SELECT COUNT(*) AS n FROM country WHERE continent IS NULL OR continent = ''");
    console.log(`Остаток NULL/'' после заполнения: ${left[0].n}`);
    // Алиас НЕ 'code': в country есть колонка code (ISO), GROUP BY разрешился бы в неё.
    const summary = await all(
      db,
      `SELECT COALESCE(NULLIF(continent, ''), 'general') AS cont, COUNT(*) AS n
         FROM country GROUP BY COALESCE(NULLIF(continent, ''), 'general') ORDER BY cont`,
    );
    for (const r of summary) console.log(`  ${r.cont}: ${r.n}`);
  } finally {
    db.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});