/**
 * sync-watch.mjs — фоновый контроль синхронности git↔сервер (задача A5).
 *
 * Каждые 30 минут вызывает проверку scripts/sync-check.mjs. При DRIFT или
 * NO-DEPLOY шлёт telegram через agent-status-telegram.mjs --notify НЕ чаще
 * раза в 30 минут (дедуп — state-файл scripts/sync-check-state.json); при
 * SYNC — полная тишина (и счётчик уведомлений сбрасывается: новая волна
 * drift оповестится сразу). Ошибки ssh/git — только лог, без telegram.
 *
 * Запуск:  node scripts/sync-watch.mjs   (или npm run sync:watch)
 * Токен бота — как у agent_status: TELEGRAM_STATUS_BOT_TOKEN/CHAT в env
 * процесса (см. scripts/agent-status-start.sh).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSync, notifyText, notify, resultLine } from './sync-check.mjs';

const ROOT = join(import.meta.dirname, '..');
const STATE_FILE = join(ROOT, 'scripts', 'sync-check-state.json');
const NOTIFY_EVERY_MS = 30 * 60 * 1000;

const readState = () => { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } };

let lastNotifiedAt = readState().lastNotifiedAt ?? null;

function cycle() {
  let r;
  try {
    r = checkSync();
  } catch (e) {
    console.log(`[sync-watch] ${new Date().toISOString()} ERROR: ${e.message}`);
    return;
  }
  if (r.status === 'SYNC') {
    // Тишина; сброс дедупа — следующий drift оповестится немедленно.
    if (lastNotifiedAt !== null) { lastNotifiedAt = null; writeFileSync(STATE_FILE, JSON.stringify({ lastNotifiedAt }, null, 2)); }
    return;
  }
  const now = Date.now();
  if (lastNotifiedAt !== null && now - lastNotifiedAt < NOTIFY_EVERY_MS) return; // дедуп: не спамим
  const ok = notify(notifyText(r));
  lastNotifiedAt = now;
  writeFileSync(STATE_FILE, JSON.stringify({ lastNotifiedAt }, null, 2));
  console.log(`[sync-watch] ${new Date(now).toISOString()} ${resultLine(r)} → telegram ${ok ? 'отправлен' : 'НЕ отправлен (нет токена?)'}`);
}

console.log(`sync_watch: проверка git↔сервер каждые ${NOTIFY_EVERY_MS / 60000} мин, дедуп state — ${STATE_FILE}`);
cycle();
setInterval(cycle, NOTIFY_EVERY_MS);