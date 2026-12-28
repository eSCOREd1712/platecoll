import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 07 (регистрация с email-активацией):
// POST /api/auth/register → user(emailVerified=false) + письмо активации
// (console-транспорт mailer: JSON в apps/backend/data/outbox/*.json);
// вход до активации → 403; GET /api/auth/activate/:token → email_verified=true;
// повторный токен → 409, неизвестный → 404, просроченный → 410;
// resend-activation отзывает старый токен;
// Задача 19 (S4 — user enumeration): дубликат email при register и resend для
// неизвестного/уже подтверждённого email → НЕЙТРАЛЬНЫЙ ответ (тот же 201/200,
// что и при успехе), без создания дубликата и без письма. Фикс дуальной
// проверки: при конфликте тело = ТОЛЬКО {message}, поля user/id/login/emailVerified
// существующего аккаунта не раскрываются вовсе; успех — {message, user:{id,login,email}}.
// публичный профиль GET /api/users/:id без email.
// Фиксы task07: приватность — login===email не отдаётся в публичном профиле;
// привилегии — POST/DELETE /users только admin (AdminGuard), PATCH чужого → 403,
// владелец меняет только profile-поля (role/password в теле игнорируются).
// Backend: :3001.
//
// Токен доставаем из письма: самый свежий JSON-файл outbox с to == наш email,
// ссылка /activate/<token> из text/html (APP_URL default localhost:3000).
// Просроченный токен: expiresAt правится НАПРЯМУЮ в dev-SQLite (тот же приём,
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

function dbAll(sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.all(sql, params, (err, rows) => {
      db.close();
      err ? reject(err) : resolve(rows as Array<Record<string, unknown>>);
    });
  });
}

/** Сколько писем (outbox JSON) отправлено на данный email. */
function countMails(email: string): number {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return 0;
  }
  let n = 0;
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as { to?: string };
      if (rec.to === email) n += 1;
    } catch {
      // чужие/битые файлы пропускаем
    }
  }
  return n;
}

/** Зарегистрировать нового пользователя (assert 201) и запомнить для cleanup. */
const registered: Array<{ id: number; email: string }> = [];
let seq = 0;

async function registerNew(tag: string): Promise<{ id: number; email: string; data: Record<string, unknown> }> {
  const email = `e2e-auth-${tag}-${Date.now()}-${seq++}@test.local`;
  const res = await axios.post(
    `${API_URL}/auth/register`,
    { email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(res.status, `register ${tag}`).toBe(201);
  const data = res.data as { user: { id: number; email: string; login: string } };
  registered.push({ id: data.user.id, email });
  return { id: data.user.id, email, data: data as unknown as Record<string, unknown> };
}

/** Самый свежий激活-токен для email из outbox (console-транспорт mailer). */
function latestMailToken(email: string): string | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return null; // outbox отсутствует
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
  if (mails.length === 0) return null; // EMAIL_VERIFICATION_REQUIRED=false (задача A2): юзер уже verified, письма нет
  mails.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1));
  const m = (mails[0].text + '\n' + mails[0].html).match(TOKEN_RE);
  return m ? m[1] : null;
}

const getActivate = (token: string) =>
  axios.get(`${API_URL}/auth/activate/${token}`, { validateStatus: () => true });

const loginTry = (email: string) =>
  axios.post(`${API_URL}/auth/login`, { login: email, password: PASSWORD }, { validateStatus: () => true });

const resend = (email: string) =>
  axios.post(`${API_URL}/auth/resend-activation`, { email }, { validateStatus: () => true });

// ──Спек ────────────────────────────────────────────────────────────

test.describe('auth register: регистрация с активацией email (задача 07)', () => {
  test.afterAll(async () => {
    // Cleanup: токены активации → SQL; юзеры → admin DELETE /users/:id
    // (JwtAuthGuard, есть в UsersController), при недоступности API — прямой SQL.
    for (const u of registered) {
      await dbRun('DELETE FROM email_activation WHERE userId = ?', [u.id]).catch(() => {});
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
      await dbRun(
        `DELETE FROM email_activation WHERE userId IN (${ids.join(',')})`,
      ).catch(() => {});
      await dbRun(`DELETE FROM "user" WHERE id IN (${ids.join(',')})`).catch(() => {});
    }
  });

  test('AC1 полный цикл: register → письмо → вход 403 → activate → вход OK (JWT)', async () => {
    const { email, data } = await registerNew('full');
    // Ответ регистрации: user {id, login, email} (emailVerified больше не отдаётся —
    // минимум формы), логин по умолчанию = email.
    const user = data.user as { id: number; login: string; email: string };
    expect(Object.keys(user).sort()).toEqual(['email', 'id', 'login']);
    expect(user.login).toBe(email);
    expect(user.email).toBe(email);
    expect(data.message).toContain('email');

    const token = latestMailToken(email);
    // До активации вход запрещён (403 с подсказкой).
    if (!token) {
      test.skip(true, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
      return;
    }

    expect(await statusOf(loginTry(email))).toBe(403);
    // Активация по ссылке из письма.
    const act = await getActivate(token);
    expect(act.status).toBe(200);
    expect(act.data.message).toBeTruthy();
    // После активации вход работает, возвращает JWT.
    const login = await loginTry(email);
    expect(login.status).toBe(200);
    expect(typeof login.data.access_token).toBe('string');
    expect((login.data.access_token as string).split('.')).toHaveLength(3);
  });

  test('AC2 одноразовость: повторный activate того же токена → 409; неизвестный токен → 404', async () => {
    const { email } = await registerNew('once');
    const token = latestMailToken(email);
    if (!token) {
      test.skip(true, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
      return;
    }
    expect((await getActivate(token)).status).toBe(200);
    // Повторное использование уже израсходованного токена → 409.
    expect(await statusOf(getActivate(token))).toBe(409);
    // Неизвестный токен → 404.
    expect(await statusOf(getActivate('deadbeef'.repeat(8)))).toBe(404);
  });

  test('AC3 истечение: просроченный токен → 410 (expiresAt ставим напрямую в SQLite)', async () => {
    const { email } = await registerNew('expired');
    const token = latestMailToken(email);
    // Сервисного механизма «создать старый токен» нет — как прямые записи в
    // collections.spec.ts, уводим expiresAt в прошлое через dev-БД.
    if (!token) {
      test.skip(true, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
      return;
    }
    await dbRun(
      "UPDATE email_activation SET expiresAt = datetime('now', '-1 day') WHERE token = ?",
      [token],
    );
    expect(await statusOf(getActivate(token))).toBe(410);
    // Токен не израсходован — пользователь остался неактивен.
    expect(await statusOf(loginTry(email))).toBe(403);
  });

  test('Resend: новый токен отзывает старый (старый → 404, удалён); уже активированный → нейтральный 200 без письма (задача 19)', async () => {
    const { email } = await registerNew('resend');
    const oldToken = latestMailToken(email);
    if (!oldToken) {
      test.skip(true, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
      return;
    }

    const r1 = await resend(email);
    expect(r1.status).toBe(200); // @HttpCode(HttpStatus.OK)
    const newToken = latestMailToken(email);
    expect(newToken).not.toBe(oldToken);
    // Старый токен отозван: issueAndSendActivation удаляет неиспользованные
    // строки → активация старого даёт 404 (не 409/410 — сверено с auth.service).
    if (!oldToken) {
      test.skip(true, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
      return;
    }
    expect(await statusOf(getActivate(oldToken))).toBe(404);
    expect((await getActivate(newToken)).status).toBe(200);
    // Задача 19 (S4): уже активированный → тот же нейтральный 200, что и при
    // реальной отправке; письмо НЕ отправляется (счётчик писем не растёт).
    const mailsBefore = countMails(email);
    const r2 = await resend(email);
    expect(r2.status).toBe(200);
    expect(countMails(email)).toBe(mailsBefore);
  });

  test('Задача 19 (S4, фикс дуальной проверки): resend неизвестного email → нейтральный 200 без письма', async () => {
    const ghost = `ghost-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
    const res = await resend(ghost);
    expect(res.status).toBe(200);
    // Ответ байт-в-байт как при реальной отправке (RESEND_OK_MESSAGE).
    expect((res.data as { message?: string }).message).toBe(
      'Письмо с ссылкой активации отправлено',
    );
    // Письмо никому не ушло.
    expect(countMails(ghost)).toBe(0);
  });

  test('AC4 публичный профиль GET /users/:id без email (и без passwordHash, и без login=email)', async () => {
    const { id, email } = await registerNew('profile');
    const res = await axios.get(`${API_URL}/users/${id}`, { validateStatus: () => true });
    expect(res.status).toBe(200);
    const profile = res.data as Record<string, unknown>;
    expect(profile.id).toBe(id);
    // Фикс task07 (приватность): login по умолчанию = email — при равенстве
    // поле не отдаётся вовсе; если присутствует — не должно раскрывать email.
    if (profile.login !== undefined && profile.login !== null) {
      expect(profile.login).not.toBe(email);
      expect(String(profile.login)).not.toContain(email);
    }
    expect(Object.keys(profile)).not.toContain('email');
    expect(Object.keys(profile)).not.toContain('passwordHash');
    expect(profile.avatarFileId ?? null).toBeNull();
    expect(profile.about ?? null).toBeNull();
  });

  test('Фикс task07 (привилегии): обычный юзер не создаёт юзеров (403) и не повышает себе role', async () => {
    const { id, email } = await registerNew('privileges');
    // Активация + вход → JWT обычного пользователя (без верификации — сразу).
    const privToken = latestMailToken(email);
    if (privToken) expect((await getActivate(privToken)).status).toBe(200);
    const loginUser = await loginTry(email);
    expect(loginUser.status).toBe(200);
    const h = {
      headers: { Authorization: `Bearer ${loginUser.data.access_token as string}` },
    };

    // POST /users без admin-прав → отклоняет AdminGuard (тело валидно, email есть).
    const tag = Date.now();
    const created = await axios.post(
      `${API_URL}/users`,
      { login: `sec-${tag}`, email: `sec-${tag}@test.local`, password: PASSWORD },
      { ...h, validateStatus: () => true },
    );
    expect(created.status).toBe(403);

    // Попытка повысить себя: role в теле игнорируется, роль остаётся user.
    const patched = await axios.patch(
      `${API_URL}/users/${id}`,
      { role: 'admin' },
      { ...h, validateStatus: () => true },
    );
    expect(patched.status).toBe(200);
    const listRes = await axios.get(`${API_URL}/users`, {
      headers: { Authorization: `Bearer ${await adminToken()}` },
    });
    const me = (listRes.data as Array<{ id: number; role: string }>).find((u) => u.id === id);
    expect(me?.role).toBe('user');
  });

  test('AC5 throttler в e2e не проверяется', async () => {
    test.skip(
      true,
      'троттлер выключен в e2e-окружении THROTTLE_DISABLED=true (ThrottleGuard пропускает всё); лимит 5/мин покрыт unit-тестом RequestThrottleService',
    );
  });

  test('Задача 19 (S4): дубликат email ПОДТВЕРЖДЁННОГО аккаунта → нейтральный 201 БЕЗ поля user и данных аккаунта', async () => {
    const { email, data: first } = await registerNew('dup');
    // Активированный аккаунт — самый опасный сценарий утечки (emailVerified=true чужой).
    const dupToken = latestMailToken(email);
    test.skip(!dupToken, 'EMAIL_VERIFICATION_REQUIRED=false — письма нет, юзер уже verified (задача A2)');
    expect((await getActivate(dupToken as string)).status).toBe(200);
    const mailsAfterFirst = countMails(email);

    const dup = await axios.post(
      `${API_URL}/auth/register`,
      { email, password: PASSWORD },
      { validateStatus: () => true },
    );
    // Статус и message неотличимы от успешной регистрации…
    expect(dup.status).toBe(201);
    expect((dup.data as { message?: string }).message).toBe(
      (first as { message?: string }).message,
    );
    // …но тело — ТОЛЬКО {message}: ключа user НЕТ, чужих id/login/emailVerified нет вовсе.
    expect((dup.data as Record<string, unknown>).user).toBeUndefined();
    expect(Object.keys(dup.data as object)).toEqual(['message']);
    expect(JSON.stringify(dup.data)).not.toContain('emailVerified');
    // Дубликат в БД не создан.
    const rows = await dbAll('SELECT id FROM "user" WHERE email = ?', [email]);
    expect(rows).toHaveLength(1);
    // Письмо повторно не отправлялось.
    expect(countMails(email)).toBe(mailsAfterFirst);
  });
});