#!/usr/bin/env node
/**
 * Сборка карты континентов для главной (28.12, решение пользователя: «карта,
 * контуры соответствуют реальным»). Реальные контуры: world-atlas
 * (Natural Earth 110m) + world-countries (ISO ccn3 → регион). Страны сливаются
 * в силуэт континента (topojson.merge — точная береговая линия), проецируются
 * d3.geoNaturalEarth1 и сохраняются как SVG-пути в apps/frontend/utils/.
 *
 * Dev-зависимости (d3-geo, topojson-client, world-atlas, world-countries) —
 * только для сборки, в бандл фронта НЕ попадают: фронт импортирует готовый JSON.
 *
 * Запуск: node scripts/build-world-map.mjs
 * Регион → код каталога: Americas→am, Europe→eu, Africa→af, Asia→as,
 * Oceania→oc; Antarctic и нераспознанные — пропускаются. Россия/Egypt/etc —
 * по данным ISO совпадают с каталогом (russia=eu, egypt=af, greenland=am).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

import * as topojson from 'topojson-client';
import { geoNaturalEarth1, geoPath } from 'd3-geo';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'apps', 'frontend', 'utils', 'world-map-paths.json');

const REGION_TO_CODE = {
  Americas: 'am',
  Europe: 'eu',
  Africa: 'af',
  Asia: 'as',
  Oceania: 'oc',
};

const LABEL_KEYS = {
  am: 'home.mapAmericas',
  eu: 'home.mapEurope',
  af: 'home.mapAfrica',
  as: 'home.mapAsia',
  oc: 'home.mapOceania',
};

const topo = JSON.parse(
  readFileSync(require.resolve('world-atlas/countries-110m.json'), 'utf8'),
);
const countries = require('world-countries');

// ccn3 (ISO numeric, строка) → код континента каталога.
const ccnToCode = new Map();
for (const c of countries) {
  if (c.ccn3 && REGION_TO_CODE[c.region]) ccnToCode.set(c.ccn3, REGION_TO_CODE[c.region]);
}

const geometries = topo.objects.countries.geometries;
const byContinent = new Map(); // code → geometry[]
for (const g of geometries) {
  const code = ccnToCode.get(String(g.id));
  if (!code) continue; // Antarctic и нераспознанные — прочь
  const list = byContinent.get(code) ?? [];
  list.push(g);
  byContinent.set(code, list);
}

// Слияние стран континента в один силуэт (точная береговая линия без дыр
// между странами). Америки — одна запись каталога (am): сливаются вместе.
const merged = [];
for (const [code, geoms] of byContinent) {
  merged.push({ code, geometry: topojson.merge(topo, geoms) });
}

// Общая проекция для всех континентов (взаимное расположение сохраняется).
const fc = {
  type: 'FeatureCollection',
  features: merged.map((m) => ({ type: 'Feature', properties: {}, geometry: m.geometry })),
};
const projection = geoNaturalEarth1().fitExtent(
  [
    [12, 12],
    [988, 476],
  ],
  fc,
);
const pathGen = geoPath(projection);

const out = merged
  .map((m) => {
    const feature = { type: 'Feature', properties: {}, geometry: m.geometry };
    const [cx, cy] = pathGen.centroid(feature);
    return {
      code: m.code,
      labelKey: LABEL_KEYS[m.code],
      // Координаты пути до 1 знака — файл меньше вдвое, точность достаточная.
      d: pathGen(feature).replace(/-?\d+\.\d+/g, (num) => (+num).toFixed(1)),
      cx: Math.round(cx),
      cy: Math.round(cy),
    };
  })
  .sort((a, b) => a.code.localeCompare(b.code));

writeFileSync(OUT, JSON.stringify(out) + '\n');
const sizes = out.map((o) => `${o.code}:${(o.d.length / 1024).toFixed(0)}К`).join(' ');
console.log(`world-map-paths.json записан: ${out.length} континентов (${sizes})`);
