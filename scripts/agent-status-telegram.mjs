/**
 * agent-status-telegram.mjs — Telegram-бот @agent_status: события статуса проекта.
 *
 * Что шлёт (в чат TELEGRAM_STATUS_CHAT, опционально в топик TELEGRAM_STATUS_TOPIC):
 *   1) смена текущей задачи — «🔨 Задача NN в работе: <title>» (+ смена статуса: закрыта/взята);
 *   2) закрытие задачи — «✅ Задача NN завершена успешно. Перехожу к задаче M — продолжать?»;
 *   3) деградация гейтов — lint/unit/audit ok→fail и наоборот;
 *   4) недоступность OpenRouter — при ошибках провайдера агент сам не пишет; бот шлёт
 *      «⚠️ OpenRouter недоступен» когда watch не может получить свежие статусы ИЛИ
 *      через ручной хук: node scripts/agent-status-telegram.mjs --notify "текст".
 *
 * Состояние — scripts/status-telegram-state.json (без истории в git-смысле: коммитим
 * вместе с генератами, чтобы перезапуск watch не дублировал сообщения).
 *
 * Источник фактов: docs/status/status-model.json (пишет status.mjs --json) +
 * e2e-results.json + свежесть генератов (mtime; протух > 90с = «агент не отвечает»).
 *
 * Настройка: TELEGRAM_STATUS_BOT_TOKEN + TELEGRAM_STATUS_CHAT (+TOPIC) в окружении
 * watch-процесса (см. нижнюю часть файла). Одиночный прогон: node agent-status-telegram.mjs.
 * В watch-режиме: --watch (проверка каждые 60с). Ручное сообщение: --notify "текст".
 */

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const has = (n) => args.includes(n);

const TOKEN = process.env.TELEGRAM_STATUS_BOT_TOKEN ?? '';
const CHAT = process.env.TELEGRAM_STATUS_CHAT ?? '';
const TOPIC = process.env.TELEGRAM_STATUS_TOPIC ?? '';
const STATE_FILE = join(ROOT, 'scripts', 'status-telegram-state.json');
const MODEL_FILE = join(ROOT, 'docs', 'status', 'status-model.json');
const E2E_FILE = join(ROOT, 'e2e-results.json');
const MODEL_MAX_AGE_MS = 90_000;

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

async function send(text) {
  if (!TOKEN || !CHAT) return false;
  const body = { chat_id: CHAT, text, disable_web_page_preview: true };
  if (TOPIC) body.message_thread_id = Number(TOPIC);
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch { return false; }
}

/** Актуальная модель статуса; null если генерат протух (агент/watch не работает). */
function freshModel() {
  const m = readJson(MODEL_FILE);
  if (!m) return null;
  const age = Date.now() - statSync(MODEL_FILE).mtimeMs;
  return age > MODEL_MAX_AGE_MS ? null : m;
}

function statusModel() {
  // status.mjs пишет модель по --json (добавлено там же); fallback — собрать из сгенератов нельзя
  return readJson(MODEL_FILE);
}

function diff(prev, cur) {
  const msgs = [];
  const pt = prev.current?.num ?? null, ct = cur.current?.num ?? null;
  const titleOf = (m, n) => m.tasks?.find((t) => t.num === n)?.title ?? '';
  // Закрытия задач — независимо от смены current: статус задачи done в модели
  const prevDone = new Set((prev.tasks ?? []).filter((t) => t.status === 'done').map((t) => t.num));
  const curTasks = new Map((cur.tasks ?? []).map((t) => [t.num, t]));
  for (const [n, t] of curTasks) {
    if (t.status === 'done' && !prevDone.has(n) && !(prev.tasks ?? []).some((x) => x.num === n && x.status === 'done')) {
      msgs.push(`✅ Задача ${n} завершена успешно${t.title ? `: ${t.title}` : ''}${Number(n) !== Number(ct) ? `. Перехожу к задаче ${ct ?? '—'} — продолжать?` : ''}`);
    }
  }
  if (pt !== ct) {
    if (pt != null) {
      const stillTodo = (cur.tasks ?? []).some((t) => t.num === pt && t.status !== 'done');
      msgs.push(stillTodo
        ? `⏸ Задача ${pt} приостановлена (переключение на ${ct ?? '—'})`
        : `✅ Задача ${pt} завершена успешно${ct != null ? `. Перехожу к задаче ${ct} — продолжать?` : '. Все задачи выполнены'}`);
    }
    if (ct != null) msgs.push(`🔨 Задача ${ct} в работе: ${titleOf(cur, ct)}`);
    else if (prev.generatedAt && !pt) msgs.push('ℹ️ Активная задача сброшена');
  }
  // гейты
  for (const [g, now] of Object.entries(cur.gates ?? {})) {
    if (!now || typeof now !== 'object' || !now.status) continue; // estimated* и прочее

    const was = prev.gates?.[g]?.status;
    if (was && was !== now.status && now.status !== 'ok') msgs.push(`⚠️ Гейт ${g}: ${was} → ${now.status}${now.detail ? ` (${now.detail})` : ''}`);
    if (was && was !== now.status && now.status === 'ok' && was !== 'ok') msgs.push(`✅ Гейт ${g} восстановлен (ok)`);
  }
  // e2e-деградация
  const pe = prev.e2e ?? {}, ce = cur.e2e ?? {};
  for (const spec of Object.keys(ce)) {
    if (pe[spec] === 'passed' && ce[spec] === 'failed') msgs.push(`❌ e2e упал: ${spec}`);
  }
  // недоступность OpenRouter: агент перестал обновлять статусы
  const stale = cur.generatedAt && (Date.now() - Date.parse(cur.generatedAt) > 120_000);
  if (stale) msgs.push('⚠️ OpenRouter/агент недоступен? Статусы не обновлялись >2 мин');
  return msgs;
}

async function cycle() {
  const cur = statusModel();
  const state = readJson(STATE_FILE) ?? { sent: 0 };
  if (!cur) {
    if (!state.notifiedStale) {
      const ok = await send('⚠️ agent_status: не могу прочитать свежий статус (docs/status/status-model.json отсутствует или протух >90с) — возможно, OpenRouter недоступен или watch остановлен.');
      if (ok) { state.notifiedStale = true; writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
    }
    return false;
  }
  state.notifiedStale = false;
  const msgs = state.prev ? diff(state.prev, cur) : (has('--init-quiet') ? [] : [`ℹ️ agent_status: мониторинг запущен. Текущая: ${cur.current ? `задача ${cur.current.num} — ${cur.current.title}` : 'нет активной'} · AC ${cur.acCovered}/${cur.acTotal}`]);
  state.prev = { current: cur.current ? { num: cur.current.num } : null, gates: cur.gates, e2e: cur.e2e, generatedAt: cur.generatedAt, acCovered: cur.acCovered, acTotal: cur.acTotal, tasks: cur.tasks };
  let ok = true;
  for (const m of msgs) ok = (await send(`[platecoll] ${m}`)) && ok;
  if (msgs.length) state.sent += msgs.length;
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  return ok;
}

// вручную послать произвольное сообщение (используется агентом при ошибках провайдера)
if (has('--notify')) {
  const text = argVal('--notify') ?? args[args.indexOf('--notify') + 1] ?? '';
  const ok = await send(`[platecoll] ${text}`);
  process.exit(ok ? 0 : 1);
}


// ── Интерактив: ответы на сообщения пользователя ─────────────────────────────
function moneyOf(project) {
  try {
    const d = readJson(join(ROOT, '..', 'pi-hub', 'costs', project + '.json'));
    if (!d) return null;
    const total = (d.total ?? 0) + (d.pending ?? 0);
    const min = a => Math.round((a ?? 0) / 60000);
    return `$${total.toFixed(3)} (агенты ${min(d.totalAgentMs + d.pendingAgentMs)}м + пользователь ${min(d.totalUserMs + d.pendingUserMs)}м, сессий ${d.sessions})`;
  } catch { return null; }
}
function statusText() {
  const m = readJson(MODEL_FILE);
  if (!m) return '⚠️ Статус недоступен (нет свежего status-model.json — watch не работает или OpenRouter недоступен).';
  const gates = Object.entries(m.gates ?? {}).filter(([, v]) => v && v.status).map(([k, v]) => `${k} ${v.status === 'ok' ? '✅' : v.status === 'warn' ? '⚠️' : '❌'}`).join(' · ');
  const e2e = m.e2e ? Object.values(m.e2e) : [];
  const e2ePass = e2e.filter((v) => v === 'passed').length;
  const money = moneyOf('platecoll');
  return `📊 platecoll\n🔨 В работе: ${m.current ? `задача ${m.current.num} — ${m.current.title}` : 'нет активной'}\n📈 AC ТЗ: ${m.acCovered}/${m.acTotal}\n🎯 Гейты: ${gates || '—'}\n🧪 e2e: ${e2ePass}/${e2e.length}\n💰 Учёт: ${money ?? 'н/д'}\n⏱ Генерация: ${(m.generatedAt || '').slice(11, 19)}`;
}
function tasksText() {
  const m = readJson(MODEL_FILE);
  if (!m?.tasks) return '⚠️ Список задач недоступен.';
  const lines = m.tasks.map((t) => `${t.status === 'done' ? '✅' : t.status === 'current' ? '🔨' : '⬜'} ${t.num}. ${t.title}`);
  return '📋 Задачи platecoll:\n' + lines.join('\n');
}
function taskDetailText(num) {
  const m = readJson(MODEL_FILE);
  if (!m?.tasks) return null;
  const t = m.tasks.find((x) => String(x.num) === String(num));
  if (!t) return null;
  let extra = '';
  try {
    const f = existsSync(join(ROOT, 'tasks', 'done', `${num}.md`)) ? join(ROOT, 'tasks', 'done', `${num}.md`) : join(ROOT, 'tasks', `${num}.md`);
    const txt = readFileSync(f, 'utf8');
    const i = txt.indexOf('## Acceptance criteria');
    const block = i >= 0 ? txt.slice(i, txt.indexOf('\n## ', i + 5) === -1 ? undefined : txt.indexOf('\n## ', i + 5)) : '';
    const cbs = [...block.matchAll(/^-\s\[(.)\]\s(.+)$/gm)].map(([, mark, body]) => `${mark === 'x' ? '✅' : '⬜'} ${body.trim().slice(0, 80)}`);
    if (cbs.length) extra = '\n' + cbs.join('\n');
  } catch {}
  const status = t.status === 'done' ? '✅ закрыта' : t.status === 'current' ? '🔨 в работе' : '⬜ в очереди';
  return `🔧 Задача ${t.num}. ${t.title}\nСтатус: ${status}${extra}`;
}

const UPDATES_OFFSET_FILE = join(ROOT, 'scripts', 'status-telegram-offset.txt');
async function pollUpdates() {
  const off = existsSync(UPDATES_OFFSET_FILE) ? readFileSync(UPDATES_OFFSET_FILE, 'utf8').trim() : '0';
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates?timeout=0&offset=${off}`, { signal: AbortSignal.timeout(10_000) });
  const d = await r.json();
  for (const u of d.result ?? []) {
    const text = (u.message?.text ?? '').trim().toLowerCase();
    if (text) {
      let reply = null;
      const mNum = text.match(/(?:задач[аеу]|task)\s*(\d{1,2})|детали(?:\s+по)?\s*(?:задач[аеу]\s*)?(\d{1,2})/);
      const taskNum = mNum ? (mNum[1] || mNum[2]) : null;
      if (text.startsWith('статус') || text.includes('current status')) reply = statusText();
      else if (/(деньг|стоимост|затрат|money|cost)/.test(text)) { const m = moneyOf('platecoll'); reply = m ? `💰 platecoll: ${m}` : 'Учёт не привязан.'; }
      else if (text.startsWith('задачи') || text.startsWith('tasks')) reply = tasksText();
      else if (taskNum) reply = taskDetailText(taskNum) ?? `Задачи ${taskNum} нет в списке.`;
      else if (text.startsWith('/help') || text === 'help') reply = 'Команды: «статус» · «деньги» · «задачи» · «детали по NN»';
      if (reply) await send(reply);
    }
    writeFileSync(UPDATES_OFFSET_FILE, String(u.update_id + 1));
  }
}

if (has('--watch')) {
  console.log('agent_status: watch каждые 60с, состояние —', STATE_FILE);
  await cycle();
  setInterval(cycle, 60_000);
  setInterval(() => pollUpdates().catch(() => {}), 60_000);
} else {
  const ok = await cycle();
  process.exit(ok ? 0 : 1);
}
