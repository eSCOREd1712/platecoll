import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 08 (внутренние сообщения): POST /api/messages {toUserId, body,
// plateTypeId?, instanceId?} — from строго из JWT (ValidationPipe whitelist:true
// отбрасывает лишние поля тела без ошибки); GET incoming/outgoing (пагинация),
// unread-count, thread/:userId (оба направления, старые первыми; входящие помечаются
// прочитанными). Права: аноним → 401, сообщение себе → 400, несуществующий
// получатель → 404, чужая переписка (B о thread A–C) → 403, неизвестный peer → 404.
// Лимиты: тело ≤2000 (2001 → 400, граница 2000 → 201).
// Backend: :3001, THROTTLE_DISABLED=true (лимит отправки 10/мин в e2e не мешает;
// даже с троттлером прогон укладывается — ≤8 POST от юзера A за минуту).
//
// Юзеры регистрируются через публичный API (поток задачи 07: register → письмо
// активации в outbox → activate → login JWT), как в auth-register.spec.ts.
// DELETE API для сообщений нет — cleanup прямым SQL в dev-БД (тот же приём,
// что прямые записи file/instance в collections.spec.ts).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');
const OUTBOX_DIR = process.env.MAIL_OUTBOX_DIR
  ? path.resolve(process.cwd(), process.env.MAIL_OUTBOX_DIR)
  : path.resolve(process.cwd(), 'apps/backend/data/outbox');

const PASSWORD = 'e2e-Test-Passw0rd'; // RegisterDto требует минимум 8 символов
const uniq = `e2e-msg${Date.now()}`;
const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;

// ──Helpers ─────────────────────────────────────────────────────────

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    const res = (await promise) as { status?: number };
    return res?.status ?? 200;
  } catch (e: unknown) {
    return (e as { response?: { status?: number } }).response?.status ?? -1;
  }
}

let adminTokenCache: string | null = null;
async function adminToken(): Promise<string> {
  if (!adminTokenCache) {
    const res = await axios.post(`${API_URL}/auth/login`, {
      login: 'admin',
      password: 'admin123',
    });
    adminTokenCache = res.data.access_token;
  }
  return adminTokenCache!;
}

function dbRun(sql: string, params: unknown[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.run(sql, params, (err) => {
      db.close();
      err ? reject(err) : resolve();
    });
  });
}

function dbAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.all(sql, params, (err, rows) => {
      db.close();
      err ? reject(err) : resolve(rows as T[]);
    });
  });
}

/** Самый свежий激活-токен для email из outbox (console-транспорт mailer). */
function latestMailToken(email: string): string | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    throw new Error(`Outbox не найден: ${OUTBOX_DIR}`);
  }
  interface Mail { sentAt: string; to: string; text: string; html: string }
  const mails: Mail[] = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as Mail;
      if (rec.to === email) mails.push(rec);
    } catch {
      // чужие/битые файлы пропускаем
    }
  }
  if (mails.length === 0) return null; // EMAIL_VERIFICATION_REQUIRED=false (задача A2): юзер уже verified
  mails.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1));
  const m = (mails[0].text + '\n' + mails[0].html).match(TOKEN_RE);
  expect(m, `ссылка /activate/<token> в письме для ${email}`).not.toBeNull();
  return m![1];
}

// Зарегистрированные этим прогоном юзеры (для cleanup в afterAll).
const registered: Array<{ id: number; email: string }> = [];
let seq = 0;

/** Зарегистрировать юзера через публичный API (поток задачи 07: register → activate → login). */
async function registerUser(tag: string): Promise<{ token: string; id: number }> {
  const email = `e2e-msg-${tag}-${uniq}-${seq++}@test.local`;
  const res = await axios.post(
    `${API_URL}/auth/register`,
    { email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(res.status, `register ${tag}`).toBe(201);
  const id = (res.data as { user: { id: number } }).user.id;
  registered.push({ id, email });
  // Активация: токен из письма в outbox (задача 07), затем вход → JWT.
  // Письма нет при EMAIL_VERIFICATION_REQUIRED=false — юзер уже verified (задача A2).
  const actToken = latestMailToken(email);
  if (actToken) {
    const act = await axios.get(`${API_URL}/auth/activate/${actToken}`, { validateStatus: () => true });
    expect(act.status, `activate ${tag}`).toBe(200);
  }
  const login = await axios.post(`${API_URL}/auth/login`, { login: email, password: PASSWORD });
  return { token: login.data.access_token, id };
}

const auth = (u: { token: string }) => ({ headers: { Authorization: `Bearer ${u.token}` } });

/** POST /api/messages без ассерта статуса (проверяет вызывающий). */
function postMessage(
  from: { token: string },
  body: Record<string, unknown>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  return axios
    .post(`${API_URL}/messages`, body, { ...auth(from), validateStatus: () => true })
    .then((r) => ({ status: r.status, data: r.data as Record<string, unknown> }));
}

async function unreadCount(u: { token: string }): Promise<number> {
  const res = await axios.get(`${API_URL}/messages/unread-count`, auth(u));
  return res.data.unread as number;
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('messages: внутренняя переписка (задача 08)', () => {
  let a: { token: string; id: number };
  let b: { token: string; id: number };
  let c: { token: string; id: number };

  test.beforeAll(async () => {
    a = await registerUser('a');
    b = await registerUser('b');
    c = await registerUser('c');
  });

  test.afterAll(async () => {
    // Cleanup: сообщения — прямым SQL (DELETE API у messages нет);
    // юзеры — admin DELETE /users/:id, при недоступности API — SQL
    // (как в auth-register.spec.ts). Порядок: сначала сообщения, потом юзеры.
    if (registered.length) {
      const ids = registered.map((u) => u.id);
      await dbRun(
        `DELETE FROM "message" WHERE fromUserId IN (${ids.join(',')}) OR toUserId IN (${ids.join(',')})`,
      ).catch(() => {});
    }
    try {
      const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
      for (const u of registered) {
        await axios.delete(`${API_URL}/users/${u.id}`, h).catch(() => {});
      }
    } catch {
      // backend недоступен — чистим ниже напрямую
    }
    if (registered.length) {
      const ids = registered.map((u) => u.id);
      await dbRun(`DELETE FROM email_activation WHERE userId IN (${ids.join(',')})`).catch(() => {});
      await dbRun(`DELETE FROM "user" WHERE id IN (${ids.join(',')})`).catch(() => {});
    }
  });

  test('AC1: A → B → 201, from из JWT; unread-count B растёт; сообщение во входящих/исходящих', async () => {
    const u0 = await unreadCount(b);
    const body = `e2e ${uniq} hello-b`;
    const { status, data } = await postMessage(a, { toUserId: b.id, body });
    expect([200, 201]).toContain(status);
    expect(data.id as number).toBeGreaterThan(0);
    expect(data.fromUserId).toBe(a.id); // from строго из JWT
    expect(data.toUserId).toBe(b.id);
    expect(data.body).toBe(body);
    expect(data.readAt ?? null).toBeNull(); // пометка непрочитанного

    expect(await unreadCount(b)).toBe(u0 + 1);

    const inc = await axios.get(`${API_URL}/messages/incoming`, auth(b));
    expect(inc.status).toBe(200);
    expect((inc.data.items as Array<{ id: number }>).some((i) => i.id === data.id)).toBe(true);
    const out = await axios.get(`${API_URL}/messages/outgoing`, auth(a));
    expect(out.status).toBe(200);
    expect((out.data.items as Array<{ id: number }>).some((i) => i.id === data.id)).toBe(true);
  });

  test('AC2: B читает thread/A → сообщение на месте с readAt, ответ B→A тоже в thread; unread обнуляется', async () => {
    // Самодостаточность: своё свежее сообщение + ответ B, чтобы тест не зависел
    // от состояния предыдущих.
    const sent = await postMessage(a, { toUserId: b.id, body: `e2e ${uniq} read-me` });
    expect([200, 201]).toContain(sent.status);
    const reply = await postMessage(b, { toUserId: a.id, body: `e2e ${uniq} reply` });
    expect([200, 201]).toContain(reply.status);

    const thread = await axios.get(`${API_URL}/messages/thread/${a.id}`, auth(b));
    expect(thread.status).toBe(200);
    const items = thread.data.items as Array<{
      id: number;
      fromUserId: number;
      toUserId: number;
      readAt: string | null;
    }>;
    // Входящее A→B помечено прочитанным (readAt проставлен в ответе).
    const incoming = items.find((i) => i.id === sent.data.id);
    expect(incoming).toBeDefined();
    expect(incoming!.readAt).toBeTruthy();
    // Оба направления в переписке.
    expect(items.some((i) => i.fromUserId === a.id && i.toUserId === b.id)).toBe(true);
    expect(items.some((i) => i.fromUserId === b.id && i.toUserId === a.id)).toBe(true);
    // Исходящее B не помечается прочитанным.
    const mine = items.find((i) => i.id === reply.data.id);
    expect(mine).toBeDefined();
    expect(mine!.readAt ?? null).toBeNull();

    // Все непрочитанные B в этом спеке — от A; чтение thread их обнуляет.
    expect(await unreadCount(b)).toBe(0);
  });

  test('AC3: B не может читать переписку A–C → 403; неизвестный peer → 404; аноним → 401', async () => {
    // A пишет C — переписка A–C существует, B её не участник.
    const sent = await postMessage(a, { toUserId: c.id, body: `e2e ${uniq} a-to-c` });
    expect([200, 201]).toContain(sent.status);

    // B запрашивает thread с C → 403 (переписка B–C пуста).
    expect(
      await statusOf(
        axios.get(`${API_URL}/messages/thread/${c.id}`, { ...auth(b), validateStatus: () => true }),
      ),
    ).toBe(403);
    // C запрашивает thread с B — тоже 403 (переписка C–B пуста).
    expect(
      await statusOf(
        axios.get(`${API_URL}/messages/thread/${b.id}`, { ...auth(c), validateStatus: () => true }),
      ),
    ).toBe(403);
    // Несуществующий пользователь → 404 (peer проверяется до переписки).
    expect(
      await statusOf(
        axios.get(`${API_URL}/messages/thread/999999999`, { ...auth(b), validateStatus: () => true }),
      ),
    ).toBe(404);
    // Аноним → 401 (JwtAuthGuard на всех маршрутах).
    expect(
      await statusOf(
        axios.get(`${API_URL}/messages/thread/${a.id}`, { validateStatus: () => true }),
      ),
    ).toBe(401);
  });

  test('AC4: from в теле игнорируется — отправитель всегда из JWT', async () => {
    // ValidationPipe whitelist:true отбрасывает не-DTO поля (from/fromUserId/userId)
    // без ошибки; сервис берёт from из req.user.id (messages.service.create).
    const { status, data } = await postMessage(a, {
      toUserId: b.id,
      body: `e2e ${uniq} spoof`,
      from: { id: c.id, role: 'admin' },
      fromUserId: c.id,
      userId: c.id,
    });
    expect([200, 201]).toContain(status); // лишние поля — не ошибка
    expect(data.fromUserId).toBe(a.id); // from = JWT-юзер, а не подставной
    expect(data.toUserId).toBe(b.id);
  });

  test('Права: сообщение самому себе → 400; анонимный POST → 401', async () => {
    expect(await statusOf(postMessage(a, { toUserId: a.id, body: 'to-self' }))).toBe(400);
    expect(
      await statusOf(
        axios.post(
          `${API_URL}/messages`,
          { toUserId: b.id, body: 'anon' },
          { validateStatus: () => true },
        ),
      ),
    ).toBe(401);
  });

  test('Права: несуществующий получатель → 404', async () => {
    // Сначала убеждаемся, что такого id действительно нет (не ложносрабатываем
    // на автоинкременте).
    const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE id = 999999999');
    expect(rows.length).toBe(0);
    expect(await statusOf(postMessage(a, { toUserId: 999999999, body: 'ghost' }))).toBe(404);
  });

  test('Лимиты: тело 2001 символ → 400; граница 2000 символов → 201', async () => {
    expect(await statusOf(postMessage(a, { toUserId: b.id, body: 'x'.repeat(2001) }))).toBe(400);
    const ok = await postMessage(a, { toUserId: b.id, body: 'x'.repeat(2000) });
    expect([200, 201]).toContain(ok.status);
    expect((ok.data.body as string).length).toBe(2000);
  });
});