#!/usr/bin/env node
/**
 * Перенос псевдо-стран (штаты/провинции/департаменты/племёна) ВНУТРЬ
 * родительских стран (решение пользователя 2026-12-28: «названия штатов/
 * городов/районов/провинций убрать внутрь стран»). Механика — как у
 * merge-countries.mjs. Для каждой псевдо-страны:
 *   UPDATE plate_type SET region=<nameRu псевдо-страны>
 *     WHERE periodId IN (её периоды)   — регион проставляем ДО привязки
 *                                        периодов к родителю (иначе подзапрос
 *                                        по countryId=псевдо уже ничего не найдёт);
 *   UPDATE period SET countryId=родитель WHERE countryId=псевдо-страна;
 *   DELETE псевдо-страна;
 *   audit-запись (action=move_region, ids обоих в detailsJsonb).
 * Всё в одной транзакции на родителя.
 *
 * Проверено beforehand (2026-12-28): country.parentCountryId и
 * country_group_member пусты — удаление псевдо-стран безопасно; прямых FK на
 * страну у типов нет (типы привязаны только к периоду). Спорные записи
 * распознаны по sourceRef worldlicenseplates.com: colonia = департамент Уругвая
 * (SA_URCO), license-plates-of-native-americans-* = страницы США (/usa/AI*),
 * bahamas-islands-and-districts = районы Багам (AT_BAH2) — тоже перенесены.
 * НЕ трогаем: реальные страны/территории, исторические (british-honduras и т.п.),
 * general-разделы и псевдо-страны без родителя в карте (эмираты AS, штаты FSM и др.).
 *
 * Запуск: node scripts/move-regions.mjs [--apply]
 *   без флага — сухой прогон (что переедет), с --apply — запись в БД.
 *   БД та же конвенция, что у fill-continents.mjs / merge-countries.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const APPLY = process.argv.includes('--apply');

// Карта родителей: slug родителя → слаги псевдо-стран (проверены по БД 2026-12-28).
// США: 49 штатов (slug 'georgia' в БД = страна ГРУЗИЯ, не штат!) + округ Колумбии
// + племена/нации (~68, включая unrecognized-entities и тематические страницы
// license-plates-of-native-americans-*).
const MAP = [
  {
    parent: 'united-states-of-america',
    children: [
      // Штаты + DC
      'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado',
      'connecticut', 'delaware', 'florida', 'hawai-i', 'idaho', 'illinois',
      'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland',
      'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri',
      'montana', 'nebraska', 'nevada', 'new-hampshire', 'new-jersey',
      'new-mexico', 'new-york', 'north-carolina', 'north-dakota', 'ohio',
      'oklahoma', 'oregon', 'pennsylvania', 'rhode-island', 'south-carolina',
      'south-dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia',
      'washington', 'west-virginia', 'wisconsin', 'wyoming',
      'washington-district-of-columbia',
      // Племена, нации, банды, племенные страницы
      'abenaki-nation-of-missisquoi', 'absentee-shawnee-tribe', 'apache-tribe',
      'bay-mills-ojibwe-community', 'bois-forte-band-of-minnesota-chippewa',
      'caddo-nation', 'cherokee-nation', 'cheyenne-arapaho-tribes',
      'chickasaw-nation', 'choctaw-nation', 'citizen-potawatomi-nation',
      'comanche-nation', 'delaware-nation', 'eastern-band-of-cherokee-indians',
      'eastern-shawnee-tribe', 'fond-du-lac-band-of-lake-superior-chippewa',
      'grand-portage-band-of-lake-superior-chippewa', 'iowa-tribe', 'kaw-nation',
      'keetoowah-band-of-cherokee-indians', 'keweenaw-bay-ojibwa-tribe',
      'kickapoo-tribe', 'kiowa-tribe', 'lac-du-flambeau-ojibwe-nation',
      'leech-lake-band-of-ojibwe',
      'license-plates-of-native-americans-alphabetically',
      'license-plates-of-native-americans-by-state',
      'license-plates-of-native-americans-by-status',
      'mandan-hidatsa-and-arikara-nations', 'menominee-nation', 'miami-nation',
      'miccosukee-indians', 'mille-lacs-band-of-ojibwe', 'modoc-tribe',
      'muscogee-nation', 'nanticoke-indian-association',
      'native-americans-in-colorado', 'native-americans-in-kansas',
      'native-americans-in-maine', 'native-americans-in-massachusetts',
      'native-americans-in-new-mexico', 'native-americans-in-south-dakota',
      'native-americans-in-washington', 'native-americans-in-wisconsin',
      'oneida-nation', 'osage-nation', 'otoe-missouria-tribe', 'ottawa-tribe',
      'pawnee-nation', 'peoria-nation', 'ponca-nation', 'quapaw-tribe',
      'red-cliff-band-of-lake-superior-chippewa', 'red-lake-band-of-chippewa',
      'sac-and-fox-nation', 'saginaw-chippewa-tribe', 'seminole-indians',
      'seminole-nation', 'seneca-cayuga-tribe', 'shawnee-tribe',
      'spirit-lake-sioux-tribe', 'tonkawa-tribe', 'turtle-mountain-chippewa',
      'unrecognized-entities-united-states-of-america',
      'wichita-waco-keechi-tawakonie-tribes', 'white-earth-band-of-chippewa',
      'wyandotte-nation', 'ysleta-del-sur-pueblo',
    ],
  },
  {
    // МЕКСИКА: после слияния дублей первичной осталась страна со слагом m-xico.
    parent: 'm-xico',
    children: [
      'aguascalientes', 'baja-california', 'baja-california-sur', 'campeche',
      'chiapas', 'chihuahua', 'coahuila', 'colima', 'durango', 'guanajuato',
      'guerrero', 'hidalgo', 'jalisco', 'michoac-n', 'morelos', 'nayarit',
      'nuevo-le-n', 'oaxaca', 'puebla', 'quer-taro', 'quintana-roo',
      'san-luis-potos', 'sinaloa', 'sonora', 'tabasco', 'tamaul-pas',
      'tlaxcala', 'veracruz', 'yucat-n', 'zacatecas', 'distrito-f-deral',
    ],
  },
  {
    parent: 'canada',
    children: [
      'alberta', 'british-columbia', 'manitoba', 'new-brunswick',
      'newfoundland-and-labrador', 'northwest-territories', 'nova-scotia',
      'nunavut', 'ontario', 'prince-edward-island', 'qu-bec', 'saskatchewan',
      'yukon-territory',
    ],
  },
  {
    parent: 'argentina',
    children: [
      'buenos-aires-city', 'buenos-aires-province', 'catamarca', 'chaco',
      'chubut', 'corrientes', 'entre-rios', 'formosa', 'jujuy', 'la-pampa',
      'la-rioja', 'mendoza', 'misiones', 'neuqu-n', 'rio-negro', 'salta',
      'san-juan', 'san-luis', 'santa-cruz', 'santa-fe', 'santiago-del-estero',
      'tierra-del-fuego', 'tucum-aacute-n',
      // Кордова (SA_ARCO) — в исходной карте задачи отсутствовала, добавлена
      // по sourceRef как провинция Аргентины (2026-12-28).
      'c-rdoba',
    ],
  },
  {
    parent: 'uruguay',
    children: [
      'artigas', 'canelones', 'cerro-largo', 'colonia', 'durazno', 'flores',
      'lavalleja', 'maldonado', 'montevideo', 'paysand', 'rivera', 'rocha',
      'salto', 'san-jos', 'soriano-rou', 'tacuaremb', 'treinta-y-tres',
    ],
  },
  { parent: 'ecuador', children: ['guayas', 'pichincha', 'tungurahua'] },
  { parent: 'venezuela', children: ['miranda', 'zulia'] },
  {
    parent: 'australia',
    children: [
      'australian-capital-territory', 'new-south-wales', 'northern-territory',
      'queensland', 'south-australia', 'tasmania', 'victoria',
      'western-australia',
    ],
  },
  {
    // Районы Багам (страница AT_BAH2) — псевдо-страна с очевидным родителем.
    parent: 'bahamas',
    children: ['bahamas-islands-and-districts'],
  },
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

const isEmpty = (v) => v == null || String(v).trim() === '';

// --- Валидация карты до каких-либо записей -------------------------------
// Идемпотентность: слаги, уже удалённые этим скриптом (видны в audit_log как
// move_region), пропускаются — повторный запуск безопасен.
const movedAudits = await all(
  "SELECT detailsJsonb FROM audit_log WHERE action = 'move_region'",
);
const alreadyMoved = new Set(
  movedAudits.map((r) => {
    try {
      return JSON.parse(r.detailsJsonb).childSlug;
    } catch {
      return null;
    }
  }).filter(Boolean),
);

let bad = false;
const pendingByParent = new Map(); // parent → [{id, slug, nameRu}] к переносу сейчас
for (const { parent, children } of MAP) {
  const parents = await all('SELECT id, slug FROM country WHERE slug = ?', [parent]);
  if (parents.length !== 1) {
    console.error(`✗ родитель "${parent}" не найден (есть ${parents.length})`);
    bad = true;
    continue;
  }
  const found = await all(
    `SELECT id, slug, nameRu FROM country WHERE slug IN (${children.map(() => '?').join(',')})`,
    children,
  );
  const foundSlugs = new Set(found.map((r) => r.slug));
  for (const slug of children) {
    if (!foundSlugs.has(slug) && !alreadyMoved.has(slug)) {
      console.error(`✗ ${parent}: псевдо-страна "${slug}" не найдена`);
      bad = true;
    }
  }
  pendingByParent.set(parent, { parentId: parents[0].id, rows: found });
}
if (bad) {
  console.error('\nКарта не совпадает с БД — ничего не изменено.');
  db.close();
  process.exit(1);
}

// Защита от висячих ссылок (таблицы сейчас пусты, но проверка дешёвая).
const childIdsAll = [...pendingByParent.values()].flatMap((p) => p.rows.map((r) => r.id));
const orphanParents = childIdsAll.length
  ? await all(
    `SELECT COUNT(*) AS cnt FROM country WHERE parentCountryId IN (${childIdsAll.map(() => '?').join(',')})`,
    childIdsAll,
  )
  : [{ cnt: 0 }];
const orphanMembers = childIdsAll.length
  ? await all(
      `SELECT COUNT(*) AS cnt FROM country_group_member WHERE countryId IN (${childIdsAll.map(() => '?').join(',')})`,
      childIdsAll,
    )
  : [{ cnt: 0 }];
if (Number(orphanParents[0].cnt) > 0 || Number(orphanMembers[0].cnt) > 0) {
  console.error('✗ есть дочерние страны или членство в группах у переносимых — прервано');
  db.close();
  process.exit(1);
}

// --- Перенос --------------------------------------------------------------
let totalChildren = 0;
let totalPeriods = 0;
let totalTypes = 0;
const perParent = [];
const hashLines = [];

for (const { parent: parentSlug, children } of MAP) {
  const { parentId, rows } = pendingByParent.get(parentSlug);
  const skipped = children.length - rows.length;

  let gPeriods = 0;
  let gTypes = 0;
  for (const child of rows) {
    const childSlug = child.slug;
    if (isEmpty(child.nameRu)) {
      console.error(`✗ "${childSlug}": пустой nameRu — нечем заполнить region, прервано`);
      db.close();
      process.exit(1);
    }
    const region = child.nameRu; // значение region = русское имя псевдо-страны
    const periodsRow = await get(
      'SELECT COUNT(*) AS cnt FROM period WHERE countryId = ?',
      [child.id],
    );
    const typesRow = await get(
      `SELECT COUNT(t.id) AS cnt FROM plate_type t
       JOIN period p ON p.id = t.periodId WHERE p.countryId = ?`,
      [child.id],
    );
    const nP = Number(periodsRow.cnt);
    const nT = Number(typesRow.cnt);

    console.log(
      `• ${parentSlug} ← ${childSlug} (id ${child.id}, периодов ${nP}, типов ${nT}) ` +
        `→ region «${region}»`,
    );
    hashLines.push(`${child.id}:${childSlug}->${parentSlug}:${region}:${nP}:${nT}`);

    if (APPLY) {
      // Транзакция на псевдо-страну: регион типов → периоды к родителю →
      // удаление псевдо-страны → audit.
      await run('BEGIN');
      try {
        await run(
          `UPDATE plate_type SET region = ?, updatedAt = datetime('now')
           WHERE periodId IN (SELECT id FROM period WHERE countryId = ?)`,
          [region, child.id],
        );
        await run("UPDATE period SET countryId = ?, updatedAt = datetime('now') WHERE countryId = ?", [
          parentId,
          child.id,
        ]);
        await run('DELETE FROM country WHERE id = ?', [child.id]);
        await run(
          `INSERT INTO audit_log (actorId, action, entity, entityId, detailsJsonb, createdAt)
           VALUES (NULL, 'move_region', 'country', ?, ?, datetime('now'))`,
          [
            child.id,
            JSON.stringify({
              parentId,
              parentSlug,
              childId: child.id,
              childSlug,
              region,
              periodsMoved: nP,
              typesMoved: nT,
            }),
          ],
        );
        await run('COMMIT');
      } catch (e) {
        await run('ROLLBACK');
        throw e;
      }
    }

    gPeriods += nP;
    gTypes += nT;
  }

  if (skipped > 0) {
    console.log(`  (${parentSlug}: пропущено уже перенесённых ранее: ${skipped})`);
  }
  perParent.push({ parentSlug, children: rows.length, periods: gPeriods, types: gTypes });
  totalChildren += rows.length;
  totalPeriods += gPeriods;
  totalTypes += gTypes;
}

hashLines.sort();
const hash = createHash('sha256').update(hashLines.join('\n')).digest('hex');

console.log(`\n${APPLY ? 'Применено' : 'Сухой прогон (без --apply)'}:`);
for (const p of perParent) {
  console.log(
    `  ${p.parentSlug}: псевдо-стран ${p.children}, периодов ${p.periods}, типов ${p.types}`,
  );
}
console.log(
  `Итого: ${totalChildren} псевдо-стран, периодов переехало: ${totalPeriods}, ` +
    `типов: ${totalTypes} (регион проставлен всем их типам).`,
);
console.log(`Контрольный хэш переноса (sha256): ${hash}`);
db.close();