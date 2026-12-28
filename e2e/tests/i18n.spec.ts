import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль (задача 10): бизнес-логика переводов через HTTP, браузер не нужен
// (работает и при E2E_USE_BROWSER=false). Backend API: E2E_API_URL || http://localhost:3001/api.
// SSR-проверка словарей — axios-ом по HTML (без Playwright-браузера).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';

// Dev-БД (SQLite) — чистка translation-строк и тест-юзера после прогона.
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `i18n${Date.now()}`;

// ──Helpers (паттерн catalog.spec.ts) ───────────────────────────────

function dbRun(sql: string, params: unknown[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.run(sql, params, (err) => {
      db.close();
      err ? reject(err) : resolve();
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

/** Создать обычного пользователя (role='user') и вернуть {token}. */
async function createUserToken(suffix: string): Promise<string> {
  const login = `e2e-i18n-${suffix}-${uniq}`;
  const token = await adminToken();
  await axios.post(
    `${API_URL}/users`,
    { login, email: `${login}@test.local`, password: 'test1234', role: 'user' },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  // С задачи 12 админский POST /users шлёт activation-письмо (outbox), вход до
  // активации → 403 — активируем напрямую (детерминизм; цикл из письма — в me-admin.spec.ts).
  await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [userId]);
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  return loginRes.data.access_token;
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

/** Дать setImmediate-очереди автоперевода отработать (провайдер disabled → no-op). */
const settleQueue = () => new Promise((r) => setTimeout(r, 500));

// Состояние теста
let countryA: number | undefined;
let countryB: number | undefined;
let userLogin: string | undefined;

test.describe('i18n content (задача 10)', () => {
  test.beforeAll(async () => {
    // Страна с RU-названием через admin CRUD → хук scheduleTranslate срабатывает;
    // при disabled-провайдере (нет LIBRETRANSLATE_URL в e2e-окружении) ничего не пишется.
    const h = await adminHeaders();
    const res = await axios.post(
      `${API_URL}/catalog/countries`,
      { slug: `i18n-e2e-a-${uniq}`, nameRu: `Тестленд ${uniq}` },
      h,
    );
    countryA = res.data.id;
    await settleQueue();
  });

  test.afterAll(async () => {
    // Чистка: translation-строки тестовых стран + сами страны + тест-юзер.
    try {
      if (countryA || countryB) {
        const ids = [countryA, countryB].filter((v): v is number => Boolean(v));
        await dbRun(
          `DELETE FROM translation WHERE entity = 'country' AND entityId IN (${ids.map(() => '?').join(',')})`,
          ids,
        );
      }
      if (countryA || countryB) {
        const h = await adminHeaders();
        if (countryA) await axios.delete(`${API_URL}/catalog/countries/${countryA}`, h).catch(() => {});
        if (countryB) await axios.delete(`${API_URL}/catalog/countries/${countryB}`, h).catch(() => {});
      }
      if (userLogin) {
        await dbRun('DELETE FROM "user" WHERE login = ?', [userLogin]);
      }
    } catch {
      // Чистка best-effort — падение cleanup не валит отчёт.
    }
  });

  test('GET /api/i18n/content: нет перевода → карта пуста (фронт fallback RU); авто-хук при disabled-провайдере ничего не пишет', async () => {
    const res = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(countryA) },
    });
    expect(res.status).toBe(200);
    expect(res.data.lang).toBe('en');
    expect(res.data.count).toBe(0);
    expect(res.data.translations[`country:${countryA}:name`]).toBeUndefined();
    // beforeAll создал страну с nameRu (авто-перевод ставился в очередь) — записей нет:
    // провайдер disabled, очередь пропускается с логом, БД не тронута.
    expect(Object.keys(res.data.translations)).toHaveLength(0);
  });

  test('admin PUT manual → перевод есть; повторный прогон manual НЕ перетирается', async () => {
    const h = await adminHeaders();
    const body = { entity: 'country', entityId: countryA, field: 'name', lang: 'en' };

    // Ручная правка админа → source=manual.
    const put1 = await axios.put(
      `${API_URL}/i18n/content`,
      { ...body, value: `Manualland ${uniq}` },
      h,
    );
    expect(put1.status).toBe(200);
    expect(put1.data.source).toBe('manual');

    const get1 = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(countryA) },
    });
    expect(get1.data.translations[`country:${countryA}:name`]).toBe(`Manualland ${uniq}`);

    // Повторная ручная правка перезаписывает предыдущую (manual-приоритет).
    await axios.put(`${API_URL}/i18n/content`, { ...body, value: `Manualland v2 ${uniq}` }, h);

    // Ещё одна страна создаётся → очередной авто-прогон очереди (disabled → no-op):
    // manual-строка первой страны remains нетронутой.
    const other = await axios.post(
      `${API_URL}/catalog/countries`,
      { slug: `i18n-e2e-b-${uniq}`, nameRu: 'Другая страна' },
      h,
    );
    countryB = other.data.id;
    await settleQueue();

    const get2 = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(countryA) },
    });
    expect(get2.data.translations[`country:${countryA}:name`]).toBe(`Manualland v2 ${uniq}`);
  });

  test('PUT manual: без токена → 401; обычный пользователь → 403', async () => {
    const body = {
      entity: 'country',
      entityId: countryA,
      field: 'name',
      lang: 'en',
      value: 'Hack',
    };
    await expect(axios.put(`${API_URL}/i18n/content`, body)).rejects.toMatchObject({
      response: { status: 401 },
    });

    const token = await createUserToken('user');
    userLogin = `e2e-i18n-user-${uniq}`;
    await expect(
      axios.put(`${API_URL}/i18n/content`, body, {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ).rejects.toMatchObject({ response: { status: 403 } });
  });

  test('валидация: неизвестная сущность/язык → 400 (белый список)', async () => {
    const badEntity = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'bogus', lang: 'en' },
      validateStatus: () => true,
    });
    expect(badEntity.status).toBe(400);

    const badLang = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'de' },
      validateStatus: () => true,
    });
    expect(badLang.status).toBe(400);

    const badPut = await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'bogus', entityId: 1, field: 'name', value: 'x' },
      await adminHeaders(),
    ).then(
      (r) => r,
      (e) => e.response,
    );
    expect(badPut.status).toBe(400);
  });

  test('SSR: словари отдаются фронтом — / на RU, /en на EN', async () => {
    // Главная (решение 2026-12-27): поиск + список континентов. Интро-строка
    // «Выберите континент» рендерится всегда (не зависит от ответа API) —
    // детерминированный признак языка SSR-страницы.
    const ru = await axios.get(BASE_URL);
    expect(ru.status).toBe(200);
    expect(String(ru.data)).toContain('Выберите континент');

    const en = await axios.get(`${BASE_URL}/en`);
    expect(en.status).toBe(200);
    expect(String(en.data)).toContain('Choose a continent');

    // Список континентов рендерится в SSR на обоих языках (≥6 континент-ссылок).
    const continentLinks = (html: string) => (html.match(/\/catalog\/continent\//g) ?? []).length;
    expect(continentLinks(String(ru.data))).toBeGreaterThanOrEqual(6);
    expect(continentLinks(String(en.data))).toBeGreaterThanOrEqual(6);
  });
});

// ── Бэклог №1: переопределения UI-строк (entity='ui') ────────────────
// PUT /api/i18n/content entity=ui → GET отдаёт плоскую карту dotted-ключей;
// пустое значение удаляет строку («Сбросить»); не-admin → 403.
// Ключи с префиксом e2e.ui.<uniq> — точечная очистка, демо-оверрайд каталога не трогаем.

test.describe('i18n UI-overrides (Бэклог №1)', () => {
  const uiField = `e2e.ui.${uniq}.label`;
  let uioverUserLogin: string | undefined;

  test.afterAll(async () => {
    try {
      await dbRun(`DELETE FROM translation WHERE entity = 'ui' AND field = ?`, [uiField]);
      if (uioverUserLogin) {
        await dbRun('DELETE FROM "user" WHERE login = ?', [uioverUserLogin]);
      }
    } catch {
      // Чистка best-effort.
    }
  });

  test('admin PUT ui override → GET отдаёт; пустое значение удаляет строку', async () => {
    const h = await adminHeaders();
    const put = await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'ui', field: uiField, lang: 'en', value: `Override ${uniq}` },
      h,
    );
    expect(put.status).toBe(200);
    expect(put.data.source).toBe('manual');

    const get = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'ui', lang: 'en' },
    });
    expect(get.status).toBe(200);
    expect(get.data.translations[uiField]).toBe(`Override ${uniq}`);

    // Сброс: PUT value='' → строка удалена, ключа в карте больше нет.
    const reset = await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'ui', field: uiField, lang: 'en', value: '' },
      h,
    );
    expect(reset.status).toBe(200);
    const get2 = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'ui', lang: 'en' },
    });
    expect(get2.data.translations[uiField]).toBeUndefined();
  });

  test('PUT ui: битый ключ / значение >500 символов → 400', async () => {
    const h = await adminHeaders();
    const badKey = await axios
      .put(
        `${API_URL}/i18n/content`,
        { entity: 'ui', field: 'bad key!', lang: 'en', value: 'x' },
        h,
      )
      .then(
        (r) => r,
        (e) => e.response,
      );
    expect(badKey.status).toBe(400);

    const longValue = await axios
      .put(
        `${API_URL}/i18n/content`,
        { entity: 'ui', field: uiField, lang: 'en', value: 'x'.repeat(501) },
        h,
      )
      .then(
        (r) => r,
        (e) => e.response,
      );
    expect(longValue.status).toBe(400);
  });

  test('PUT ui: не-admin → 403 (переопределение не создаётся)', async () => {
    const token = await createUserToken('uiover');
    uioverUserLogin = `e2e-i18n-uiover-${uniq}`;
    await expect(
      axios.put(
        `${API_URL}/i18n/content`,
        { entity: 'ui', field: uiField, lang: 'en', value: 'Hack' },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    ).rejects.toMatchObject({ response: { status: 403 } });

    const get = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'ui', lang: 'en' },
    });
    expect(get.data.translations[uiField]).toBeUndefined();
  });
});