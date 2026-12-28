import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль (бэклог задач админки): CRUD через HTTP, браузер не нужен
// (работает и при E2E_USE_BROWSER=false). Backend: :3001, THROTTLE_DISABLED=true.
// Сценарий задачи: POST → виден в списке (новые первыми) → PATCH done/open →
// DELETE; валидация пустого title → 400; не-admin → 403 на всех методах;
// без токена → 401. Приёмы — как в i18n.spec.ts (создание юзера через admin
// API + активация прямым SQL в dev-БД, очистка после прогона).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `backlog${Date.now()}`;

// ──Helpers (паттерн i18n.spec.ts) ──────────────────────────────────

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

const adminHeaders = async () => ({
  headers: { Authorization: `Bearer ${await adminToken()}` },
});

/** Обычный пользователь (role='user'): создание через admin API + активация SQL. */
async function createUserToken(login: string): Promise<string> {
  await axios.post(
    `${API_URL}/users`,
    { login, email: `${login}@test.local`, password: 'test1234', role: 'user' },
    await adminHeaders(),
  );
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  // Вход неактивированного email запрещён (задача 07) — активируем напрямую (детерминизм).
  await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [userId]);
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  return loginRes.data.access_token;
}

/** Ожидание статуса без исключения axios (для проверяемых ошибок). */
async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    const res = (await promise) as { status?: number };
    return res?.status ?? 200;
  } catch (e: unknown) {
    return (e as { response?: { status?: number } }).response?.status ?? -1;
  }
}

const userLogin = `e2e-bl-${uniq}`;
let userToken = '';

test.describe('бэклог задач админки (CRUD)', () => {
  test.beforeAll(async () => {
    userToken = await createUserToken(userLogin);
  });

  test('POST → список (новые первыми) → переключение done/open → DELETE', async () => {
    const h = await adminHeaders();
    const title1 = `первая запись ${uniq}`;
    const title2 = `вторая запись ${uniq}`;

    // POST → 201, статус open по умолчанию.
    const created1 = await axios.post(`${API_URL}/admin/backlog`, { title: title1 }, h);
    expect(created1.status).toBe(201);
    expect(created1.data.status).toBe('open');
    expect(created1.data.id).toBeTruthy();
    const created2 = await axios.post(`${API_URL}/admin/backlog`, { title: title2 }, h);
    expect(created2.status).toBe(201);

    // Список: обе записи на месте, новые первыми (createdAt DESC, id DESC).
    const list = await axios.get(`${API_URL}/admin/backlog`, h);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.data)).toBe(true);
    const ids: number[] = list.data.map((i: { id: number }) => i.id);
    expect(ids).toContain(created1.data.id);
    expect(ids).toContain(created2.data.id);
    expect(ids.indexOf(created2.data.id)).toBeLessThan(ids.indexOf(created1.data.id));

    // PATCH status=done → 200; обратное переключение open → 200.
    const done = await axios.patch(
      `${API_URL}/admin/backlog/${created1.data.id}`,
      { status: 'done' },
      h,
    );
    expect(done.status).toBe(200);
    expect(done.data.status).toBe('done');
    const reopened = await axios.patch(
      `${API_URL}/admin/backlog/${created1.data.id}`,
      { status: 'open' },
      h,
    );
    expect(reopened.status).toBe(200);
    expect(reopened.data.status).toBe('open');

    // Неверный статус → 400; существующая запись при этом не менялась.
    expect(
      await statusOf(
        axios.patch(`${API_URL}/admin/backlog/${created1.data.id}`, { status: 'bogus' }, h),
      ),
    ).toBe(400);

    // Пустой title → 400 (валидация DTO).
    expect(await statusOf(axios.post(`${API_URL}/admin/backlog`, { title: '' }, h))).toBe(400);
    expect(await statusOf(axios.post(`${API_URL}/admin/backlog`, {}, h))).toBe(400);

    // Несуществующая запись → 404.
    expect(
      await statusOf(axios.patch(`${API_URL}/admin/backlog/999999`, { status: 'done' }, h)),
    ).toBe(404);

    // DELETE → 200; из списка пропала; повторное удаление → 404.
    const del = await axios.delete(`${API_URL}/admin/backlog/${created1.data.id}`, h);
    expect(del.status).toBe(200);
    const afterDelete = await axios.get(`${API_URL}/admin/backlog`, h);
    expect(afterDelete.data.map((i: { id: number }) => i.id)).not.toContain(created1.data.id);
    expect(
      await statusOf(axios.delete(`${API_URL}/admin/backlog/${created1.data.id}`, h)),
    ).toBe(404);

    // Уборка второй записи сценария.
    await axios.delete(`${API_URL}/admin/backlog/${created2.data.id}`, h);
  });

  test('права: не-admin → 403 на всех методах; без токена → 401', async () => {
    const uh = { headers: { Authorization: `Bearer ${userToken}` } };

    expect(await statusOf(axios.get(`${API_URL}/admin/backlog`, uh))).toBe(403);
    expect(
      await statusOf(axios.post(`${API_URL}/admin/backlog`, { title: 'чужая попытка' }, uh)),
    ).toBe(403);
    expect(
      await statusOf(axios.patch(`${API_URL}/admin/backlog/1`, { status: 'done' }, uh)),
    ).toBe(403);
    expect(await statusOf(axios.delete(`${API_URL}/admin/backlog/1`, uh))).toBe(403);

    // Без JWT — JwtAuthGuard отбивает до AdminGuard.
    expect(await statusOf(axios.get(`${API_URL}/admin/backlog`))).toBe(401);
    expect(await statusOf(axios.post(`${API_URL}/admin/backlog`, { title: 'x' }))).toBe(401);
  });

  test.afterAll(async () => {
    // Очистка: тестовые записи блога и созданный юзер (audit_log не чистим — append-only).
    await dbRun('DELETE FROM task_backlog WHERE title LIKE ?', [`%${uniq}%`]);
    await dbRun('DELETE FROM "user" WHERE login = ?', [userLogin]);
  });
});