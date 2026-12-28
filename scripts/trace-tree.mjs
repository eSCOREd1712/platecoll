/**
 * trace-tree.mjs — генератор полной трассировки требований:
 * ТЗ (§9 шаги плана, §5 требования, §4 AC) → задачи (tasks/*.md) →
 * пункты «Что сделать» каждой задачи = самые мелкие задачи по коду (id NN.k).
 *
 * Источники фактов (не редактировать руками):
 *   tasks/index.md, tasks/.current, tasks/done/*.md, tasks/*.md,
 *   scripts/traceability.json (AC→задача→e2e→C4), e2e-results.json, e2e/tests/.
 * Выход: docs/traceability-tree.html (самодостаточная страница).
 * Запуск: node scripts/trace-tree.mjs
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => {
  try { return readFileSync(join(ROOT, f), "utf8"); } catch { return null; }
};

// ── Разбор задач ─────────────────────────────────────────────────────────────

function parseIndex(text) {
  const todo = [], done = [];
  let section = null;
  for (const line of text.split("\n")) {
    const h = line.match(/^##\s+(Todo|Done|NeedInfo|Errors)\b/i);
    if (h) { section = h[1].toLowerCase(); continue; }
    if (section !== "todo" && section !== "done") continue;
    const m = line.match(/^\s*-\s*\[(\d+)\.md\]\((?:done\/)?(\d+)\.md\)\s*—\s*(.+?)\s*$/);
    if (!m) continue;
    if (section === "todo") todo.push({ num: m[1], title: m[3] });
    else {
      const d = m[3].match(/\((\d{4}-\d{2}-\d{2})\)\s*$/);
      done.push({ num: m[1], title: m[3].replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, ""), date: d ? d[1] : null });
    }
  }
  return { todo, done };
}

function sectionBlock(text, name) {
  const i = text.indexOf(`## ${name}`);
  if (i === -1) return "";
  const rest = text.slice(i + name.length + 3);
  const n = rest.indexOf("\n## ");
  return (n === -1 ? rest : rest.slice(0, n)).trim();
}

function parseItems(block) {
  const items = [];
  for (const raw of block.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d+[a-z]?)\.\s+(.*)$/);
    if (m) items.push({ num: m[1], text: m[2] });
    else if (items.length && !line.startsWith(">")) items[items.length - 1].text += " " + line;
  }
  return items;
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tasks = {};
const idx = parseIndex(read("tasks/index.md"));
const currentNum = (read("tasks/.current") || "").trim().match(/(\d+)/)?.[1] ?? null;
const nums = [...idx.todo.map(t => t.num), ...idx.done.map(t => t.num)]
  .filter((v, i, a) => a.indexOf(v) === i).sort();

for (const num of nums) {
  const isDone = idx.done.find(t => t.num === num);
  const path = isDone ? `tasks/done/${num}.md` : `tasks/${num}.md`;
  const text = read(path) || "";
  const inIndex = [...idx.todo, ...idx.done].find(t => t.num === num);
  const implDate = text.match(/##\s*Реализация\s*\((\d{4}-\d{2}-\d{2})\)/)?.[1] ?? null;
  const acBlock = sectionBlock(text, "Acceptance criteria");
  const acTotal = (acBlock.match(/^-\s\[(x|X| )\]/gm) ?? []).length;
  const acChecked = (acBlock.match(/^-\s\[x\]/gim) ?? []).length;
  const status = isDone ? "done" : num === currentNum ? "current" : "todo";
  tasks[num] = {
    num, path,
    title: inIndex?.title ?? text.match(/^#\s*\d+\.\s*(.+)$/m)?.[1] ?? "",
    date: implDate ?? isDone?.date ?? null,
    status,
    items: parseItems(sectionBlock(text, "Что сделать")),
    files: sectionBlock(text, "Затрагиваемые файлы"),
    deps: sectionBlock(text, "Зависимости").split("\n")[0] || "",
    ac: { checked: acChecked, total: acTotal },
  };
}
const TASK_NUMS = Object.keys(tasks);

// ── Факты: AC и e2e ─────────────────────────────────────────────────────────

const trace = JSON.parse(read("scripts/traceability.json"));
const e2eResults = JSON.parse(read("e2e-results.json") || "{}");
const acByTask = {};
for (const ac of trace.acceptanceCriteria) {
  (acByTask[ac.task] ??= []).push({
    id: ac.id, text: ac.text, e2eSpec: ac.e2eSpec,
    c4: ac.c4 ? `${ac.c4.container} / ${ac.c4.component}` : "",
    e2e: ac.e2eSpec
      ? existsSync(join(ROOT, "e2e/tests", ac.e2eSpec))
        ? (e2eResults[ac.e2eSpec] === "passed" ? "passed" : "failed")
        : "missing"
      : null,
  });
}
// AC закрыт, если его задача сделана
const acDone = (ac) => tasks[ac.taskNum]?.status === "done";
for (const list of Object.values(acByTask)) for (const a of list) a.taskNum = a.task ?? "";
// traceability.json хранит поле task; продублируем для acDone
for (const ac of trace.acceptanceCriteria) { ac.taskNum = ac.task; }
const AC_LIST = trace.acceptanceCriteria.map(ac => ({
  ...ac,
  c4: ac.c4 ? `${ac.c4.container} / ${ac.c4.component}` : "",
  e2e: ac.e2eSpec
    ? existsSync(join(ROOT, "e2e/tests", ac.e2eSpec))
      ? (e2eResults[ac.e2eSpec] === "passed" ? "passed" : "failed")
      : "missing"
    : null,
}));

// ── Курированный маппинг ТЗ → задачи (по содержимому задач и зависимостям) ──

const VIEWS = [
  {
    key: "plan", title: "§9 План ТЗ — шаги → задачи → код",
    hint: "Каждый шаг плана ТЗ §9 раскрывается в задачи, каждая задача — в пункты «Что сделать» (мелкие задачи по коду, id NN.k).",
    nodes: [
      { id: "§9.1", text: "Инициализация проекта из каркаса + репозиторий + базовая настройка качества", tasks: ["01", "17"] },
      { id: "§9.2", text: "Аналитика набора параметров справочника → схема атрибутов", tasks: ["02"], note: "результат — docs/catalog-analytics.md; схема утверждена пользователем 26.12" },
      { id: "§9.3", text: "Модуль каталога: сущности + CRUD + админка + фото-эталон", tasks: ["02", "03", "12"] },
      { id: "§9.4", text: "Парсер-импорт worldlicenseplates.com (+ avtonomer) с идемпотентностью", tasks: ["04", "12"] },
      { id: "§9.5", text: "Модуль коллекций: экземпляры, фото 1–2, статусы, уникальность", tasks: ["05", "12"] },
      { id: "§9.6", text: "Витрина на странице типа + объявления «продам» + конверсия валют", tasks: ["03", "06", "11", "12"] },
      { id: "§9.7", text: "ЛК: профиль, публичный профиль, внутренние сообщения", tasks: ["08", "11", "12"] },
      { id: "§9.8", text: "Регистрация с подтверждением email + SMTP", tasks: ["07"] },
      { id: "§9.9", text: "Редкость: автопересчёт + ручной override админа", tasks: ["09", "20"] },
      { id: "§9.10", text: "Локализация RU/EN + автоматический перевод контента", tasks: ["10", "12"] },
      { id: "§9.11", text: "Обратная связь (админка + email)", tasks: ["08", "12"] },
      { id: "§9.12", text: "Заготовка «оплаты»", tasks: [], excluded: true, note: "ИСКЛЮЧЕНО из MVP решением пользователя 2026-12-26 (ТЗ §6)" },
      { id: "§9.13", text: "E2E-тесты + деплой на 157.228.170.91 + platecoll.ru", tasks: ["13", "14", "16"] },
    ],
  },
  {
    key: "req", title: "§5 Функциональные требования → задачи → код",
    hint: "Каждое функциональное требование ТЗ §5.1–5.9 и реализующие его задачи.",
    nodes: [
      { id: "§5.1", text: "Справочник (каталог): иерархия, атрибуты, фото-эталон, категории, поиск/фильтры, admin CRUD", tasks: ["02", "03", "04", "11", "12", "13"] },
      { id: "§5.2", text: "Коллекции пользователей: экземпляры, статусы, уникальность, ЛК-списки", tasks: ["02", "05", "12", "13"] },
      { id: "§5.3", text: "Витрина и объявления: разделы, курс (админ|ЦБ)×(1+%), без перезапуска", tasks: ["03", "06", "11", "12", "13"] },
      { id: "§5.4", text: "Редкость 0–10: автопересчёт, приоритет ручного значения", tasks: ["03", "09", "20", "12"] },
      { id: "§5.5", text: "Пользователи и ЛК: регистрация+активация, профиль, публичный профиль, роли", tasks: ["07", "11", "12", "13"] },
      { id: "§5.6", text: "Сообщения и обратная связь", tasks: ["08", "12", "13"] },
      { id: "§5.7", text: "Локализация: RU по умолчанию, EN-переключение, машинный перевод контента", tasks: ["10", "11", "12"] },
      { id: "§5.8", text: "Импорт: источники, dry-run/apply, без автосинхронизаций", tasks: ["04", "12", "13"] },
      { id: "§5.9", text: "Админка: каталог, импорт, фидбек, редкость, настройки валюты, аудит", tasks: ["12", "20", "03", "04"] },
    ],
  },
];

// ── Статистика ──────────────────────────────────────────────────────────────

const isStruck = (it) => /~~/.test(it.text) && /ПЕРЕНЕСЕНО|ИСКЛЮЧЕНО/.test(it.text);
const allItems = TASK_NUMS.flatMap(n => tasks[n].items.filter(i => !isStruck(i)).map(i => ({ task: n, ...i })));
const doneItems = allItems.filter(i => tasks[i.task].status === "done");
const doneTasks = TASK_NUMS.filter(n => tasks[n].status === "done").length;
const acCovered = AC_LIST.filter(a => tasks[a.task]?.status === "done").length;
const e2eSpecs = AC_LIST.filter(a => a.e2eSpec);
const e2ePassed = e2eSpecs.filter(a => a.e2e === "passed").length;

// ── Рендер ──────────────────────────────────────────────────────────────────





// ── Диаграмма потоков (SVG) ─────────────────────────────────────────────────

// Порядок задач — первое появление в шагах §9 (логический поток слева направо)
const FLOW_STEPS = VIEWS[0].nodes.filter(n => !n.excluded);
const EXCLUDED = VIEWS[0].nodes.filter(n => n.excluded);
const TASK_ORDER = [];
for (const nd of FLOW_STEPS) for (const t of nd.tasks) if (!TASK_ORDER.includes(t)) TASK_ORDER.push(t);

const trunc = (s, n) => { const t = s.replace(/[*`~]/g, "").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
// перенос с учётом префиксов: 1-я строка несёт «§9.X » (5 симв.), остальные «   » (3)
const wrapLines = (s, first, rest) => { const words = trunc(s, 130).split(/\s+/); const lines = [""]; let cap = first; for (const w of words) { if ((lines.at(-1) + " " + w).trim().length > cap) { lines.push(w); cap = rest; } else lines[lines.length - 1] = (lines.at(-1) + " " + w).trim(); } return lines.slice(0, 5); };

const COL = { x0: 10, w0: 250, x1: 350, w1: 300, x2: 790, w2: 450 };
const IT_H = 28, T_H = 30, GAP_T = 20, GAP_IT = 3;

// 1) вертикальная раскладка задач и их пунктов
let y = 60;
for (const num of TASK_ORDER) {
  const t = tasks[num];
  const n = t.items.length;
  const top = y;
  t.itemYs = t.items.map((_, k) => top + T_H + 6 + k * (IT_H + GAP_IT));
  t.top = top;
  t.bottom = n ? t.itemYs.at(-1) + IT_H : top + T_H;
  t.cy = (t.top + t.bottom) / 2;
  y = t.bottom + GAP_T;
}
let flowH = y + 30;

// 2) узлы требований центрируются между своими задачами
// 2b) узлы с общими задачами (§9.7 и §9.11 → 08+12) центрируются в одно место и
// слипаются: идём сверху вниз и раздвигаем так, чтобы узел+метрика не налезали на предыдущий
const layoutSteps = (nodes) => {
  for (const nd of nodes) {
    const ys = nd.tasks.map(t => [tasks[t].top, tasks[t].bottom]);
    nd.cy = ys.length ? (ys[0][0] + ys.at(-1)[1]) / 2 : flowH / 2;
    nd.lines = wrapLines(nd.text, 30, 32);
    nd.h = Math.max(34, nd.lines.length * 15 + 16);
  }
  let end = -Infinity;
  for (const nd of [...nodes].sort((a, b) => a.cy - b.cy)) {
    const half = nd.h / 2;
    nd.cy = Math.max(nd.cy, end + 6 + half);
    end = nd.cy + half + 13; // низ узла + строка метрики
  }
  return end;
};
flowH = Math.max(flowH, layoutSteps(FLOW_STEPS) + 60);
const FLOW_REQ = VIEWS[1].nodes; // разрез §5 — те же задачи, другая колонка корней
flowH = Math.max(flowH, layoutSteps(FLOW_REQ) + 60);

const stColor = (s) => s === "done" ? "#059669" : s === "current" ? "#d97706" : "#94a3b8";
const stFill = (s) => s === "done" ? "#ecfdf5" : s === "current" ? "#fffbeb" : "#f8fafc";

// стрелка-безье: горизонтальный выход из источника, горизонтальный вход в цель,
// симметричная beam-кривая (одна вертикальная направляющая в середине) + наконечник;
// конец укорочен на 2px, чтобы наконечник касался края коробки, а не втыкался в неё.
// Обёртка .eg содержит широкий невидимый hit-путь — удобно наводить, hover подсвечивает
const arrow = (x1, y1, x2, y2, cls) => {
  const mx = (x1 + x2) / 2;
  const m = cls.includes("e-done") ? "arr-g" : "arr-s";
  const d = `M${x1 + 1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`;
  return `<g class="eg"><path class="hit" d="${d}"/><path class="edge ${cls}" marker-end="url(#${m})" d="${d}"/></g>`;
};

// Метрики достаточности декомпозиции (критерии на панели под диаграммой):
// 1) прямое покрытие — у каждого шага §9 есть листья (пункты кода);
// 2) обратное — все AC привязаны к задачам, сквозные задачи перечислены явно (сирот нет);
// 3) верифицируемость — каждый AC имеет проверку (e2e passed / появится в задаче 13–14 / арх.гарантия)
for (const nd of [...FLOW_STEPS, ...FLOW_REQ]) {
  const acSet = new Map();
  nd.items = 0;
  for (const t of new Set(nd.tasks)) {
    nd.items += tasks[t].items.length;
    for (const a of (acByTask[t] ?? [])) acSet.set(a.id, a);
  }
  nd.acs = [...acSet.values()];
  nd.e2eOk = nd.acs.filter(a => a.e2e === "passed").length;
  nd.noLeaves = nd.items === 0;
}
const acPassed = AC_LIST.filter(a => a.e2e === "passed").length;
const acPlanned = AC_LIST.filter(a => a.e2e === "missing" || a.e2e === "failed"); // проверка появится (задача 13/14)
const acArch = AC_LIST.filter(a => a.e2e === null);   // негативные/арх. гарантии — без e2e легально
const acNoTask = AC_LIST.filter(a => !a.task);
const coveredTasks = new Set(FLOW_STEPS.flatMap(n => n.tasks));
const supportTasks = TASK_NUMS.filter(n => !coveredTasks.has(n)); // сквозные: инфраструктура/polish, к §9 не привязаны
const stepsWithoutLeaves = FLOW_STEPS.filter(n => n.noLeaves).length;

let edgesTask = "", g1 = "", g2 = "";

// прицел — центр КОРОБКИ задачи (t.top+T_H/2), а не центр блока задачи+пункты:
// коробка задачи высотой T_H лежит наверху блока, cy блока даёт стрелки «в пустоту»
for (const num of TASK_ORDER) {
  const t = tasks[num];
  const sy = t.top + T_H / 2;
  for (const iy of t.itemYs) edgesTask += arrow(COL.x1 + COL.w1, sy, COL.x2, iy + IT_H / 2, t.status === "done" ? "e-done" : "");
}

// слой корней требований (свой для каждого разреза: §9 план / §5 требования):
// рёбра корень→задача + узлы с метриками «листья · AC · e2e»
const rootLayer = (nodes, cap, withExcluded) => {
  let ed = "", g = "";
  for (const nd of nodes) {
    for (const t of new Set(nd.tasks)) ed += arrow(COL.x0 + COL.w0, nd.cy, COL.x1, tasks[t].top + T_H / 2, nd.tasks.every(x => tasks[x].status === "done") ? "e-done" : "");
  }
  g += `<text x="${COL.x0}" y="34" class="colcap">${cap}</text>`;
  nodes.forEach((nd) => {
    const ty = nd.cy - nd.h / 2;
    g += `<rect x="${COL.x0}" y="${ty}" width="${COL.w0}" height="${nd.h}" rx="9" class="n-tz${nd.noLeaves ? " n-out" : ""}"/>`;
    nd.lines.forEach((ln, k) => { g += `<text x="${COL.x0 + 10}" y="${nd.cy - (nd.lines.length - 1) * 7.5 + k * 15 + 5}" class="t-tz">${k === 0 ? `<tspan class="sid">${nd.id}</tspan> ` : "   "}${esc(ln)}</text>`; });
    g += `<text x="${COL.x0 + 10}" y="${ty + nd.h + 13}" class="t-metric"${nd.noLeaves ? ' style="fill:var(--red)"' : ""}>листья ${nd.items} · AC ${nd.acs.length} · e2e ${nd.e2eOk}/${nd.acs.length}${nd.noLeaves ? " · ДЫРА!" : ""}</text>`;
  });
  if (withExcluded) EXCLUDED.forEach(nd => {
    g += `<rect x="${COL.x0}" y="${flowH - 70}" width="${COL.w0}" height="34" rx="9" class="n-tz n-out"/><text x="${COL.x0 + 10}" y="${flowH - 48}" class="t-tz"><tspan class="sid">${nd.id}</tspan> ${esc(trunc(nd.text, 30))} 🚫</text>`;
  });
  return { ed, g };
};
const L9 = rootLayer(FLOW_STEPS, "ТЗ §9 — план (шаги)", true);
const L5 = rootLayer(FLOW_REQ, "ТЗ §5 — функциональные требования", false);

// колонка 1: задачи
for (const num of TASK_ORDER) {
  const t = tasks[num];
  const st = stColor(t.status);
  g1 += `<rect x="${COL.x1}" y="${t.top}" width="${COL.w1}" height="${T_H}" rx="8" class="n-task" style="fill:${stFill(t.status)};stroke:${st}"/>`;
  g1 += `<text x="${COL.x1 + 10}" y="${t.top + 20}" class="t-task"><tspan style="fill:${st};font-weight:700">${num}</tspan> ${esc(trunc(t.title, 34))} ${t.status === "done" ? "✅" : t.status === "current" ? "🔨" : "⬜"}</text>`;
}

// колонка 2: мелкие задачи кода — статус пункта = статус его задачи:
// done ✅ (зелёная) · in progress 🔨 (оранжевая, только у активной задачи) · in queue ⬜ (серая)
// зачёркнутые (перенесённые) не красятся — они вне работы
const stIt = (t, struck) => struck ? { cls: "", tag: "", lab: "" }
  : t.status === "done" ? { cls: "it-done", tag: "st-done", lab: "✅ done" }
  : t.status === "current" ? { cls: "it-cur", tag: "st-cur", lab: "🔨 in progress" }
  : { cls: "it-queue", tag: "st-queue", lab: "⬜ in queue" };
for (const num of TASK_ORDER) {
  const t = tasks[num];
  t.items.forEach((it, k) => {
    const struck = isStruck(it);
    const iy = t.itemYs[k];
    const s = stIt(t, struck);
    const labX = COL.x2 + COL.w2 - 8;
    g2 += `<g class="it${struck ? " it-struck" : ""}" ${struck ? "opacity=.55" : ""}><rect x="${COL.x2}" y="${iy}" width="${COL.w2}" height="${IT_H}" rx="7" class="n-it ${s.cls}"/>
      <text x="${COL.x2 + 9}" y="${iy + 19}" class="t-it"><tspan class="iid">${num}.${k + 1}</tspan> ${esc(trunc(it.text, 50))}</text>
      ${s.lab ? `<text x="${labX}" y="${iy + 19}" text-anchor="end" class="st-it ${s.tag}">${s.lab}</text>` : ""}
      <title>${esc(it.text)}</title></g>`;
  });
}

const statsFlow = `
  <div class="summary">
    <div class="sum"><b>${doneTasks}/${TASK_NUMS.length}</b><span>задач done</span></div>
    <div class="sum"><b>${doneItems.length}/${allItems.length}</b><span>мелких задач кода</span></div>
    <div class="sum"><b>${acCovered}/${AC_LIST.length}</b><span>AC покрыто (ТЗ §4)</span></div>
    <div class="sum"><b>${e2ePassed}/${e2eSpecs.length}</b><span>e2e passed</span></div>
    <div class="sum"><b>${TASK_NUMS.filter(n => tasks[n].status === "current").join(", ") || "—"}</b><span>в работе</span></div>
  </div>`;

const svgW = COL.x2 + COL.w2 + 20;
const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>platecoll — трассировка требований: диаграмма потоков</title>
<style>
  :root{
    --bg:#f4f6fa; --card:#ffffff; --ink:#1a2332; --muted:#64748b;
    --accent:#2563eb; --accent-soft:#dbeafe; --green:#059669; --green-soft:#d1fae5;
    --orange:#d97706; --orange-soft:#fef3c7; --purple:#7c3aed; --purple-soft:#ede9fe;
    --red:#dc2626; --red-soft:#fee2e2; --border:#e2e8f0; --radius:14px;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:32px 16px;line-height:1.45}
  .wrap{max-width:1280px;margin:0 auto}
  h1{font-size:26px;margin-bottom:4px}
  .sub{color:var(--muted);font-size:14px;margin-bottom:20px}
  .summary{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:20px}
  .sum{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:10px 16px;box-shadow:0 1px 3px rgba(16,24,40,.06)}
  .sum b{font-size:20px}
  .sum span{color:var(--muted);font-size:12px;display:block}
  .diagram{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:0 1px 3px rgba(16,24,40,.06);padding:10px;overflow:auto}
  svg{display:block;min-width:${svgW}px}
  .tabs{display:flex;gap:8px;margin-bottom:12px;align-items:center;flex-wrap:wrap}
  .tab{padding:7px 14px;border-radius:10px;border:1px solid var(--border);background:var(--card);cursor:pointer;font-size:13px;color:var(--muted)}
  .tab.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .t-hint{color:var(--muted);font-size:11.5px}
  .layer{visibility:hidden}.layer.on{visibility:visible}
  .n-tz{fill:var(--accent-soft);stroke:var(--accent);stroke-width:1.2}
  .n-tz.n-out{fill:var(--red-soft);stroke:var(--red);stroke-dasharray:4 3}
  .t-tz{font-size:12px;fill:var(--ink)}
  .sid{fill:var(--accent);font-weight:700;font-family:ui-monospace,Menlo,monospace}
  .n-task{stroke-width:1.3}
  .t-task{font-size:12.5px;fill:var(--ink)}
  .n-it{fill:#f8fafc;stroke:var(--border);stroke-width:1}
  .n-it.it-done{fill:var(--green-soft);stroke:#a7f3d0}
  .n-it.it-cur{fill:var(--orange-soft);stroke:#fcd34d}
  .n-it.it-queue{fill:#f8fafc;stroke:var(--border)}
  .t-it{font-size:11.5px;fill:var(--ink)}
  .st-it{font-size:10px;font-family:ui-monospace,Menlo,monospace}
  .st-done{fill:var(--green)}
  .st-cur{fill:var(--orange)}
  .st-queue{fill:#94a3b8}
  .iid{fill:var(--purple);font-weight:700;font-family:ui-monospace,Menlo,monospace}
  .it-struck .t-it{text-decoration:line-through}
  .edge{fill:none;stroke:#cbd5e1;stroke-width:1.2;transition:stroke .12s,stroke-width .12s}
  .edge.e-done{stroke:#86efac}
  .eg{cursor:pointer}
  /* подсветка — класс .hl вешает JS (ближайшая к курсору кривая): CSS :hover в плотных
     веерах ловит верхний hit-путь соседа, а не целевую линию */
  .eg .hit{fill:none;stroke:transparent;stroke-width:10;pointer-events:stroke}
  .eg.hl .edge{stroke-width:2.6}
  .eg.hl .edge.e-done{stroke:#059669;filter:drop-shadow(0 0 3px rgba(5,150,105,.55))}
  .eg.hl .edge:not(.e-done){stroke:#475569;filter:drop-shadow(0 0 3px rgba(71,85,105,.5))}
  .colcap{font-size:12px;font-weight:700;fill:var(--muted);text-transform:uppercase;letter-spacing:.4px}
  .t-metric{font-size:10.5px;fill:var(--muted);font-family:ui-monospace,Menlo,monospace}
  .suff{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;margin-top:16px;box-shadow:0 1px 3px rgba(16,24,40,.06)}
  .suff h2{font-size:15px;margin-bottom:10px}
  .suff table{width:100%;border-collapse:collapse;font-size:12.5px}
  .suff td{padding:6px 8px;border-top:1px solid var(--border);vertical-align:top}
  .suff td:first-child{white-space:nowrap}
  .verdict{font-size:13px;padding:8px 12px;border-radius:10px;margin-bottom:10px}
  .verdict.ok{background:var(--green-soft);color:var(--green)}
  .verdict.warn{background:var(--orange-soft);color:var(--orange)}
  .legend{color:var(--muted);font-size:12px;margin:16px 2px 8px}
  footer{color:var(--muted);font-size:11px;margin-top:12px}
  code{background:var(--accent-soft);padding:1px 5px;border-radius:5px;font-size:11px;font-family:ui-monospace,Menlo,monospace}
</style>
</head>
<body>
<div class="wrap">
  <h1>Трассировка требований: ТЗ → задачи → код</h1>
  <div class="sub">platecoll · диаграмма потоков: шаги плана ТЗ §9 → задачи → мелкие задачи кода (пункты «Что сделать», id NN.k) · сгенерировано ${new Date().toLocaleString("ru-RU")} скриптом scripts/trace-tree.mjs</div>
  ${statsFlow}
  <div class="tabs">
    <button class="tab on" data-layer="l9">Разрез §9: план (13 шагов)</button>
    <button class="tab" data-layer="l5">Разрез §5: функциональные требования (5.1–5.9)</button>
    <span class="t-hint">§9 сводит воедино требования §5 — это разные срезы одного потока; AC §4 — в панели «Достаточность» ниже (e2e по каждому)</span>
  </div>
  <div class="diagram">
  <svg width="${svgW}" height="${flowH}" viewBox="0 0 ${svgW} ${flowH}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Диаграмма потоков трассировки">
    <defs>
      <marker id="arr-g" viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#86efac"/></marker>
      <marker id="arr-s" viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#94a3b8"/></marker>
    </defs>
    <g id="layer-l9" class="layer on">
      <text x="${COL.x1}" y="34" class="colcap">Задачи (tasks/*.md)</text>
      <text x="${COL.x2}" y="34" class="colcap">Мелкие задачи кода («Что сделать»)</text>
      ${L9.ed}${edgesTask}${L9.g}${g1}${g2}
    </g>
    <g id="layer-l5" class="layer">
      <text x="${COL.x1}" y="34" class="colcap">Задачи (tasks/*.md)</text>
      <text x="${COL.x2}" y="34" class="colcap">Мелкие задачи кода («Что сделать»)</text>
      ${L5.ed}${edgesTask}${L5.g}${g1}${g2}
    </g>
  </svg>
  </div>
  <div class="suff">
    <h2>Достаточна ли декомпозиция, чтобы покрыть все бизнес-требования?</h2>
    <div class="verdict ${stepsWithoutLeaves === 0 && acNoTask.length === 0 ? "ok" : "warn"}">${
      stepsWithoutLeaves === 0 && acNoTask.length === 0
        ? `ДА (с оговорками ниже): дыр прямого покрытия нет — у каждого шага §9 есть пункты кода; сирот-AC нет (${acNoTask.length} = 0).`
        : `НЕТ: дыр ${stepsWithoutLeaves}, AC без задачи: ${acNoTask.length} — декомпозировать дальше.`
    }</div>
    <table>
      <tr><td><b>1. Прямое покрытие</b><br>требование → код</td><td>У каждого шага §9 есть листья-пункты («листья N» под узлами, красный бейдж при 0). Дыр: <b>${stepsWithoutLeaves}</b> из ${FLOW_STEPS.length}.<br>Итого: ${allItems.length} пунктов кода (done: ${doneItems.length}) покрывают ${TASK_NUMS.length} задач во всех ${FLOW_STEPS.length} шагах.</td></tr>
      <tr><td><b>2. Обратное покрытие</b><br>код → требование (нет сирот)</td><td>Каждый AC §4 привязан к задаче (${AC_LIST.length}/${AC_LIST.length}, сирот: <b>${acNoTask.length}</b>). Сквозные задачи вне шагов §9 (инфраструктура/polish, не бизнес-требования, а качество): ${supportTasks.join(", ") || "нет"} — у них свой смысл работ (гейты, E2E, деплой), к бизнес-требованиям не привязываются.</td></tr>
      <tr><td><b>3. Верифицируемость</b><br>требование → проверка</td><td>e2e passed: <b>${acPassed}</b>/${AC_LIST.length}. Проверка планируется (задачи 13–14): ${acPlanned.length} → ${acPlanned.map(a => a.id).join(", ") || "—"}. Архитектурные/негативные гарантии (e2e не применим, закрываются ревью/конфигом): ${acArch.length} → ${acArch.map(a => a.id).join(", ") || "—"}.<br>Правило: AC считается покрытым не кодом, а проверкой; «нет проверки» легально только для негативных требований (напр. «автосинхронизаций нет» — AC-14) и явно помечено.</td></tr>
      <tr><td><b>4. Атомарность листьев</b></td><td>Лист = один проверяемый артефакт (коммит + тест). Если пункт нельзя проверить одним прогоном — резать дальше. Признак нарушения в этом репо: пункт без связи с e2e/unit и без готового кода — пересматривать при закрытии задачи.</td></tr>
    </table>
  </div>
  <div class="legend">
    Стрелки: зелёные — обе стороны done · серые — есть незавершённые. Узлы задач: ✅ done (зелёный), 🔨 в работе (оранжевый), ⬜ в очереди (серый). Пункты кода: ✅ done (зелёная плашка), 🔨 in progress (оранжевая — только у активной задачи), ⬜ in queue (серая); статус пункта наследуется от его задачи. Красный пунктир шага §9 — ДЫРА (нет пунктов кода).
    Полный текст пункта — навести мышь (tooltip); зачёркнутые — перенесено в другую задачу.
  </div>
  <footer>Файлы генерируются из фактов репозитория. Обновить: <code>node scripts/trace-tree.mjs</code>. Источники: tasks/index.md, tasks/.current, scripts/traceability.json, e2e-results.json.</footer>
</div>
<script>
  document.querySelectorAll('.tab[data-layer]').forEach(t => t.addEventListener('click', () => {
    document.querySelectorAll('.tab[data-layer]').forEach(x => x.classList.remove('on'));
    t.classList.add('on');
    document.querySelectorAll('.layer').forEach(l => l.classList.toggle('on', l.id === 'layer-' + t.dataset.layer));
    hlSet(null);
  }));
  // подсветка стрелки, ближайшей к курсору: CSS :hover перехватывается верхними hit-путями
  // в плотных веерах, поэтому ищем ближайшую кривую геометрически (кеш точек в координатах SVG)
  const svgEl = document.querySelector('svg');
  let curves = [];
  (function buildCurves() {
    const cache = new Map(); // путь → точки (один раз; пути в обоих слоях совпадают по геометрии)
    document.querySelectorAll('.layer .eg').forEach(g => {
      const edge = g.querySelector('.edge');
      if (!cache.has(edge)) {
        const L = edge.getTotalLength();
        const pts = [];
        for (let k = 0; k <= 24; k++) { const p = edge.getPointAtLength(L * k / 24); pts.push(p.x, p.y); }
        cache.set(edge, pts);
      }
      curves.push({ g, pts: cache.get(edge), layer: g.closest('.layer') });
    });
  })();
  let hlCur = null;
  function hlSet(g) {
    if (hlCur === g) return;
    if (hlCur) hlCur.classList.remove('hl');
    hlCur = g;
    if (g) g.classList.add('hl');
  }
  svgEl.addEventListener('mousemove', (ev) => {
    const m = svgEl.getScreenCTM(); if (!m) return;
    const inv = m.inverse();
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(inv);
    let best = null, bestD = 14 * 14;
    for (const c of curves) {
      if (!c.layer.classList.contains('on')) continue;
      const a = c.pts;
      for (let k = 0; k < a.length; k += 2) {
        const dx = a[k] - pt.x, dy = a[k + 1] - pt.y;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = c.g; }
      }
    }
    hlSet(best);
  });
  svgEl.addEventListener('mouseleave', () => hlSet(null));
</script>
</body>
</html>`;

writeFileSync(join(ROOT, "docs", "traceability-tree.html"), html);
console.log(`OK: docs/traceability-tree.html · задач ${TASK_NUMS.length}, мелких задач ${allItems.length} (done ${doneItems.length}), AC ${acCovered}/${AC_LIST.length}, e2e ${e2ePassed}/${e2eSpecs.length}`);
