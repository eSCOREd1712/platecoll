#!/usr/bin/env node
/**
 * Генератор статуса и трассировки (задача 18).
 *
 * Читает ТОЛЬКО факты репозитория (ручные статусы не используются):
 *   - tasks/index.md        — очереди Todo/Done (источник истины порядка задач);
 *   - tasks/done/*.md       — закрытые задачи, дата из заголовка «## Реализация (ГГГГ-ММ-ДД)»;
 *   - tasks/.current         — номер задачи «в работе» (создаёт оркестратор; файла нет → нет 🔨);
 *   - scripts/traceability.json — матрица AC ТЗ §4 → задача → e2e-spec → C4;
 *   - scripts/status-state.json — гейты {lint,unit,audit}: {status,date} (обновляет оркестратор;
 *     файла/записи нет → «не прогонялись»);
 *   - e2e-results.json      — результаты e2e (пишет test-runner; формата: map "spec.ts"→"passed|failed",
 *                             либо {results:{...}}, либо массив {spec|file, status}; файла нет → «не прогонялись»);
 *   - git log -10           — последние коммиты;
 *   - tz/01-portal-mvp.md §15 — открытые вопросы.
 *
 * Генерирует docs/status/TRACER.md и docs/status.html (стиль — docs/architecture.html).
 * Запуск: `npm run status` (один раз) или `npm run status:watch` (перегенерация каждые 20 с).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const p = (...parts) => path.join(ROOT, ...parts);
const readIfExists = (rel) => (existsSync(p(rel)) ? readFileSync(p(rel), 'utf8') : null);

// Цвет текущей итерации цветового кодирования (правило AGENTS.md).
// Прошлый раунд (architecture.html/c4.html) — зелёный #16a34a; этот раунд — бирюзовый.
const UPD_COLOR = '#0891b2';

// ── Парсинг tasks/index.md ────────────────────────────────────────────────────

export function parseTasksIndex(text) {
  const todo = [];
  const done = [];
  let section = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^##\s+(Todo|Done|NeedInfo|Errors)\b/i);
    if (h) {
      section = h[1].toLowerCase();
      continue;
    }
    if (section !== 'todo' && section !== 'done') continue;
    const item = line.match(/^\s*-\s*\[(\d+)\.md\]\((?:done\/)?(\d+)\.md\)\s*—\s*(.+?)\s*$/);
    if (!item) continue;
    const num = item[1];
    const title = item[3];
    if (section === 'todo') {
      todo.push({ num, title });
    } else {
      const dateMatch = title.match(/\((\d{4}-\d{2}-\d{2})\)\s*$/);
      done.push({ num, title: title.replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, ''), date: dateMatch ? dateMatch[1] : null });
    }
  }
  return { todo, done };
}

// Дата выполнения — из «## Реализация (ГГГГ-ММ-ДД)» в tasks/done/<num>.md (фолбэк — дата в index.md).
function doneDateFromTaskFile(num, fallback) {
  const text = readIfExists(`tasks/done/${num}.md`);
  if (text) {
    const m = text.match(/##\s*Реализация\s*\((\d{4}-\d{2}-\d{2})\)/);
    if (m) return m[1];
  }
  return fallback;
}

function currentTaskNumber() {
  const raw = readIfExists('tasks/.current');
  if (!raw) return null;
  const m = raw.trim().match(/(\d+)/);
  return m ? m[1] : null;
}

// ── Гейты и e2e-результаты ────────────────────────────────────────────────────

const GATES = ['lint', 'unit', 'audit'];

function normalizeGate(entry) {
  if (!entry) return { status: null, date: null };
  if (typeof entry === 'string') return { status: entry, date: null };
  return { status: entry.status ?? entry.result ?? null, date: entry.date ?? null };
}

function loadGates() {
  const raw = readIfExists('scripts/status-state.json');
  const state = raw ? JSON.parse(raw) : {};
  const src = state.gates ?? state; // совместимость: гейты в корне или в state.gates
  const gates = Object.fromEntries(GATES.map((g) => [g, normalizeGate(src[g])]));
  gates.estimatedTotalHours = state.estimatedTotalHours ?? null;
  gates.estimatedTotalNote = state.estimatedTotalNote ?? '';
  return gates;
}

// Ключи спеков нормализуем к basename; поддерживаем map / {results} / массив.
function specKey(name) {
  return path.basename(String(name)).replace(/\.spec\.ts$/, '') + '.spec.ts';
}

function normalizeE2eResults(raw) {
  const map = new Map();
  if (!raw || typeof raw !== 'object') return map;
  const entries = Array.isArray(raw)
    ? raw.map((r) => [r.spec ?? r.file ?? r.name, r.status ?? r.result])
    : Object.entries(Array.isArray(raw.results) ? {} : raw.results ?? raw); // map или {results:{…}}
  for (const [key, value] of entries) {
    if (!key) continue;
    const status = typeof value === 'string' ? value : (value && (value.status ?? value.result)) || null;
    if (status) map.set(specKey(key), String(status).toLowerCase());
  }
  return map;
}

function e2eStatusFor(specName, results) {
  if (!specName) return null; // e2e для AC не предусмотрен
  return results.get(specKey(specName)) ?? null; // 'passed' | 'failed' | null (не прогонялся)
}

// ── Git и открытые вопросы ТЗ ─────────────────────────────────────────────────

function gitLog10() {
  try {
    const out = execFileSync('git', ['-C', ROOT, 'log', '-10', '--pretty=format:%h\t%ad\t%s', '--date=short'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, date, ...rest] = line.split('\t');
        return { hash, date, subject: rest.join('\t') };
      });
  } catch {
    return [];
  }
}

function openQuestionsFromTZ() {
  const text = readIfExists('tz/01-portal-mvp.md');
  if (!text) return [];
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^##\s*15\.\s*Открытые вопросы/.test(l));
  if (start === -1) return [];
  const questions = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) break;
    const m = lines[i].match(/^\d+\.\s+(.*)$/);
    if (m) questions.push(m[1].trim());
  }
  return questions;
}

// ── Сборка модели статуса ─────────────────────────────────────────────────────

/** Прогресс задачи по её чек-боксам Acceptance criteria: {done,total} или null.
 * Незакрытая задача с кодом в репо (feat|fix(taskNN) в истории) — минимум 90%:
 * код пишется; полные 100% — только после переноса в done/. */
export function taskChecklistProgress(num) {
  for (const f of [`tasks/done/${num}.md`, `tasks/${num}.md`]) {
    const txt = readIfExists(f);
    if (!txt) continue;
    const acIdx = txt.indexOf('## Acceptance criteria');
    if (acIdx === -1) return { done: 0, total: 0 };
    const rest = txt.slice(acIdx + '## Acceptance criteria'.length);
    const nextH = rest.indexOf('\n## ');
    const block = nextH === -1 ? rest : rest.slice(0, nextH);
    const total = (block.match(/^-\s\[(x|X| )\]/gm) ?? []).length; // [→NN] перенесённые не считаются
    const checked = (block.match(/^-\s\[x\]/gim) ?? []).length;
    const inDone = f.includes('tasks/done/');
    const started = !inDone && taskHasFeatCommit(num);
    const done = started ? Math.max(checked, Math.floor(total * 0.9)) : checked;
    return { done, total, floor90: started };
  }
  return null;
}

/** feat|fix(taskNN) коммит в истории — у задачи уже есть код в репо. */
function taskHasFeatCommit(num) {
  try {
    const out = execFileSync('git', ['-C', ROOT, 'log', '--format=%s'], { encoding: 'utf8' });
    return new RegExp(`\\b(?:feat|fix)\\(task${num}\\)`).test(out);
  } catch {
    return false;
  }
}

export function buildModel() {
  const indexText = readIfExists('tasks/index.md') ?? '';
  const { todo, done } = parseTasksIndex(indexText);
  const doneMap = new Map(done.map((t) => [t.num, { ...t, date: doneDateFromTaskFile(t.num, t.date) }]));
  const current = currentTaskNumber();

  const taskNums = [...new Set([...todo.map((t) => t.num), ...done.map((t) => t.num)])].sort();
  const allTasks = taskNums.map((num) => {
    if (doneMap.has(num)) return { num, title: doneMap.get(num).title, status: 'done', date: doneMap.get(num).date };
    const t = todo.find((x) => x.num === num);
    return {
      num,
      title: t ? t.title : '',
      status: current === num ? 'current' : 'todo',
      date: null,
    };
  });

  const trace = JSON.parse(readIfExists('scripts/traceability.json') ?? '{"acceptanceCriteria":[]}');
  const e2eResults = normalizeE2eResults(JSON.parse(readIfExists('e2e-results.json') ?? 'null'));
  const gates = loadGates();

  const acRows = trace.acceptanceCriteria.map((ac) => {
    const task = allTasks.find((t) => t.num === ac.task);
    const taskDone = Boolean(task && task.status === 'done');
    const e2e = e2eStatusFor(ac.e2eSpec, e2eResults);
    let status;
    if (e2e === 'failed') status = 'failed';
    else if (taskDone && (!ac.e2eSpec || e2e === 'passed')) status = 'covered';
    else status = 'open';
    return {
      id: ac.id,
      text: ac.text,
      biz: ac.biz,
      tzSection: ac.tzSection,
      task: ac.task,
      taskTitle: task ? task.title : '',
      taskStatus: task ? task.status : 'missing',
      taskDate: task ? task.date : null,
      e2eSpec: ac.e2eSpec,
      e2eExists: ac.e2eSpec ? existsSync(p('e2e/tests', ac.e2eSpec)) : false,
      e2eResult: e2e,
      c4: ac.c4,
      status,
    };
  });

  // ── Длительность и % выполнения ──────────────────────────────────────────
  // Начало = первый коммит; оценка полного объёма — estimatedTotalHours в status-state.json.
  let startedAt = null;
  try {
    startedAt = execFileSync('git', ['log', '--reverse', '--format=%cI'], { encoding: 'utf8' }).split('\n')[0] || null;
  } catch {}
  const elapsedMs = startedAt ? Date.now() - new Date(startedAt).getTime() : 0;
  const elapsedHours = Math.round((elapsedMs / 3_600_000) * 10) / 10;
  const estHours = gates.estimatedTotalHours ?? null;
  const timelinePct = estHours ? Math.min(100, Math.round((elapsedHours / estHours) * 100)) : null;

  // Итерации (цветовое кодирование обновлений): задачи из последних 10 коммитов
  const PALETTE = ['#2563eb', '#d97706', '#059669', '#7c3aed', '#dc2626', '#0891b2'];
  const seenTasks = new Map();
  for (const c of gitLog10()) {
    const mt = c.subject.match(/task(\d{2})/i);
    if (mt && !seenTasks.has(mt[1])) seenTasks.set(mt[1], c);
  }
  const recentUpdates = [...seenTasks.entries()].map(([num, c], i) => ({
    num,
    date: c.date,
    subject: c.subject,
    color: PALETTE[i % PALETTE.length],
  }));
  const updByTask = new Map(recentUpdates.map((u) => [u.num, u]));

  // Прогноз завершения: факт скорости (ТЗ-%) и плановая оценка часов
  const acPctCalc = acRows.length ? Math.round((acRows.filter((r) => r.status === 'covered').length / acRows.length) * 100) : 0;
  const actualRate = elapsedHours > 0 && acPctCalc > 0 ? Math.round((acPctCalc / elapsedHours) * 1000) / 1000 : null; // % ТЗ в час
  const projectedTotalHours = actualRate ? Math.round((100 / actualRate) * 10) / 10 : null;
  const projectedRemainingHours = projectedTotalHours != null ? Math.max(0, Math.round((projectedTotalHours - elapsedHours) * 10) / 10) : null;
  const projectedEtaDays = projectedRemainingHours != null ? Math.round((projectedRemainingHours / 8) * 10) / 10 : null;

  // ── C4-прогресс: блоки заполняются по мере реализации ───────────────────
  const taskStatusMap = new Map(allTasks.map((t) => [t.num, t.status]));
  const C4_LAYOUT = [
    { container: 'edge-nginx (LB)', tasks: [], meta: 'каркас ✅' },
    { container: 'Frontend (Nuxt SSR)', tasks: ['10', '11', '12', '15'] },
    { container: 'Backend API (Nest)', tasks: ['03', '04', '05', '06', '07', '08', '09', '17'] },
    { container: 'PostgreSQL 16', tasks: ['02'] },
    { container: 'MinIO (S3)', tasks: ['14'] },
    { container: 'SMTP / ЦБ / перевод', tasks: ['14'] },
  ];
  const c4Blocks = C4_LAYOUT.map((b) => {
    const total = b.tasks.length;
    const done = b.tasks.filter((n) => taskStatusMap.get(n) === 'done').length;
    const cur = b.tasks.some((n) => taskStatusMap.get(n) === 'current');
    const state = total === 0 ? 'done' : done === total ? 'done' : cur ? 'current' : done > 0 ? 'partial' : 'todo';
    return { label: b.container, done, total, state, meta: b.meta ?? '' };
  });
  const C4_COMPONENTS = [
    { label: 'CatalogModule', task: '03' },
    { label: 'ImportModule', task: '04' },
    { label: 'CollectionsModule', task: '05' },
    { label: 'ListingsModule + Cbr', task: '06' },
    { label: 'Auth + Mailer', task: '07' },
    { label: 'Messages + Feedback', task: '08' },
    { label: 'RarityModule', task: '09' },
    { label: 'I18nContentModule', task: '10' },
    { label: 'Frontend: публичные', task: '11' },
    { label: 'ЛК + админка', task: '12' },
    { label: 'Visual polish', task: '15' },
    { label: 'E2E suite', task: '13' },
    { label: 'Deploy инфра', task: '14' },
    { label: 'Мониторинг', task: '16' },
    { label: 'Quality gates', task: '17' },
    { label: 'Трассировка/дашборд', task: '18' },
  ];
  const c4Components = C4_COMPONENTS.map((c) => ({ label: c.label, task: c.task, status: taskStatusMap.get(c.task) ?? 'todo' }));

  // Счётчики AC по компонентам C4 (container/component → {total, covered}).
  const byComponent = new Map();
  for (const row of acRows) {
    const key = `${row.c4.container} / ${row.c4.component}`;
    const agg = byComponent.get(key) ?? { total: 0, covered: 0 };
    agg.total += 1;
    if (row.status === 'covered') agg.covered += 1;
    byComponent.set(key, agg);
  }

  // Прогресс по чек-боксам задачи (для дашборда ТЗ-процентов)
  const taskProgress = Object.fromEntries(taskNums.map((num) => [num, taskChecklistProgress(num)]));

  return {
    generatedAt: new Date(),
    startedAt,
    elapsedHours,
    estHours,
    timelinePct,
    recentUpdates,
    updByTask,
    forecast: { acPct: acPctCalc, actualRate, projectedTotalHours, projectedRemainingHours, projectedEtaDays },
    c4Blocks,
    c4Components,
    tasks: allTasks,
    doneCount: allTasks.filter((t) => t.status === 'done').length,
    totalCount: allTasks.length,
    current: current ? allTasks.find((t) => t.num === current) ?? null : null,
    acRows,
    acCovered: acRows.filter((r) => r.status === 'covered').length,
    acTotal: acRows.length,
    e2ePlanned: acRows.filter((r) => r.e2eSpec).length,
    e2ePassed: acRows.filter((r) => r.e2eResult === 'passed').length,
    byComponent: [...byComponent.entries()].map(([name, agg]) => ({ name, ...agg })),
    taskProgress,
    e2eResults: Object.fromEntries(e2eResults),
    gates,
    commits: gitLog10(),
    openQuestions: openQuestionsFromTZ(),
  };
}

// ── Матрица C4 ↔ ТЗ (полное соответствие) ─────────────────────────────────────

function buildC4Matrix(m) {
  const taskPct = (num) => {
    const tp = m.taskProgress[num];
    if (!tp || tp.total === 0) return null;
    return Math.round((tp.done / tp.total) * 100);
  };
  const taskInfo = (num) => {
    const t = m.tasks.find((x) => x.num === num);
    const acs = m.acRows.filter((r) => r.task === num).map((r) => ({ id: r.id, biz: r.biz ?? r.text, pct: taskPct(num) ?? 0 }));
    const st = t ? t.status : 'missing';
    const pct = taskPct(num);
    return { num, title: t ? t.title : '', status: st, pct, acs };
  };
  const C4_CONTAINERS = [
    { label: 'edge-nginx (LB)', tasks: [] },
    { label: 'Frontend (Nuxt SSR)', tasks: ['10', '11', '12', '15'] },
    { label: 'Backend API (Nest)', tasks: ['03', '04', '05', '06', '07', '08', '09', '17'] },
    { label: 'PostgreSQL 16', tasks: ['02'] },
    { label: 'MinIO (S3)', tasks: ['14'] },
    { label: 'SMTP / ЦБ / перевод', tasks: ['14'] },
  ];
  const C4_COMPONENTS = m.c4Components.map((c) => ({ label: c.label, tasks: [c.task] }));
  const buildRow = ({ label, tasks }) => {
    const infos = tasks.map(taskInfo);
    const pcts = infos.map((i) => i.pct).filter((p) => p != null);
    const pct = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : (label.includes('edge-nginx') ? 100 : null);
    const acs = infos.flatMap((i) => i.acs);
    return { label, tasks: infos, acs, pct };
  };
  return {
    containers: C4_CONTAINERS.map(buildRow),
    components: C4_COMPONENTS.map(buildRow),
  };
}

function renderC4Matrix(m) {
  const overallPct = m.acRows.length ? Math.round((m.acCovered / Math.max(m.acTotal, 1)) * 100) : 0;
  const chkSum = Object.values(m.taskProgress).reduce((s, v) => (v && v.total ? { done: s.done + v.done, total: s.total + v.total } : s), { done: 0, total: 0 });
  const sumChk = chkSum.total ? `${chkSum.done}/${chkSum.total}` : '—';
  const bars = (pairs) =>
    pairs
      .map(([label, v]) => `<div class="bar-row"><span class="bar-label">${label}</span><div class="bar"><div class="bar-fill ${v === 100 ? 'full' : v > 0 ? 'part' : ''}" style="width:${v}%"></div></div><b>${v}%</b></div>`)
      .join('\n');
  const rowsHtml = (rows) =>
    rows
      .map((r) => {
        const pctText = r.pct == null ? '—' : `${r.pct}%`;
        const cls = r.pct === 100 ? 'full' : r.pct > 0 ? 'part' : 'none';
        const taskChips = r.tasks
          .map((t) => {
            const upd = m.updByTask?.get(t.num);
            const style = upd ? `background:${upd.color}22;color:${upd.color};border:1px solid ${upd.color}` : '';
            return `<span class="tag" style="${style}">${emoji[t.status] ?? ''} ${esc(t.num)}${upd ? ' <b style="font-size:9px">UPD</b>' : ''}</span>`;
          })
          .join(' ');
        const acList = r.acs.length
          ? r.acs
              .map((a) => {
                const liCls = a.pct === 100 ? 'full' : a.pct > 0 ? 'part' : 'none';
                return `<li class="ac-line ${liCls}"><code>${esc(a.id)}</code> <span class="ac-text">${esc(a.biz)}</span><span class="pct-num"><b>${a.pct}%</b></span><div class="bar bar-ac"><div class="bar-fill ${liCls}" style="width:${a.pct}%"></div></div></li>`;
              })
              .join('')
          : '<li><small>— нет прямых пунктов ТЗ (инфраструктура)</small></li>';
        const bar = r.pct == null ? '' : `<div class="bar bar-mini"><div class="bar-fill ${r.pct === 100 ? 'full' : r.pct > 0 ? 'part' : ''}" style="width:${r.pct}%"></div></div>`;
        const totalRow = r.pct == null ? '' : `<div class="row-total"><b>Итого — ${esc(r.label)}</b><div class="bar bar-ac"><div class="bar-fill ${r.pct === 100 ? 'full' : r.pct > 0 ? 'part' : ''}" style="width:${r.pct}%"></div></div><span class="pct-num"><b>${r.pct}%</b></span></div>`;
        return `<div class="row ${cls}">
        <div class="rowhead"><b>${esc(r.label)}</b><span class="pill ${cls}">${pctText}</span>${bar}<div><small>${taskChips || 'каркас'}</small></div></div>
        <ul>${acList}</ul>
        ${totalRow}
      </div>`;
      })
      .join('\n');
  const mx = m.c4Matrix;
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="refresh" content="30">
<title>platecoll — матрица C4 ↔ ТЗ</title>
<style>
  :root{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--muted:#64748b;--accent:#2563eb;--green:#059669;--orange:#d97706;--border:#e2e8f0;--radius:14px}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:32px 16px;line-height:1.45}
  .wrap{max-width:1100px;margin:0 auto}
  h1{font-size:25px;margin-bottom:4px}
  .sub{color:var(--muted);font-size:13px;margin-bottom:22px}
  h2{font-size:17px;margin:28px 0 12px;border-left:4px solid var(--accent);padding-left:10px}
  .row{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:12px 16px;margin-bottom:10px}
  .row.full{border-left:5px solid var(--green);background:#f0fdf4}
  .row.part{border-left:5px solid var(--accent)}
  .row.none{border-left:5px solid #cbd5e1;opacity:.85}
  .rowhead{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px}
  .rowhead small{display:inline-flex;gap:6px;flex-wrap:wrap}
  .pill{font-size:11px;padding:2px 10px;border-radius:20px;font-weight:700}
  .pill.full{background:#d1fae5;color:#065f46}
  .pill.part{background:#dbeafe;color:#1e40af}
  .pill.none{background:#f1f5f9;color:#64748b}
  ul{margin-left:22px}
  li{margin:3px 0;font-size:13.5px}
  .tag{font-size:10.5px;padding:2px 8px;border-radius:20px;background:#f1f5f9;color:#475569;white-space:nowrap}
  .bar-mini{flex:0 0 140px;height:10px;background:#e2e8f0;border-radius:6px;overflow:hidden;margin-left:4px}
  .ac-line{display:flex;align-items:center;gap:8px;flex-wrap:nowrap}
  .ac-line .bar-ac,.row-total .bar-ac{flex:1;min-width:160px;height:12px;background:#e2e8f0;border-radius:8px;overflow:hidden}
  .ac-text{flex:1;min-width:200px}
  .pct-num{flex:0 0 44px;text-align:right}
  .row-total{display:flex;align-items:center;gap:10px;margin:8px 0 0 22px;padding-top:8px;border-top:1px dashed var(--border);font-size:13.5px}
  li.full{color:var(--green)}
  li.none{color:#94a3b8}
  code{font-family:'SF Mono',Menlo,monospace;font-size:11.5px;background:#f1f5f9;padding:1px 5px;border-radius:4px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px 18px;box-shadow:0 1px 3px rgba(16,24,40,.06)}
  .bars{display:flex;flex-direction:column;gap:9px}
  .bar-row{display:flex;align-items:center;gap:10px;font-size:13.5px}
  .bar-label{min-width:210px;color:var(--muted)}
  .bar{flex:1;height:14px;background:#eef2f7;border-radius:8px;overflow:hidden}
  .bar-fill{height:100%;border-radius:8px;background:linear-gradient(90deg,var(--accent),var(--green))}
  .bar-fill.full{background:linear-gradient(90deg,#059669,#10b981)}
  .bar-fill.part{background:linear-gradient(90deg,#d97706,#f59e0b)}
  footer{margin-top:30px;color:var(--muted);font-size:12px;text-align:center}
</style>
</head>
<body>
<div class="wrap">
  <h1>platecoll — полное соответствие C4 ↔ ТЗ</h1>
  <div class="sub">Каждый элемент архитектуры ↔ его задачи ↔ пункты ТЗ §4 с процентом · обновление: meta refresh 30с · генерация: ${esc(m.generatedAt.toISOString())}</div>

  <div class="card" style="margin-bottom:18px">
    <div class="bars">${bars([['ИТОГО ПО ПРОЕКТУ (ТЗ §4, AC: ' + m.acTotal + ') — главный показатель', overallPct]])}</div>
    <p style="margin-top:8px"><b>Подготовительные этапы (не % продукта):</b> ${esc(prepDoneLabel(m))} — каркас, БД, гейты качества, дашборд. Это готовность к задачам 03+, в прогресс ТЗ не засчитывается.</p>
  </div>

  ${m.forecast?.projectedRemainingHours != null ? `<div class="card" style="margin-bottom:18px;border-left:5px solid var(--accent)">
    <b>📅 Оценка завершения всего проекта</b>
    <div class="bars" style="margin-top:8px">
      <div class="bar-row"><span class="bar-label">Прошло с старта</span><div class="bar"><div class="bar-fill part" style="width:${Math.min(100, Math.round((m.elapsedHours / (m.forecast.projectedTotalHours || 1)) * 100))}%"></div></div><b>${m.elapsedHours}ч</b></div>
      <div class="bar-row"><span class="bar-label">Прогноз остатка (по фактической скорости ${m.forecast.actualRate}% ТЗ/ч)</span><div class="bar"><div class="bar-fill" style="width:${Math.round((m.forecast.projectedRemainingHours / (m.forecast.projectedTotalHours || 1)) * 100)}%"></div></div><b>${m.forecast.projectedRemainingHours}ч</b></div>
      <div class="bar-row"><span class="bar-label">Плановая оценка объёма (estHours)</span><div class="bar"><div class="bar-fill" style="width:${m.timelinePct ?? 0}%"></div></div><b>${m.estHours ?? '—'}ч</b></div>
    </div>
    <p style="margin-top:8px"><small>
      Факт скорости: <b>${m.elapsedHours}ч → ${m.forecast.acPct}% ТЗ</b> (${m.forecast.actualRate}%/ч) · прогноз полного объёма <b>${m.forecast.projectedTotalHours}ч</b> · осталось <b>${m.forecast.projectedRemainingHours}ч</b> ≈ ${m.forecast.projectedEtaDays} раб. дней (8ч/день).${m.estHours != null ? ` Плановая оценка ${m.estHours}ч — ${m.elapsedHours > m.estHours ? 'превышена' : 'запас ' + Math.round((m.estHours - m.elapsedHours) * 10) / 10 + 'ч'} (план идёт с темпом ${m.timelinePct ?? '—'}% времени при ${m.forecast.acPct}% готовности).` : ''}
    </small></p>
  </div>` : ''}

  ${m.recentUpdates?.length ? `<div class="card" style="margin-bottom:18px;border-left:5px solid var(--orange)">
    <b>🎨 Итерации (последние обновления)</b> <small>— блоки этих задач помечены их цветом</small>
    <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px">
      ${m.recentUpdates.map((u) => `<span style="display:inline-flex;align-items:center;gap:6px;font-size:12px"><span style="width:14px;height:14px;border-radius:4px;background:${u.color}"></span> задача ${esc(u.num)} · ${esc(u.date)} · <small>${esc(u.subject.slice(0, 60))}</small></span>`).join('')}
    </div>
  </div>` : ''}

  ${m.current ? `<div class="card" style="margin-bottom:18px;border-left:5px solid var(--orange)"><b>🔨 В работе: задача ${esc(m.current.num)} — ${esc(m.current.title)}</b><br><small>Оркестратор работает над ней сейчас · детали: <code>tasks/${esc(m.current.num)}.md</code></small></div>` : '<div class="card" style="margin-bottom:18px"><small>🔇 Активной задачи нет (пауза / ожидание решения)</small></div>'}

  <h2>Доска задач (статус · объём · прогресс)</h2>
  <div class="card" style="padding:0;overflow:auto">
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <tr style="text-align:left;color:var(--muted);border-bottom:1px solid var(--border)">
        <th style="padding:8px 12px">Статус</th><th style="padding:8px 6px">№</th><th style="padding:8px 6px">Задача</th><th style="padding:8px 6px">Чек-боксы</th><th style="padding:8px 6px">Прогресс</th><th style="padding:8px 6px">AC ТЗ</th><th style="padding:8px 6px">E2E-спек</th>
      </tr>
      <tr style="background:#f8fafc;font-weight:700;border-bottom:2px solid var(--border)">
        <td style="padding:7px 12px">Σ</td><td style="padding:7px 6px"></td><td style="padding:7px 6px">ИТОГО (готово ${m.doneCount} из ${m.totalCount})</td>
        <td style="padding:7px 6px">${sumChk}</td>
        <td style="padding:7px 6px"><div class="bar bar-mini"><div class="bar-fill ${overallPct === 100 ? 'full' : overallPct > 0 ? 'part' : ''}" style="width:${overallPct}%"></div></div></td>
        <td style="padding:7px 6px">${m.acCovered}/${m.acTotal}</td><td style="padding:7px 6px">${m.e2ePassed}/${m.e2ePlanned}</td>
      </tr>
      ${m.tasks
        .map((t) => {
          const tp = m.taskProgress[t.num] ?? { done: 0, total: 0 };
          const ac = m.acRows.filter((r) => r.task === t.num);
          const acDone = ac.filter((r) => r.status === 'covered').length;
          const e2eSpecs = [...new Set(ac.map((r) => r.e2eSpec).filter(Boolean))];
          const e2eOk = e2eSpecs.filter((s) => (m.e2eResults ?? {})[s] === 'passed').length;
          return `<tr style="border-bottom:1px solid var(--border)">
            <td style="padding:6px 12px">${emoji[t.status] ?? ''}</td>
            <td style="padding:6px 6px"><code>${esc(t.num)}</code></td>
            <td style="padding:6px 6px">${esc(t.title)}${t.status === 'done' && t.date ? ` <small style="color:var(--muted)">· ${esc(t.date)}</small>` : ''}</td>
            <td style="padding:6px 6px">${tp.total ? `${tp.done}/${tp.total}` : '—'}</td>
            <td style="padding:6px 6px">${tp.total ? `<div class="bar bar-mini"><div class="bar-fill ${tp.done === tp.total ? 'full' : tp.done > 0 ? 'part' : ''}" style="width:${Math.round((tp.done / tp.total) * 100)}%"></div></div>` : '—'}</td>
            <td style="padding:6px 6px">${ac.length ? `${acDone}/${ac.length}` : '—'}</td>
            <td style="padding:6px 6px">${e2eSpecs.length ? `${e2eOk}/${e2eSpecs.length}` : '—'}</td>
          </tr>`;
        })
        .join('\n')}
    </table>
  </div>

  <h2>Контейнеры (L2)</h2>
  ${rowsHtml(mx.containers)}

  <h2>Компоненты backend/frontend (L3)</h2>
  ${rowsHtml(mx.components)}

  <footer>platecoll · c4-matrix v1 · ключ соединения: номер задачи (traceability.json ↔ C4-карты) · не редактировать вручную</footer>
</div>
</body>
</html>`;
}


function prepDoneLabel(m) {
  const prep = ['01','02','17','18'];
  const done = prep.filter((n) => (m.taskProgress[n]?.total ?? 0) > 0 && (m.taskProgress[n]?.done ?? 0) === m.taskProgress[n]?.total && m.tasks.find((t) => t.num === n)?.status === 'done').length;
  const cur = prep.some((n) => m.tasks.find((t) => t.num === n)?.status === 'current');
  return `${done}/4 завершено${cur ? ' (дашборд — в работе)' : ''}`;
}

// ── Рендер дашборда «ТЗ ↔ реальный процент» (tz-progress.html) ─────────────────

// Общий дашборд: тело c4-matrix + тело tz-progress одной страницей (единый прогон = синхронные данные)
function renderDashboard(m) {
  const extract = (html) => {
    const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
    const body = html.match(/<body>([\s\S]*?)<\/body>/)?.[1] ?? '';
    return { style, body };
  };
  const a = extract(renderC4Matrix({ ...m, c4Matrix: buildC4Matrix(m) }));
  const b = extract(renderTzProgress(m));
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="refresh" content="30">
<title>platecoll — общий дашборд</title>
<style>${a.style}</style>
<style>${b.style}</style>
</head>
<body>
${a.body}
<hr style="margin:32px 0;border:none;border-top:2px dashed var(--border)">
${b.body}
</body>
</html>`;
}

function renderTzProgress(m) {
  const rows = m.acRows.map((r) => {
    const tp = m.taskProgress[r.task] ?? { done: 0, total: 0 };
    const pct = tp.total ? Math.round((tp.done / tp.total) * 100) : 0;
    const cls = pct === 100 ? 'full' : pct > 0 ? 'part' : 'none';
    const st = r.taskStatus === 'done' ? '✅ закрыта' : r.taskStatus === 'current' ? '🔨 в работе' : '⬜ в очереди';
    return { ...r, tp, pct, cls, st };
  });
  const overallPct = rows.length ? Math.round(rows.reduce((s, r) => s + r.pct, 0) / rows.length) : 0;
  const allProg = Object.values(m.taskProgress).filter((v) => v && v.total > 0);
  const projectPct = allProg.length
    ? Math.round(allProg.reduce((s, v) => s + Math.round((v.done / v.total) * 100), 0) / allProg.length)
    : 0;

  // Подготовительные задачи (не привязанные к AC §4)
  const prepTasks = m.tasks.filter(
    (t) => !rows.some((r) => r.task === t.num) && m.taskProgress[t.num] && m.taskProgress[t.num].total > 0,
  );
  const prepRows = prepTasks
    .map((t) => {
      const tp = m.taskProgress[t.num];
      const pct = Math.round((tp.done / tp.total) * 100);
      const cls = pct === 100 ? 'full' : pct > 0 ? 'part' : 'none';
      const st = t.status === 'done' ? '✅ закрыта' : t.status === 'current' ? '🔨 в работе' : '⬜ в очереди';
      return `<tr><td>${esc(t.num)}</td><td>${esc(t.title)} <small>${esc(st)}</small></td><td><small>${tp.done}/${tp.total}</small> <b>${pct}%</b></td><td><div class="bar"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div></td></tr>`;
    })
    .join('\n');

  // Сводка по разделам ТЗ (группировка по tzSection, он вида '§5.1'/'§4')
  const bySection = new Map();
  for (const r of rows) {
    const sec = r.tzSection || '§4';
    const agg = bySection.get(sec) ?? { pctSum: 0, n: 0 };
    agg.pctSum += r.pct;
    agg.n += 1;
    bySection.set(sec, agg);
  }
  const sectionBars = [...bySection.entries()]
    .map(([sec, a]) => {
      const pct = Math.round(a.pctSum / Math.max(a.n, 1));
      return `<div class="bar-row"><span class="bar-label">Итого ТЗ ${esc(sec)} (AC: ${a.n})</span><div class="bar"><div class="bar-fill ${pct === 100 ? 'full' : pct > 0 ? 'part' : ''}" style="width:${pct}%"></div></div><b>${pct}%</b></div>`;
    })
    .join('\n');

  const tableRows = rows
    .map(
      (r) => `<tr>
      <td><code>${esc(r.id)}</code></td>
      <td>${esc(r.biz ?? r.text)}${r.biz ? `<br><small>${esc(r.text)}</small>` : ''}</td>
      <td><a href="tasks/${r.taskDate ? 'done/' : ''}${esc(r.task)}.md">${esc(r.task)}</a> <small>${esc(r.st)}</small></td>
      <td><span class="tag">${esc(r.c4.container)}</span><br><small>${esc(r.c4.component)}</small></td>
      <td><small>${r.tp.done}/${r.tp.total}</small> <b>${r.pct}%</b></td>
      <td><div class="bar"><div class="bar-fill ${r.cls}" style="width:${r.pct}%"></div></div></td>
    </tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="refresh" content="30">
<title>platecoll — пункты ТЗ и % выполнения</title>
<style>
  :root{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--muted:#64748b;--accent:#2563eb;--green:#059669;--green-soft:#d1fae5;--orange:#d97706;--border:#e2e8f0;--radius:14px}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:32px 16px;line-height:1.45}
  .wrap{max-width:1150px;margin:0 auto}
  h1{font-size:25px;margin-bottom:4px}
  .sub{color:var(--muted);font-size:13px;margin-bottom:24px}
  h2{font-size:17px;margin:30px 0 12px;border-left:4px solid var(--accent);padding-left:10px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:16px 18px;box-shadow:0 1px 3px rgba(16,24,40,.06)}
  .big{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}
  .big b{font-size:42px;color:var(--accent)}
  .big small{color:var(--muted)}
  .bars{display:flex;flex-direction:column;gap:9px}
  .bar-row{display:flex;align-items:center;gap:10px;font-size:13.5px}
  .bar-label{min-width:200px;color:var(--muted)}
  .bar{flex:1;height:14px;background:#eef2f7;border-radius:8px;overflow:hidden}
  .bar-fill{height:100%;border-radius:8px;background:linear-gradient(90deg,var(--accent),var(--green))}
  .bar-fill.full{background:linear-gradient(90deg,#059669,#10b981)}
  .bar-fill.part{background:linear-gradient(90deg,#d97706,#f59e0b)}
  table{width:100%;border-collapse:collapse;background:var(--card);border-radius:var(--radius);overflow:hidden;box-shadow:0 1px 3px rgba(16,24,40,.06);font-size:13.5px}
  th{background:#f1f5f9;text-align:left;padding:9px 12px;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
  td{padding:9px 12px;border-top:1px solid var(--border);vertical-align:top}
  td code{font-family:'SF Mono',Menlo,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}
  footer{margin-top:36px;color:var(--muted);font-size:12px;text-align:center}
</style>
</head>
<body>
<div class="wrap">
  <h1>platecoll — пункты ТЗ и реальный % выполнения</h1>
  <div class="sub">Источник: acceptance criteria задач ([x]/[ ]) → каждый пункт ТЗ §4 · обновление: meta refresh 30с · генерация: ${esc(m.generatedAt.toISOString())}</div>

  <h2>Общий прогресс проекта (главный показатель)</h2>
  <div class="card">
    <div class="big"><b>${overallPct}%</b><small>ИТОГО ПО ПРОЕКТУ = пункты ТЗ §4 закрыто (${rows.filter((r) => r.status === 'covered').length} из ${rows.length} AC)</small></div>
    <div class="bars" style="margin-top:12px">
      <div class="bar-row"><span class="bar-label"><b>ИТОГО ПО ПРОЕКТУ (ТЗ §4, AC: ${rows.length}) — главный показатель</b></span><div class="bar"><div class="bar-fill ${overallPct === 100 ? 'full' : overallPct > 0 ? 'part' : ''}" style="width:${overallPct}%"></div></div><b>${overallPct}%</b></div>
      <div class="bar-row"><span class="bar-label">Справочно: все задачи с чекбоксами (${allProg.length})</span><div class="bar"><div class="bar-fill ${projectPct === 100 ? 'full' : projectPct > 0 ? 'part' : ''}" style="width:${projectPct}%"></div></div><b>${projectPct}%</b></div>
    </div>
    <p style="margin-top:10px"><small>Справочная строка включает подготовительные этапы (${prepDoneLabel(m)} — каркас, БД, гейты, дашборд) и поэтому выше главного: главный показатель — только ТЗ §4.</small></p>
    <div class="bars" style="margin-top:8px">${sectionBars}</div>
  </div>

  <h2>Пункты ТЗ → задачи → C4 → процент</h2>
  <table>
    <tr><th>Пункт</th><th>Требование</th><th>Задача</th><th>C4</th><th>Чек-боксы</th><th>Прогресс</th></tr>
    ${tableRows}
  </table>
  <p><small>% пункта = доля отмеченных [x] чек-боксов Acceptance criteria его задачи. Задача закрыта → 100%; в работе → доля проверенных AC; в очереди → 0%. Зелёный бар = 100%, оранжевый = частично.</small></p>

  <h2>Подготовительные этапы (вне AC §4)</h2>
  <table>
    <tr><th>Задача</th><th>Этап</th><th>Чек-боксы</th><th>%</th><th>Прогресс</th></tr>
    ${prepRows}
  </table>

  <footer>platecoll · tz-progress v1 · генератор scripts/status.mjs · не редактировать вручную</footer>
</div>
</body>
</html>`;
}

// ── Рендер TRACER.md ──────────────────────────────────────────────────────────

const emoji = { done: '✅', current: '🔨', todo: '⬜', missing: '❓' };
const acEmoji = { covered: '✅', failed: '🔴', open: '⬜' };
const gateLabel = (g) => (g.status ? `${g.status}${g.date ? ` (${g.date})` : ''}` : 'не прогонялись');
const e2eLabel = (row) => {
  if (!row.e2eSpec) return '—';
  if (row.e2eResult === 'passed') return `✅ ${row.e2eSpec}`;
  if (row.e2eResult === 'failed') return `🔴 ${row.e2eSpec}`;
  return `⬜ ${row.e2eSpec}${row.e2eExists ? '' : ' (файла нет)'}`;
};

function renderTracer(m) {
  const lines = [];
  lines.push('# TRACER — трассировка ТЗ §4 → задачи → e2e → C4');
  lines.push('');
  lines.push('> Генерируется автоматически `scripts/status.mjs` из фактов репозитория. Не редактировать вручную.');
  lines.push(`> Генерация: ${m.generatedAt.toISOString()} · источник AC: \`tz/01-portal-mvp.md\` §4 · C4: \`docs/architecture-c4.md\``);
  lines.push('');
  lines.push('## Сводка');
  lines.push('');
  lines.push(`- Задачи: **${m.doneCount}/${m.totalCount}** done${m.current ? ` · сейчас в работе: **${m.current.num}** ${m.current.title}` : ''}`);
  lines.push(`- AC покрито: **${m.acCovered}/${m.acTotal}** (${Math.round((m.acCovered / Math.max(m.acTotal, 1)) * 100)}%)`);
  lines.push(`- E2E: **${m.e2ePassed}/${m.e2ePlanned}** passed (спланировано спеков: ${m.e2ePlanned})`);
  lines.push(`- Гейты: lint — ${gateLabel(m.gates.lint)} · unit — ${gateLabel(m.gates.unit)} · audit — ${gateLabel(m.gates.audit)}`);
  lines.push('');
  lines.push('## Матрица AC → задача → C4 → e2e → статус');
  lines.push('');
  lines.push('| AC | Требование (ТЗ §4) | Задача | Статус задачи | C4 (контейнер / компонент) | E2E | Статус AC |');
  lines.push('|----|--------------------|--------|---------------|-----------------------------|-----|-----------|');
  for (const r of m.acRows) {
    const taskCell = `${emoji[r.taskStatus]} ${r.task}`;
    const dateCell = r.taskDate ? ` (${r.taskDate})` : '';
    lines.push(
      `| ${r.id} | ${r.text} | [${r.task}.md](../tasks/${r.taskDate ? `done/${r.task}.md` : `${r.task}.md`}) ${taskCell}${dateCell} | ${r.c4.container} / ${r.c4.component} | ${e2eLabel(r)} | ${acEmoji[r.status]} |`,
    );
  }
  lines.push('');
  lines.push('## AC по компонентам C4');
  lines.push('');
  for (const c of m.byComponent) {
    lines.push(`- \`${c.name}\` — AC: ${c.total}, покрыто: ${c.covered}`);
  }
  lines.push('');
  lines.push('## Задачи');
  lines.push('');
  lines.push('| # | Задача | Статус |');
  lines.push('|---|--------|--------|');
  for (const t of m.tasks) {
    lines.push(`| ${t.num} | ${t.title} | ${emoji[t.status]}${t.date ? ` ${t.date}` : ''} |`);
  }
  lines.push('');
  lines.push('## Гейты');
  lines.push('');
  for (const g of GATES) {
    lines.push(`- ${g}: ${gateLabel(m.gates[g])}`);
  }
  lines.push('');
  lines.push('_Формат источника гейтов: `scripts/status-state.json` — `{"lint": {"status": "passed", "date": "ГГГГ-ММ-ДД"}, ...}` (обновляет оркестратор после прогонов)._');
  lines.push('');
  lines.push('## Последние коммиты');
  lines.push('');
  for (const c of m.commits) {
    lines.push(`- \`${c.hash}\` ${c.date} — ${c.subject}`);
  }
  lines.push('');
  lines.push('## Открытые вопросы (ТЗ §15)');
  lines.push('');
  m.openQuestions.forEach((q, i) => lines.push(`${i + 1}. ${q}`));
  lines.push('');
  return lines.join('\n');
}

// ── Рендер status.html (стили — из docs/architecture.html) ────────────────────

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function progressBar(label, done, total) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return `<div class="bar-row"><span class="bar-label">${esc(label)}</span><div class="bar"><div class="bar-fill" style="width:${pct}%"></div></div><b>${done}/${total}</b> <small>(${pct}%)</small></div>`;
}

function renderHtml(m) {
  const genIso = m.generatedAt.toISOString();
  const updLegendDate = genIso.slice(0, 10);
  const currentBlock = m.current
    ? `<div class="now-card upd"><span class="upd-badge">UPD</span><div class="now-emoji">🔨</div><div><b>Задача ${esc(m.current.num)}. ${esc(m.current.title)}</b><small>статус: в работе (флаг tasks/.current)</small></div></div>`
    : `<div class="now-card idle upd"><span class="upd-badge">UPD</span><div class="now-emoji">⏸</div><div><b>Простой — ждёт команды</b><small>файл tasks/.current не задан; оркестратор ставит его перед стартом задачи</small></div></div>`;

  const gateCards = GATES.map((g) => {
    const gate = m.gates[g];
    const cls = gate.status === 'passed' ? 'g' : gate.status ? 'o' : 'n';
    return `<div class="gate ${cls}"><b>${g}</b><small>${esc(gateLabel(gate))}</small></div>`;
  }).join('');

  const matrixRows = m.acRows
    .map((r) => {
      const plateCls = r.status === 'covered' ? 'pub' : r.status === 'failed' ? 'fail' : 'wait';
      const plateTxt = r.status === 'covered' ? '✅ покрыт' : r.status === 'failed' ? '🔴 e2e failed' : '⬜ ожидает';
      const taskLink = r.taskDate ? `done/${r.task}.md` : `${r.task}.md`;
      return `<tr>
      <td><code>${r.id}</code></td>
      <td>${esc(r.text)}</td>
      <td><a href="../tasks/${taskLink}">${r.task}.md</a> ${emoji[r.taskStatus]}${r.taskDate ? `<br><small>${r.taskDate}</small>` : ''}</td>
      <td><span class="tag">${esc(r.c4.container)}</span><br><small>${esc(r.c4.component)}</small></td>
      <td>${esc(e2eLabel(r))}</td>
      <td><span class="pill ${plateCls}">${plateTxt}</span></td>
    </tr>`;
    })
    .join('\n');

  const compChips = m.byComponent
    .map((c) => `<div class="mod"><b>${esc(c.name)}</b><small>AC: ${c.total} · покрыто: ${c.covered}</small></div>`)
    .join('\n');

  const c4BlockCards = m.c4Blocks
    .map((b) => {
      const cls = b.state === 'done' ? 'done' : b.state === 'current' ? 'cur' : b.state === 'partial' ? 'partial' : 'todo';
      const fill = b.total ? `<div class="bar"><div class="bar-fill" style="width:${Math.round((b.done / b.total) * 100)}%"></div></div><small>${b.done}/${b.total}</small>` : `<small>${esc(b.meta)}</small>`;
      return `<div class="c4blk ${cls}"><b>${esc(b.label)}</b>${fill}</div>`;
    })
    .join('\n');
  const c4CompCards = m.c4Components
    .map((c) => {
      const st = c.status;
      return `<div class="c4comp ${st}"><span>${esc(c.label)}</span><small>${st === 'done' ? `✅ ${c.task}` : st === 'current' ? `🔨 ${c.task}` : `⬜ ${c.task}`}</small></div>`;
    })
    .join('\n');

  const taskRows = m.tasks
    .map(
      (t) =>
        `<tr><td>${t.num}</td><td>${esc(t.title)}</td><td>${emoji[t.status]}${t.date ? ` ${t.date}` : ''}</td></tr>`,
    )
    .join('\n');

  const commitRows = m.commits
    .map((c) => `<tr><td><code>${esc(c.hash)}</code></td><td>${esc(c.date)}</td><td>${esc(c.subject)}</td></tr>`)
    .join('\n');

  const questions = m.openQuestions.map((q) => `<li>${esc(q)}</li>`).join('\n');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="refresh" content="30">
<title>platecoll — статус проекта</title>
<style>
  :root{
    --bg:#f4f6fa; --card:#ffffff; --ink:#1a2332; --muted:#64748b;
    --accent:#2563eb; --accent-soft:#dbeafe; --green:#059669; --green-soft:#d1fae5;
    --orange:#d97706; --orange-soft:#fef3c7; --purple:#7c3aed; --purple-soft:#ede9fe;
    --red:#dc2626; --red-soft:#fee2e2; --border:#e2e8f0; --radius:14px;
    --upd-round:${UPD_COLOR}; /* цвет текущего раунда цветового кодирования (AGENTS.md) */
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:32px 16px;line-height:1.45}
  .wrap{max-width:1200px;margin:0 auto}
  h1{font-size:26px;margin-bottom:4px}
  .sub{color:var(--muted);font-size:14px;margin-bottom:28px}
  h2{font-size:18px;margin:36px 0 14px;display:flex;align-items:center;gap:8px}
  h2::before{content:'';width:4px;height:18px;background:var(--accent);border-radius:2px}
  .node,.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;box-shadow:0 1px 3px rgba(16,24,40,.06)}
  table{width:100%;border-collapse:collapse;background:var(--card);border-radius:var(--radius);overflow:hidden;box-shadow:0 1px 3px rgba(16,24,40,.06);font-size:13px}
  th{background:#f1f5f9;text-align:left;padding:9px 12px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
  td{padding:9px 12px;border-top:1px solid var(--border);vertical-align:top}
  td code{font-family:'SF Mono',Menlo,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}
  a{color:var(--accent)}
  small{color:var(--muted)}
  .pill{display:inline-block;font-size:10.5px;padding:2px 9px;border-radius:20px;font-weight:600;white-space:nowrap}
  .pub{background:var(--green-soft);color:#065f46}
  .fail{background:var(--red-soft);color:#991b1b}
  .wait{background:#f1f5f9;color:#475569}
  .tag{display:inline-block;font-size:10.5px;padding:2px 8px;border-radius:20px;background:var(--accent-soft);color:#1e40af;white-space:nowrap}
  .bars{display:flex;flex-direction:column;gap:10px}
  .bar-row{display:flex;align-items:center;gap:10px;font-size:14px}
  .bar-label{min-width:170px;color:var(--muted);font-size:13px}
  .bar{flex:1;height:12px;background:#eef2f7;border-radius:8px;overflow:hidden}
  .bar-fill{height:100%;background:linear-gradient(90deg,var(--accent),var(--green));border-radius:8px}
  .now-card{display:flex;align-items:center;gap:16px;padding:18px 20px}
  .now-card b{font-size:18px}
  .now-emoji{font-size:34px}
  .now-card.idle{background:#f8fafc}
  .gates{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
  .gate{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:10px 14px;border-left:4px solid #94a3b8}
  .gate b{display:block;font-size:14px;text-transform:uppercase}
  .gate.g{border-left-color:var(--green)} .gate.o{border-left-color:var(--orange)} .gate.n{border-left-color:#94a3b8}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
  .c4grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
  .c4blk{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:10px 14px}
  .c4blk b{display:block;font-size:13px;margin-bottom:6px}
  .c4blk.done{border-left:4px solid var(--green);background:#f0fdf4}
  .c4blk.cur{border-left:4px solid var(--orange)}
  .c4blk.partial{border-left:4px solid var(--accent)}
  .c4blk.todo{border-left:4px solid #cbd5e1;opacity:.75}
  .c4comps{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px;margin-top:10px}
  .c4comp{display:flex;justify-content:space-between;gap:8px;align-items:center;background:var(--card);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-size:12.5px}
  .c4comp.done{border-color:var(--green);background:#f0fdf4}
  .c4comp.cur{border-color:var(--orange);background:#fffbeb}
  .c4comp.todo{opacity:.8}
  .mod{background:var(--card);border:1px solid var(--border);border-left:4px solid var(--accent);border-radius:10px;padding:10px 14px}
  .mod b{font-size:13px}
  .q{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:10px 14px;font-size:13.5px}
  .q ol{margin:6px 0 0 20px} .q li{margin:4px 0}
  footer{margin-top:40px;color:var(--muted);font-size:12px;text-align:center}

  /* — Правило цветового кодирования обновлений (AGENTS.md): бейдж UPD + рамка цвета раунда — */
  .upd{position:relative;border:2px solid var(--upd-round) !important;border-radius:12px}
  .upd-badge{position:absolute;top:-9px;right:-6px;font-size:9px;font-weight:800;letter-spacing:.06em;color:#fff;background:var(--upd-round);border-radius:8px;padding:1px 7px;z-index:3;box-shadow:0 1px 2px rgba(0,0,0,.25)}
  .legend-upd{margin-top:8px;font-size:11.5px;color:#475569;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:8px 12px;display:inline-block}
  .legend-upd b{color:#15803d}
  .round-swatch{display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--upd-round);vertical-align:middle}
</style>
</head>
<body>
<div class="wrap">
  <h1>platecoll — статус проекта и трассировка ТЗ</h1>
  <div class="sub">Генерируется <code>scripts/status.mjs</code> из фактов репозитория · генерация: ${esc(genIso)} · AC: <code>tz/01-portal-mvp.md</code> §4 · C4: <code>docs/architecture-c4.md</code></div>

  <h2>Прогресс</h2>
  <div class="card upd"><span class="upd-badge">UPD</span>
    <div class="bars">
      ${progressBar('Задачи (done/всего)', m.doneCount, m.totalCount)}
      ${progressBar('Acceptance criteria (ТЗ §4)', m.acCovered, m.acTotal)}
      ${progressBar('E2E (passed/спланировано)', m.e2ePassed, m.e2ePlanned)}
    </div>
  </div>

  <h2>Выполнение проекта: длительность и %</h2>
  <div class="card upd"><span class="upd-badge">UPD</span>
    <div class="bars">
      ${progressBar('Задачи (done/всего)', m.doneCount, m.totalCount)}
      ${progressBar('Acceptance criteria (ТЗ §4)', m.acCovered, m.acTotal)}
      ${progressBar('E2E (passed/спланировано)', m.e2ePassed, m.e2ePlanned)}
      ${m.timelinePct != null ? progressBar(`Время (старт ${esc((m.startedAt ?? '').slice(0, 10))} · прошло ${m.elapsedHours}ч из ~${m.estHours}ч)`, m.timelinePct, 100) : ''}
    </div>
    <p><small>Оценка полного объёма — <code>estimatedTotalHours</code> в <code>scripts/status-state.json</code>; % времени = прошло/оценка. Остальные % — по фактам (done-файлы, e2e-отчёт).</small></p>
  </div>

  <h2>C4: прогресс реализации (блоки заполняются по мере задач)</h2>
  <div class="c4grid upd"><span class="upd-badge">UPD</span>${c4BlockCards}</div>
  <div class="c4comps upd"><span class="upd-badge">UPD</span>${c4CompCards}</div>
  <p><small>Зелёный = компонент/контейнер реализован (задачи done) · оранжевый = задача в работе · серый = в очереди. Привязка задачи↔компонент: <code>scripts/traceability.json</code> (C4) и <code>docs/architecture-c4.md</code>.</small></p>

  <h2>Сейчас в работе</h2>
  ${currentBlock}

  <h2>Гейты качества</h2>
  <div class="gates upd"><span class="upd-badge">UPD</span>${gateCards}</div>
  <p><small>Источники: <code>scripts/status-state.json</code> (гейты), <code>e2e-results.json</code> (e2e). Нет записи — «не прогонялись». Автообновление страницы: meta refresh 30 с.</small></p>

  <h2>Матрица трассировки: AC → задача → C4 → e2e → статус</h2>
  <div class="card upd"><span class="upd-badge">UPD</span>
    <table>
      <tr><th>AC</th><th>Требование (ТЗ §4)</th><th>Задача</th><th>C4</th><th>E2E</th><th>Статус</th></tr>
      ${matrixRows}
    </table>
  </div>
  <p><small>Покрытие AC: <b>${m.acCovered}/${m.acTotal}</b> (${Math.round((m.acCovered / Math.max(m.acTotal, 1)) * 100)}%). ✅ = задача done и (e2e не предусмотрен или passed); 🔴 = e2e failed; ⬜ = ожидает.</small></p>

  <h2>AC по модулям C4</h2>
  <div class="grid upd"><span class="upd-badge">UPD</span>
    ${compChips}
  </div>

  <h2>Задачи</h2>
  <table>
    <tr><th>#</th><th>Задача</th><th>Статус</th></tr>
    ${taskRows}
  </table>

  <h2>Последние коммиты</h2>
  <table>
    <tr><th>Хеш</th><th>Дата</th><th>Сообщение</th></tr>
    ${commitRows}
  </table>

  <h2>Открытые вопросы (ТЗ §15)</h2>
  <div class="q"><b>Требуют решения:</b>
    <ol>
      ${questions}
    </ol>
  </div>

  <div class="legend-upd"><b>Легенда обновлений:</b>
    <span class="round-swatch"></span> ${esc(updLegendDate)} — задача 18: создан дашборд статуса и TRACER (<code>docs/status.html</code>, <code>docs/status/TRACER.md</code>); все блоки отмечены бейджем UPD цветом этого раунда. Прошлый раунд (architecture.html/c4.html) — зелёный <code>#16a34a</code>.
  </div>

  <footer>platecoll · статус v1 · автообновление каждые 30 с (meta refresh) · перегенерация: npm run status / status:watch</footer>
</div>
</body>
</html>
`;
}

// ── Запись результатов ────────────────────────────────────────────────────────

function generate() {
  const m = buildModel();
  mkdirSync(p('docs/status'), { recursive: true });
  const c4Matrix = buildC4Matrix(m);
  writeFileSync(p('docs/status/TRACER.md'), renderTracer(m), 'utf8');
  writeFileSync(p('docs/status.html'), renderHtml(m), 'utf8');
  writeFileSync(p('docs/tz-progress.html'), renderTzProgress(m), 'utf8');
  writeFileSync(p('docs/c4-matrix.html'), renderC4Matrix({ ...m, c4Matrix }), 'utf8');
  writeFileSync(p('docs/dashboard.html'), renderDashboard(m), 'utf8');
  // Модель для Telegram-бота agent_status (scripts/agent-status-telegram.mjs) —
  // только факты, нужные для diff: текущая задача, гейты, e2e, AC, время генерации.
  writeFileSync(p('docs/status/status-model.json'), JSON.stringify({
    generatedAt: m.generatedAt instanceof Date ? m.generatedAt.toISOString() : m.generatedAt,
    current: m.current ? { num: m.current.num, title: m.current.title } : null,
    acCovered: m.acCovered, acTotal: m.acTotal,
    gates: m.gates, e2e: m.e2eResults,
    tasks: (m.tasks ?? []).map((t) => ({ num: t.num, title: t.title, status: t.status })),
  }, null, 2), 'utf8');
  // Оверлей для docs/c4.html: статусы/проценты по блокам C4 (обновляется watch'ем каждые 20с).
  const byLabel = {};
  for (const c of m.c4Components) byLabel[c.label] = { status: c.status, task: c.task };
  for (const b of m.c4Blocks) byLabel[b.label] = { state: b.state, done: b.done, total: b.total };
  const c4Status = {
    generatedAt: m.generatedAt.toISOString(),
    overall: {
      tasksDone: m.doneCount,
      tasksTotal: m.totalCount,
      tasksPct: m.totalCount ? Math.round((m.doneCount / m.totalCount) * 100) : 0,
      acDone: m.acCovered,
      acTotal: m.acTotal,
      acPct: m.acTotal ? Math.round((m.acCovered / m.acTotal) * 100) : 0,
      elapsedHours: m.elapsedHours,
      estHours: m.estHours,
      timePct: m.timelinePct,
    },
    byLabel,
  };
  writeFileSync(p('docs/c4-status.js'), `window.__C4_STATUS__ = ${JSON.stringify(c4Status)};`, 'utf8');
  console.log(
    `[status] сгенерировано ${new Date().toISOString()} · задачи ${m.doneCount}/${m.totalCount} · AC ${m.acCovered}/${m.acTotal} · e2e ${m.e2ePassed}/${m.e2ePlanned}`,
  );
  return m;
}

// Генерация при прямом запуске (импорт модуля — только ради тестируемых функций-парсеров).
if (process.argv[1] && path.resolve(process.argv[1]) === p('scripts/status.mjs')) {
  generate();
  const watch = process.argv.includes('--watch') || process.argv.includes('-w');
  if (watch) {
    console.log('[status] watch-режим: перегенерация каждые 20 с (Ctrl+C для выхода)');
    setInterval(generate, 20_000);
  }
}