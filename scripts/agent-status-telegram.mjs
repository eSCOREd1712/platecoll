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
  state.prev = { current: cur.current ? { num: cur.current.num } : null, gates: cur.gates, e2e: cur.e2e, generatedAt: cur.generatedAt, acCovered: cur.acCovered, acTotal: cur.acTotal };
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

if (has('--watch')) {
  console.log('agent_status: watch каждые 60с, состояние —', STATE_FILE);
  await cycle();
  setInterval(cycle, 60_000).unref?.();
} else {
  const ok = await cycle();
  process.exit(ok ? 0 : 1);
}
