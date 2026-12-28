#!/usr/bin/env node
/**
 * Бэкфилл заголовков периодов, перенесённых scripts/move-regions.mjs внутрь
 * родительских стран (псевдо-страны удалены, period.countryId = родитель,
 * plate_type.region = nameRu псевдо-страны), но titleRu/titleEn остались
 * плейсхолдерами «?–н.в.» → страницы родителей показывали «?–н.в.» вместо
 * названия штата/провинции/региона.
 *
 * Источники (fix(data), 2026-12-28):
 *   - audit_log action=move_region: childId/parentId/childSlug/region;
 *   - бэкап tmp/database.pre-move-regions.sqlite: id→(nameRu, nameEn) удалённых
 *     псевдо-стран и их периоды (audit не хранит ids периодов — соответствие
 *     «период был периодом удалённой псевдо-страны» берём из period.countryId
 *     псевдо-страны в бэкапе).
 *
 * Правило заполнения: у перенесённого периода titleRu/titleEn — плейсхолдер
 * («?–н.в.», пусто/NULL) → titleRu = nameRu региона (= audit region =
 * plate_type.region его типов; три источника сверяются, расхождения в отчёт),
 * titleEn = nameEn региона. Периоды с реальными титулами НЕ трогаем.
 * Периоды-плейсхолдеры родителей без источника региона (их собственные
 * периоды, не переносимые move-regions) НЕ заполняем — в отчёт (витрина
 * покажет «Без даты»/«No dates», см. usePeriodTitle на фронтенде).
 * Единообразие: у периода несколько разных plate_type.region — в отчёт.
 *
 * Запуск: node scripts/backfill-period-titles.mjs [--apply]
 *   без флага — сухой прогон (что заполнится), с --apply — запись в БД.
 *   БД/бэкап — та же конвенция путей, что у move-regions.mjs.
 * Идемпотентно: повторный прогон после --apply находит 0 плейсхолдеров.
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

// Родители, куда move-regions.mjs переносил псевдо-страны ( scope отчёта ).
const PARENT_SLUGS = [
  'united-states-of-america', 'm-xico', 'canada', 'argentina', 'uruguay',
  'ecuador', 'venezuela', 'australia', 'bahamas',
];

// Плейсхолдер = NULL/пусто/строка, начинающаяся с «?» (единственный вариант
// в БД на 2026-12-28 — «?–н.в.»; префикс «?» ловит и будущие варианты).
const isPlaceholder = (v) =>
  v == null || String(v).trim() === '' || String(v).trim().startsWith('?');

if (!fs.existsSync(BACKUP_PATH)) {
  console.error(`✗ бэкап не найден: ${BACKUP_PATH} — нечем заполнить титулы`);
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

// --- Валидация источников до каких-либо записей ---------------------------
const audits = await all(
  db,
  "SELECT entityId, detailsJsonb FROM audit_log WHERE action = 'move_region'",
);
const moves = audits.map((r) => {
  try {
    return JSON.parse(r.detailsJsonb);
  } catch {
    return null;
  }
}).filter((m) => m && m.childId && m.parentId);
if (!moves.length) {
  console.error('✗ в audit_log нет записей move_region — перенос не выполнялся?');
  db.close();
  bak.close();
  process.exit(1);
}

const childIds = [...new Set(moves.map((m) => m.childId))];
const names = await all(
  bak,
  `SELECT id, slug, nameRu, nameEn FROM country WHERE id IN (${childIds.map(() => '?').join(',')})`,
  childIds,
);
const nameById = new Map(names.map((n) => [n.id, n]));

let bad = false;
for (const id of childIds) {
  const n = nameById.get(id);
  if (!n) {
    console.error(`✗ псевдо-страна id ${id} отсутствует в бэкапе — нечем заполнить`);
    bad = true;
  } else if (!n.nameRu || !n.nameRu.trim()) {
    console.error(`✗ "${n.slug}" (id ${id}): пустой nameRu в бэкапе`);
    bad = true;
  }
}
if (bad) {
  console.error('\nБэкап не совпадает с audit_log — ничего не изменено.');
  db.close();
  bak.close();
  process.exit(1);
}

// Периоды удалённых псевдо-стран (в бэкапе) и их текущее состояние.
const bPeriods = await all(
  bak,
  `SELECT id, countryId FROM period WHERE countryId IN (${childIds.map(() => '?').join(',')})`,
  childIds,
);
const childByPeriod = new Map(bPeriods.map((p) => [p.id, p.countryId]));
const movedIds = bPeriods.map((p) => p.id);
const curPeriods = movedIds.length
  ? await all(
      db,
      `SELECT id, countryId, titleRu, titleEn FROM period WHERE id IN (${movedIds.map(() => '?').join(',')})`,
      movedIds,
    )
  : [];

const moveByChild = new Map(moves.map((m) => [m.childId, m]));

// --- Заполнение ------------------------------------------------------------
let filled = 0;
let kept = 0;
let wrongCountry = 0;
let regionMismatch = 0;
const filledLines = [];
const perParent = new Map(); // parentSlug → заполнено периодов
const issues = [];

for (const p of curPeriods) {
  const childId = childByPeriod.get(p.id);
  const move = moveByChild.get(childId);
  if (!move) continue; // теоретически невозможно; защита
  if (p.countryId !== move.parentId) {
    wrongCountry++;
    issues.push(`период ${p.id}: countryId ${p.countryId} ≠ родитель ${move.parentId} (${move.parentSlug}) из audit — пропущен`);
    continue;
  }
  const name = nameById.get(childId);
  if (move.region !== name.nameRu) {
    regionMismatch++;
    issues.push(`период ${p.id} (${move.childSlug}): audit region «${move.region}» ≠ nameRu бэкапа «${name.nameRu}»`);
  }

  const fields = [];
  const params = [];
  if (isPlaceholder(p.titleRu)) {
    fields.push('titleRu = ?');
    params.push(name.nameRu);
  }
  if (isPlaceholder(p.titleEn)) {
    fields.push('titleEn = ?');
    params.push(name.nameEn);
  }
  if (!fields.length) {
    kept++; // реальный титул — не трогаем
    continue;
  }

  // Сверка с plate_type.region типов периода (регион должен = nameRu).
  const typeRegions = await all(
    db,
    `SELECT DISTINCT region FROM plate_type WHERE periodId = ? AND region IS NOT NULL AND region <> ''`,
    [p.id],
  );
  for (const tr of typeRegions) {
    if (tr.region !== name.nameRu) {
      regionMismatch++;
      issues.push(`период ${p.id} (${move.childSlug}): plate_type.region «${tr.region}» ≠ nameRu «${name.nameRu}»`);
    }
  }

  console.log(
    `• период ${p.id} (${move.childSlug} → ${move.parentSlug}): ` +
      `titleRu «${p.titleRu ?? 'NULL'}» → «${name.nameRu}», titleEn «${p.titleEn ?? 'NULL'}» → «${name.nameEn}»`,
  );
  filledLines.push(`${p.id}|${name.nameRu}|${name.nameEn}`);
  perParent.set(move.parentSlug, (perParent.get(move.parentSlug) ?? 0) + 1);
  filled++;

  if (APPLY) {
    fields.push("updatedAt = datetime('now')");
    params.push(p.id);
    await run(`UPDATE period SET ${fields.join(', ')} WHERE id = ?`, params);
  }
}

// --- Плейсхолдеры родителей без источника региона (отчёт, не заполняем) ----
const parents = await all(
  db,
  `SELECT id, slug FROM country WHERE slug IN (${PARENT_SLUGS.map(() => '?').join(',')})`,
  PARENT_SLUGS,
);
const parentIds = parents.map((p) => p.id);
const parentSlugById = new Map(parents.map((p) => [p.id, p.slug]));
const movedSet = new Set(movedIds);
const leftovers = parentIds.length
  ? await all(
      db,
      `SELECT id, countryId FROM period
       WHERE countryId IN (${parentIds.map(() => '?').join(',')})
         AND (titleRu IS NULL OR trim(titleRu) = '' OR titleRu LIKE '?%')`,
      parentIds,
    )
  : [];
const ownLeftovers = leftovers.filter((p) => !movedSet.has(p.id));

// --- Единообразие: несколько регионов у периода (не должно быть) -----------
const multiRegion = parentIds.length
  ? await all(
      db,
      `SELECT p.id, p.countryId, COUNT(DISTINCT t.region) AS n
       FROM period p JOIN plate_type t ON t.periodId = p.id
       WHERE p.countryId IN (${parentIds.map(() => '?').join(',')})
         AND t.region IS NOT NULL AND t.region <> ''
       GROUP BY p.id HAVING n > 1`,
      parentIds,
    )
  : [];

// --- Итоги -----------------------------------------------------------------
filledLines.sort();
const hash = createHash('sha256').update(filledLines.join('\n')).digest('hex');

console.log(`\n${APPLY ? 'Применено' : 'Сухой прогон (без --apply)'}:`);
for (const [slug, n] of [...perParent.entries()].sort()) {
  console.log(`  ${slug}: заполнено периодов ${n}`);
}
console.log(
  `Итого: заполнено ${filled} периодов, реальные титулы сохранены у ${kept}, ` +
    `плейсхолдеров у родителей без источника региона: ${ownLeftovers.length} (не трогаем — витрина покажет «Без даты»).`,
);
if (wrongCountry || regionMismatch) {
  console.log(`Проблем соответствия: countryId ${wrongCountry}, region/nameRu ${regionMismatch}`);
}
for (const issue of issues) console.log(`  ! ${issue}`);
if (ownLeftovers.length) {
  const byParent = new Map();
  for (const p of ownLeftovers) {
    const slug = parentSlugById.get(p.countryId);
    byParent.set(slug, [...(byParent.get(slug) ?? []), p.id]);
  }
  for (const [slug, ids] of [...byParent.entries()].sort()) {
    console.log(`  · ${slug}: собственные периоды-плейсхолдеры [${ids.join(', ')}]`);
  }
}
if (multiRegion.length) {
  console.log('Нарушения единообразия (несколько регионов у периода):');
  for (const m of multiRegion) {
    console.log(`  ! период ${m.id} (${parentSlugById.get(m.countryId) ?? m.countryId}): ${m.n} регионов`);
  }
} else {
  console.log('Единообразие: у всех периодов родителей не более одного региона — ок.');
}
console.log(`Контрольный хэш заполнения (sha256): ${hash}`);
db.close();
bak.close();