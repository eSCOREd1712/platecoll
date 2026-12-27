/**
 * load-test.mjs — нагрузочный прогон platecoll (autocannon).
 *
 * Сценарии (анонимные GET, без авторизации — 2–8 rps это целевой профиль,
 * гоняем с запасом: 20 виртуальных пользователей, 15с на эндпоинт):
 *   countries  — GET /api/catalog/countries        (справочник)
 *   types      — GET /api/catalog/types            (фильтры+пагинация)
 *   showcase   — GET /api/catalog/types/:slug      (витрина-агрегат одним запросом)
 *   rates      — GET /api/rates/current            (курсы, кэш 24ч)
 *
 * Результат: docs/status/load-test.json + человекочитаемая сводка в stdout.
 * Гейт: p99 < 500ms и 0 ошибок (5xx/timeout) на каждом сценарии → "ok", иначе "fail".
 *
 * Usage: node scripts/load-test.mjs [--base http://localhost:3001] [--duration 15] [--connections 20]
 * Требует запущенного backend (npm run dev:backend:log — запускает пользователь).
 */

import autocannon from "autocannon";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const BASE = arg("base", process.env.LOADTEST_BASE ?? "http://localhost:3001");
const DURATION = Number(arg("duration", 15));
const CONNECTIONS = Number(arg("connections", 20));

// slug для showcase — берём из справочника типов, чтобы не хардкодить
async function pickTypeSlug() {
  const res = await fetch(`${BASE}/api/catalog/types?limit=1`);
  if (!res.ok) throw new Error(`/api/catalog/types недоступен: ${res.status}`);
  const data = await res.json();
  const item = Array.isArray(data) ? data[0] : data.items?.[0];
  if (!item?.slug) throw new Error("в каталоге нет ни одного типа — сначала import/seed");
  return item.slug;
}

const scenarios = (slug) => [
  { name: "countries", url: `${BASE}/api/catalog/countries` },
  { name: "types", url: `${BASE}/api/catalog/types?limit=24` },
  { name: "showcase", url: `${BASE}/api/catalog/types/${slug}` },
  { name: "rates", url: `${BASE}/api/rates/current` },
];

const runOne = (s) =>
  new Promise((resolve) => {
    autocannon(
      { url: s.url, duration: DURATION, connections: CONNECTIONS, pipelining: 1 },
      (err, result) => resolve({ name: s.name, err, result }),
    );
  });

const GATE_P99_MS = 500;

const slug = await pickTypeSlug();
console.log(`Нагрузочный прогон: base=${BASE}, ${DURATION}с/сценарий, ${CONNECTIONS} соединений, showcase=${slug}`);

const results = [];
for (const s of scenarios(slug)) {
  const { name, err, result } = await runOne(s);
  if (err || !result) {
    results.push({ name, ok: false, error: String(err) });
    continue;
  }
  const r = {
    name,
    ok: true,
    requests: result["2xx"] ?? 0,
    non2xx: (result.non2xx ?? 0),
    errors: (result.errors ?? 0),
    timeouts: (result.timeouts ?? 0),
    p50: Math.round(result.latency.p50),
    p99: Math.round(result.latency.p99),
    rps: Math.round(result.requests.average),
  };
  r.gate = r.p99 < GATE_P99_MS && r.errors === 0 && r.timeouts === 0 && r.non2xx === 0 ? "ok" : "fail";
  results.push(r);
  console.log(
    `${r.gate === "ok" ? "✅" : "❌"} ${name}: ${r.requests} req, rps ${r.rps}, p50 ${r.p50}ms, p99 ${r.p99}ms, non2xx ${r.non2xx}, errors ${r.errors}`,
  );
}

const overall = results.every((r) => r.ok && r.gate === "ok") ? "ok" : "fail";
const out = { generatedAt: new Date().toISOString(), base: BASE, durationSec: DURATION, connections: CONNECTIONS, gateP99Ms: GATE_P99_MS, overall, results };
const dir = join(ROOT, "docs", "status");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "load-test.json"), JSON.stringify(out, null, 2));
console.log(`\nГейт нагрузки: ${overall === "ok" ? "✅ ok" : "❌ fail"} → docs/status/load-test.json`);
process.exit(overall === "ok" ? 0 : 1);
