/**
 * sync-check.mjs — сверка локального git HEAD с версией на сервере (задача A5).
 *
 * Локальный git (rev-parse HEAD + dirty-статус) vs REVISION-файл на сервере
 * (пишет scripts/deploy/record-revision.sh в конце деплоя):
 *   SYNC      — HEAD совпадает с сервером, рабочее дерево чистое          (exit 0)
 *   DRIFT     — хэши расходятся ИЛИ есть незакоммиченные изменения        (exit 1)
 *   NO-DEPLOY — REVISION-файла на сервере нет: «сервер ещё не задеплоен»  (exit 2)
 *   ERROR     — ssh/git недоступны                                        (exit 3)
 *
 * Настройки через env: SYNC_SERVER (дефолт root@157.228.170.91),
 * SYNC_SSH_KEY (~/.hub/key), SYNC_SSH_PORT (22), SYNC_REVISION_PATH
 * (/opt/platecoll/REVISION).
 *
 * Опция --telegram: при DRIFT/NO-DEPLOY шлёт сообщение через
 * agent-status-telegram.mjs --notify; при SYNC — тишина.
 * Запуск: node scripts/sync-check.mjs [--telegram]  (или npm run sync:check)
 * Фоновый контроль с дедупом — scripts/sync-watch.mjs (npm run sync:watch).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SERVER = process.env.SYNC_SERVER ?? 'root@157.228.170.91';
const KEY = process.env.SYNC_SSH_KEY ?? join(homedir(), '.hub', 'key');
const PORT = process.env.SYNC_SSH_PORT ?? '22';
const REVISION_FILE = process.env.SYNC_REVISION_PATH ?? '/opt/platecoll/REVISION';

// Ключи — строковые значения status из checkSync() (process.exit ищет по ним).
export const EXIT = { SYNC: 0, DRIFT: 1, 'NO-DEPLOY': 2, ERROR: 3 };

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** Чтение REVISION с сервера; null = файла нет («сервер ещё не задеплоен»). */
function readServerRevision() {
  try {
    const out = execFileSync('ssh', [
      '-i', KEY, '-p', PORT,
      '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes',
      SERVER, `cat '${REVISION_FILE}'`,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out.trim();
  } catch (e) {
    const err = String(e.stderr ?? '');
    // «No such file» — сервер доступен, но версии ещё нет → NO-DEPLOY.
    if (/no such file/i.test(err)) return null;
    throw new Error(`ssh до ${SERVER} не удался: ${err.split('\n')[0] || 'неизвестная ошибка'}`);
  }
}

/**
 * @{status, localShort, localFull, dirty, serverHash, reason}
 * reason: 'hash-mismatch' | 'dirty' (для DRIFT), null для остальных.
 */
export function checkSync() {
  const localFull = git(['rev-parse', 'HEAD']);
  const localShort = localFull.slice(0, 7);
  const dirty = git(['status', '--porcelain']).length > 0;

  const content = readServerRevision();
  const serverHash = content ? content.split(/\s+/)[0] : '';
  if (!serverHash) return { status: 'NO-DEPLOY', localShort, localFull, dirty, serverHash: '', reason: null };

  const synced = serverHash === localShort || localFull.startsWith(serverHash);
  if (!synced) return { status: 'DRIFT', localShort, localFull, dirty, serverHash, reason: 'hash-mismatch' };
  if (dirty) return { status: 'DRIFT', localShort, localFull, dirty, serverHash, reason: 'dirty' };
  return { status: 'SYNC', localShort, localFull, dirty, serverHash, reason: null };
}

/** Человекочитаемая строка результата (для stdout). */
export function resultLine(r) {
  switch (r.status) {
    case 'SYNC': return `SYNC: локальный git ${r.localShort} == сервер ${r.serverHash}`;
    case 'DRIFT': return r.reason === 'dirty'
      ? `DRIFT: HEAD ${r.localShort} == сервер ${r.serverHash}, но есть незакоммиченные изменения`
      : `DRIFT: локальный git ${r.localShort} ≠ сервер ${r.serverHash}${r.dirty ? ' (+незакоммиченные изменения)' : ''}`;
    default: return `NO-DEPLOY: сервер ещё не задеплоен (${REVISION_FILE} отсутствует)`;
  }
}

/** Текст для telegram по результату; null = слать нечего (SYNC). */
export function notifyText(r) {
  if (r.status === 'SYNC') return null;
  if (r.status === 'NO-DEPLOY') return 'Сервер ещё не задеплоен — жду команду пуша и деплоя';
  if (r.reason === 'dirty') {
    return `Синхронизация: локальный git ${r.localShort} содержит незакоммиченные изменения (HEAD == сервер ${r.serverHash}) — нужен коммит, пуш и деплой`;
  }
  const dirtyNote = r.dirty ? '; плюс незакоммиченные изменения' : '';
  return `Синхронизация: локальный git ${r.localShort} ≠ сервер ${r.serverHash} — нужен деплой (команда пуша GitHub + deploy)${dirtyNote}`;
}

/** Отправка через agent-status-telegram.mjs --notify; true = принято ботом. */
export function notify(text) {
  const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'agent-status-telegram.mjs'), '--notify', text], { stdio: 'ignore' });
  return res.status === 0;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const isCli = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isCli) {
  let r;
  try {
    r = checkSync();
  } catch (e) {
    console.error(`ERROR: ${e.message}`);
    process.exit(EXIT.ERROR);
  }
  console.log(resultLine(r));
  if (process.argv.includes('--telegram')) {
    const text = notifyText(r);
    if (text) console.log(notify(text) ? '→ telegram-уведомление отправлено' : '✗ telegram не отправлен (нет TELEGRAM_STATUS_BOT_TOKEN/CHAT?)');
  }
  process.exit(EXIT[r.status]);
}