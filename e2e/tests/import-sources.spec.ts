import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль (как catalog.spec.ts): чистый админ-API импорта, браузер не нужен.
// Задача 04, AC-12: админ добавляет источник-референс и отключает его;
// запуск импорта по отключённому источнику → 400; SSRF-отказы на create;
// доступ только у admin (без токена 401, юзер 403).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
// Активация созданного юзера правится в dev SQLite (как collections.spec.ts).
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `e2eimp${Date.now()}`;

// ──Helpers ─────────────────────────────────────────────────────────

/** HTTP-статус ответа (или -1, если запрос не долетел). */
async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    const res = (await promise) as { status?: number };
    return res?.status ?? 200;
  } catch (e: unknown) {
    const err = e as { response?: { status?: number } };
    return err?.response?.status ?? -1;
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

const adminHeaders = async () => ({
  headers: { Authorization: `Bearer ${await adminToken()}` },
});

/** Создать источника импорта (stub-адаптер — реального HTTP не будет). */
async function createSource(tag: string, overrides: Record<string, unknown> = {}): Promise<number> {
  const h = await adminHeaders();
  const res = await axios.post(
    `${API_URL}/import/sources`,
    {
      name: `E2E источник ${tag} ${uniq}`,
      url: `https://e2e-src-${tag}-${uniq}.example.org`,
      adapter: 'avtonomer',
      enabled: true,
      ...overrides,
    },
    h,
  );
  expect(res.status).toBeLessThan(300);
  return res.data.id;
}

async function deleteSource(id: number) {
  const h = await adminHeaders();
  await axios.delete(`${API_URL}/import/sources/${id}`, h).catch(() => {});
}

/** Создать обычного пользователя и вернуть его токен. */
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

const createdUserLogins: string[] = [];

async function userToken(tag: string): Promise<string> {
  const login = `e2e-imp-user-${tag}-${uniq}`;
  const h = await adminHeaders();
  // Email обязателен в CreateUserDto; без активации login отдаёт 403.
  await axios.post(`${API_URL}/users`, { login, email: `${login}@test.local`, password: 'test1234', role: 'user' }, h);
  createdUserLogins.push(login);
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  if (rows[0]?.id) {
    await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [rows[0].id]);
  }
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  return loginRes.data.access_token;
}

// ──AC-12: CRUD источников + запуск по отключённому ─────────────────

test.describe('import: источники (AC-12)', () => {
  test.afterAll(async () => {
    for (const login of createdUserLogins) {
      try {
        await dbRun('DELETE FROM "user" WHERE "login" = ?', [login]);
      } catch {
        // cleanup best-effort
      }
    }
  });

  test('админ создаёт источник (name, url, adapter, enabled) — виден в списке', async () => {
    let id: number | undefined;
    try {
      id = await createSource('create');
      const h = await adminHeaders();
      const list = await axios.get(`${API_URL}/import/sources`, h);
      expect(list.status).toBe(200);
      const found = list.data.find((s: { id: number }) => s.id === id);
      expect(found).toBeDefined();
      expect(found.name).toContain(uniq);
      expect(found.url).toContain('example.org');
      expect(found.adapter).toBe('avtonomer');
      expect(found.enabled).toBe(true);

      // GET одного источника.
      const one = await axios.get(`${API_URL}/import/sources/${id}`, h);
      expect(one.status).toBe(200);
      expect(one.data.id).toBe(id);
    } finally {
      if (id) await deleteSource(id);
    }
  });

  test('disable → запуск импорта по источнику даёт 400', async () => {
    let id: number | undefined;
    try {
      id = await createSource('disable');
      const h = await adminHeaders();
      // Отключаем источник.
      const patched = await axios.patch(
        `${API_URL}/import/sources/${id}`,
        { enabled: false },
        h,
      );
      expect(patched.status).toBe(200);
      expect(patched.data.enabled).toBe(false);
      // Запуск джобы по отключённому источнику → 400 (ImportJobService.create).
      const jobStatus = await statusOf(
        axios.post(`${API_URL}/import/jobs`, { source_id: id, mode: 'dry_run' }, h),
      );
      expect(jobStatus).toBe(400);
    } finally {
      if (id) await deleteSource(id);
    }
  });

  test('непригодный URL источника → отказ на create (400)', async () => {
    const h = await adminHeaders();
    // IP-литерал запрещён (assertUsableUrl / SSRF).
    const ipLiteral = await statusOf(
      axios.post(
        `${API_URL}/import/sources`,
        { name: `E2E ip ${uniq}`, url: 'https://127.0.0.1/feed', adapter: 'avtonomer' },
        h,
      ),
    );
    expect(ipLiteral).toBe(400);
    // битый URL (не парсится как URL) → 400.
    const broken = await statusOf(
      axios.post(
        `${API_URL}/import/sources`,
        { name: `E2E broken ${uniq}`, url: 'not-a-url', adapter: 'avtonomer' },
        h,
      ),
    );
    expect(broken).toBe(400);
  });

  test('не-whitelisted host в рантайме: джоба не падает сервер, ошибка — в отчёте', async () => {
    // Whitelist доменов строится из enabled-источников; host, который не
    // резолвится (.invalid — никогда не существует), даёт отказ safe-fetch.
    // Реального HTTP к внешним сайтам нет: DNS-отказ на .invalid.
    let id: number | undefined;
    try {
      id = await createSource('nohost', {
        url: `https://e2e-nohost-${uniq}.invalid`,
        adapter: 'worldlicenseplates',
      });
      const h = await adminHeaders();
      const job = await axios.post(
        `${API_URL}/import/jobs`,
        { source_id: id, mode: 'dry_run' },
        h,
      );
      expect(job.status).toBe(202);
      // Ждём завершения (воркер слота опрашивает очередь каждые ~2с).
      const deadline = Date.now() + 30_000;
      let jobData: { status: string; statsJsonb: Record<string, unknown> | null } = {
        status: 'queued',
        statsJsonb: null,
      };
      while (Date.now() < deadline) {
        jobData = (await axios.get(`${API_URL}/import/jobs/${job.data.id}`, h)).data;
        if (jobData.status === 'done' || jobData.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      expect(jobData.status).toBe('failed');
      // Отчёт содержит ошибку доступа к индексу, а не падение рантайма.
      const error = String(jobData.statsJsonb?.error ?? '');
      expect(error).toMatch(/недоступен|whitelist|отказ|error/i);
    } finally {
      if (id) await deleteSource(id);
    }
  });

  test('доступ к /import/*: без токена 401, обычный юзер 403', async () => {
    // Без авторизации.
    const noAuth = await statusOf(axios.get(`${API_URL}/import/sources`));
    expect(noAuth).toBe(401);
    const noAuthJob = await statusOf(axios.post(`${API_URL}/import/jobs`, { source_id: 1 }));
    expect(noAuthJob).toBe(401);

    // Обычный пользователь (JwtAuthGuard проходит, AdminGuard — 403).
    const token = await userToken('forbidden');
    const h = { headers: { Authorization: `Bearer ${token}` } };
    expect(await statusOf(axios.get(`${API_URL}/import/sources`, h))).toBe(403);
    expect(await statusOf(axios.get(`${API_URL}/import/jobs`, h))).toBe(403);
    expect(await statusOf(axios.post(`${API_URL}/import/jobs`, { source_id: 1 }, h))).toBe(403);
  });
});