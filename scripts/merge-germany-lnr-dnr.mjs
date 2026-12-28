#!/usr/bin/env node
/**
 * Слияние ГЕРМАНИИ + дедупликация ЛНР/ДНР (задача оркестратора 2026-12-28,
 * после move-regions.mjs / merge-countries.mjs):
 *
 * A) ГЕРМАНИЯ: 7 псевдо-стран (зоны оккупации, ДВА дубля ГДР, Военные силы
 *    в Германии) → страна со слагом 'germany' (ГЕРМАНИЯ). Механика =
 *    move-regions.mjs: region = nameRu псевдо-страны; периоды → germany;
 *    псевдо удаляется; audit move_region. Дубли ГДР («ГДР (Восточная
 *    Германия)' + 'Германская Демократическая Республика') — тоже регионы
 *    Германии (разные sourceRef — разные наборы типов).
 *
 * B) ЛНР/ДНР: каждая пара имён-дублей ('ЛНР (Луганская народная республика)'
 *    + 'Луганская Народная Республика'; 'ДНР (Донецкая народная республика)'
 *    + 'Донецкая Народная Республика') → ОДНА страна. Механика =
 *    merge-countries.mjs + дедупликация периодов по годам: если у secondary
 *    есть период с ТЕМИ ЖЕ (fromYear,toYear), что у primary (напр. ДНР
 *    «2015–н.в.» у обеих записей) — его типы переезжают в период primary,
 *    дубль-период удаляется (одна сущность — без двух «2015–н.в.» на
 *    странице); иначе период просто перепривязывается к primary.
 *    primary = страна с БОЛЬШИМ числом типов (tie-break: больше периодов,
 *    затем порядок в паре). БЕЗ регионов — это одна сущность, не регион.
 *    Имена primary сливаются из secondary только в пустые поля.
 *
 * Проверено beforehand (sqlite 2026-12-28): parentCountryId и
 * country_group_member пусты для всех secondary; типы привязаны только к
 * периоду (наследуют страну через период) — удаление безопасно.
 * Идемпотентность: уже обработанные слаги видны в audit_log
 * (move_region/merge_country) — пропускаются, повторный запуск безопасен.
 *
 * Запуск: node scripts/merge-germany-lnr-dnr.mjs [--apply]
 *   без флага — сухой прогон (что переедет/удалится), с --apply — запись в БД.
 *   БД та же конвенция, что у move-regions.mjs / merge-countries.mjs.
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

// A) Германия: родитель + псевдо-страны (проверены по БД 2026-12-28).
const GERMANY = {
  parent: 'germany',
  children: [
    'american-zone-in-germany', // Германия — американская зона
    'germany-british-zone', // ГЕРМАНИЯ — британская зона
    'east-germany', // ГДР (Восточная Германия)
    'germany-french-zone', // ГЕРМАНИЯ — французская зона
    'germany-soviet-zone', // ГЕРМАНИЯ — советская зона
    'military-forces-in-germany', // Военные силы в Германии
    'german-democratic-republic', // Германская Демократическая Республика (дубль ГДР)
  ],
};

// B) ЛНР/ДНР: пары имён-дублей [A, B]; primary выбирается по числу типов.
const LNR_DNR_PAIRS = [
  ['luhansk-peoples-republic', 'luhansk-people-s-republic'],
  ['donetsk-peoples-republic', 'donetsk-people-s-republic'],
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

const typeCount = (countryId) =>
  get(
    `SELECT COUNT(t.id) AS cnt FROM plate_type t
     JOIN period p ON p.id = t.periodId WHERE p.countryId = ?`,
    [countryId],
  ).then((r) => Number(r.cnt));

const periodCount = (countryId) =>
  get('SELECT COUNT(*) AS cnt FROM period WHERE countryId = ?', [countryId]).then((r) =>
    Number(r.cnt),
  );

// --- Идемпотентность: уже перенесённые/слитые слаги -----------------------
const doneAudits = await all(
  "SELECT action, detailsJsonb FROM audit_log WHERE action IN ('move_region', 'merge_country')",
);
const alreadyDone = new Set(
  doneAudits
    .map((r) => {
      try {
        const d = JSON.parse(r.detailsJsonb);
        return d.childSlug ?? d.secondarySlug ?? null;
      } catch {
        return null;
      }
    })
    .filter(Boolean),
);

let bad = false;

// --- Валидация карты до каких-либо записей --------------------------------
const parents = await all('SELECT id, slug FROM country WHERE slug = ?', [GERMANY.parent]);
if (parents.length !== 1) {
  console.error(`✗ родитель "${GERMANY.parent}" не найден (есть ${parents.length})`);
  bad = true;
}
const germanyParentId = parents[0]?.id ?? null;

const pendingGermanChildren = [];
for (const slug of GERMANY.children) {
  const rows = await all('SELECT id, slug, nameRu FROM country WHERE slug = ?', [slug]);
  if (rows.length === 0) {
    if (!alreadyDone.has(slug)) {
      console.error(`✗ Германия: псевдо-страна "${slug}" не найдена`);
      bad = true;
    }
    continue;
  }
  pendingGermanChildren.push(rows[0]);
}

const pendingLnrDnr = [];
for (const [slugA, slugB] of LNR_DNR_PAIRS) {
  const rows = await all('SELECT * FROM country WHERE slug IN (?, ?)', [slugA, slugB]);
  if (rows.length !== 2) {
    const bothDone = rows.length === 0 && alreadyDone.has(slugA) && alreadyDone.has(slugB);
    if (!bothDone) {
      console.error(`✗ пара ${slugA}/${slugB}: страна не найдена (есть ${rows.length} из 2)`);
      bad = true;
    }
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
  pendingLnrDnr.push({ primary, secondary });
}

if (bad) {
  console.error('\nКарта не совпадает с БД — ничего не изменено.');
  db.close();
  process.exit(1);
}

// Защита от висячих ссылок (как в move-regions.mjs — проверка дешёвая).
const childIds = [
  ...pendingGermanChildren.map((r) => r.id),
  ...pendingLnrDnr.map((p) => p.secondary.c.id),
];
const orphanParents = childIds.length
  ? await all(
    `SELECT COUNT(*) AS cnt FROM country WHERE parentCountryId IN (${childIds.map(() => '?').join(',')})`,
    childIds,
  )
  : [{ cnt: 0 }];
const orphanMembers = childIds.length
  ? await all(
      `SELECT COUNT(*) AS cnt FROM country_group_member WHERE countryId IN (${childIds.map(() => '?').join(',')})`,
      childIds,
    )
  : [{ cnt: 0 }];
if (Number(orphanParents[0].cnt) > 0 || Number(orphanMembers[0].cnt) > 0) {
  console.error('✗ есть дочерние страны или членство в группах у переносимых — прервано');
  db.close();
  process.exit(1);
}

const hashLines = [];
let gPeriods = 0;
let gTypes = 0;

// --- A) Германия: move-regions механика -----------------------------------
for (const child of pendingGermanChildren) {
  if (isEmpty(child.nameRu)) {
    console.error(`✗ "${child.slug}": пустой nameRu — нечем заполнить region, прервано`);
    db.close();
    process.exit(1);
  }
  const region = child.nameRu; // значение region = русское имя псевдо-страны
  const nP = await periodCount(child.id);
  const nT = await typeCount(child.id);

  console.log(
    `• germany ← ${child.slug} (id ${child.id}, периодов ${nP}, типов ${nT}) ` +
      `→ region «${region}»`,
  );
  hashLines.push(`${child.id}:${child.slug}->${GERMANY.parent}:${region}:${nP}:${nT}`);

  if (!APPLY) {
    gPeriods += nP;
    gTypes += nT;
    continue;
  }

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
      germanyParentId,
      child.id,
    ]);
    await run('DELETE FROM country WHERE id = ?', [child.id]);
    await run(
      `INSERT INTO audit_log (actorId, action, entity, entityId, detailsJsonb, createdAt)
       VALUES (NULL, 'move_region', 'country', ?, ?, datetime('now'))`,
      [
        child.id,
        JSON.stringify({
          parentId: germanyParentId,
          parentSlug: GERMANY.parent,
          childId: child.id,
          childSlug: child.slug,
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

  gPeriods += nP;
  gTypes += nT;
}

// --- B) ЛНР/ДНР: слияние дублей + дедупликация периодов -------------------
let mPeriods = 0;
let mTypes = 0;
let mDeduped = 0;
for (const { primary, secondary } of pendingLnrDnr) {
  const p = primary.c;
  const s = secondary.c;
  mTypes += secondary.types;

  const pPeriods = await all('SELECT * FROM period WHERE countryId = ?', [p.id]);
  const sPeriods = await all('SELECT * FROM period WHERE countryId = ?', [s.id]);

  // План (только чтение): одинаковые (fromYear,toYear) → дедупликация
  // (типы в период primary, дубль-период удаляется); остальные периоды —
  // перепривязка к primary. Записи — НИЖЕ, в транзакции, только под --apply.
  const plan = [];
  let moved = 0;
  for (const sp of sPeriods) {
    const match = pPeriods.find(
      (pp) => pp.fromYear === sp.fromYear && pp.toYear === sp.toYear,
    );
    if (match) {
      const tRow = await get('SELECT COUNT(*) AS cnt FROM plate_type WHERE periodId = ?', [
        sp.id,
      ]);
      plan.push({ kind: 'dedup', spId: sp.id, matchId: match.id, types: Number(tRow.cnt) });
      mDeduped += 1;
    } else {
      plan.push({ kind: 'move', spId: sp.id });
      moved += 1;
    }
  }
  mPeriods += moved;
  const deduped = plan.filter((x) => x.kind === 'dedup');

  // Слияние имён: пустые поля primary заполняются из secondary (merge-countries).
  const nameRu = isEmpty(p.nameRu) && !isEmpty(s.nameRu) ? s.nameRu : p.nameRu;
  const nameEn = isEmpty(p.nameEn) && !isEmpty(s.nameEn) ? s.nameEn : p.nameEn;
  const continent =
    isEmpty(p.continent) && !isEmpty(s.continent) ? s.continent : p.continent;
  const fieldsChanged = nameRu !== p.nameRu || nameEn !== p.nameEn || continent !== p.continent;

  console.log(
    `• ${p.slug} (id ${p.id}, ${primary.types} типов) ← ${s.slug} (id ${s.id}, ${secondary.types} типов): ` +
      `периодов перенесено ${moved}, дедуплицировано ${deduped.length}, типов всего переехало ${secondary.types}` +
      (fieldsChanged
        ? `; nameRu=${JSON.stringify(nameRu)}, nameEn=${JSON.stringify(nameEn)}, continent=${JSON.stringify(continent)}`
        : ''),
  );
  hashLines.push(
    `${s.id}:${s.slug}->${p.slug}:merged:${moved}:${deduped.length}:${secondary.types}`,
  );

  if (!APPLY) continue;

  await run('BEGIN');
  try {
    // Шаги плана: дедупликация периодов → перепривязка остальных.
    for (const step of plan) {
      if (step.kind === 'dedup') {
        await run(
          "UPDATE plate_type SET periodId = ?, updatedAt = datetime('now') WHERE periodId = ?",
          [step.matchId, step.spId],
        );
        await run('DELETE FROM period WHERE id = ?', [step.spId]);
      } else {
        await run("UPDATE period SET countryId = ?, updatedAt = datetime('now') WHERE id = ?", [
          p.id,
          step.spId,
        ]);
      }
    }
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
          periodsMoved: moved,
          dedupedPeriods: deduped.map((d) => ({
            spId: d.spId,
            matchId: d.matchId,
            typesMoved: d.types,
          })),
          typesMoved: secondary.types,
        }),
      ],
    );
    await run('COMMIT');
  } catch (e) {
    await run('ROLLBACK');
    throw e;
  }
}

// --- Итог ------------------------------------------------------------------
hashLines.sort();
const hash = createHash('sha256').update(hashLines.join('\n')).digest('hex');

console.log(`\n${APPLY ? 'Применено' : 'Сухой прогон (без --apply)'}:`);
console.log(
  `  Германия: псевдо-стран ${pendingGermanChildren.length}, периодов переехало: ${gPeriods}, ` +
    `типов: ${gTypes} (регион проставлен всем их типам).`,
);
console.log(
  `  ЛНР/ДНР: пар ${pendingLnrDnr.length}, периодов перенесено ${mPeriods}, ` +
    `дедуплицировано периодов ${mDeduped}, типов переехало ${mTypes}.`,
);
console.log(`Контрольный хэш переноса (sha256): ${hash}`);
db.close();