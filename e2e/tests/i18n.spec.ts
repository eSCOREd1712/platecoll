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

  test('GET /api/i18n/content: новая страна автопереводится (провайдер Google всегда включён, 28.12)', async () => {
    // beforeAll создал страну с nameRu → очередь автоперевода ставит EN-перевод
    // (провайдер Google Translate активен всегда). Ждём до 5с (фоновая очередь).
    let translated: Record<string, string> = {};
    for (let attempt = 0; attempt < 10; attempt++) {
      const res = await axios.get(`${API_URL}/i18n/content`, {
        params: { entity: 'country', lang: 'en', ids: String(countryA) },
      });
      expect(res.status).toBe(200);
      expect(res.data.lang).toBe('en');
      translated = res.data.translations ?? {};
      if (translated[`country:${countryA}:name`]) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(translated[`country:${countryA}:name`]).toBeTruthy();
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

    // Главная (28.12): карта континентов (SSR-svg) вместо списка ссылок.
    expect(String(ru.data)).toContain('viewBox="0 0 1000 500"');
    expect(String(en.data)).toContain('viewBox="0 0 1000 500"');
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

// ── Задача A1: GET /api/admin/i18n/content-full — предзаполнение /admin/i18n ──
// Все записи сущности: RU из колонок справочников, EN = перевод ?? базовый
// EN-источник (country→nameEn, period→titleEn). admin-only (JwtAuthGuard+AdminGuard).

test.describe('content-full — предзаполнение RU+EN (задача A1)', () => {
  // Страна без перевода и без nameEn-колонки → en=null;
  // страна с nameEn-колонкой → en=nameEn; страна с manual-переводом → en=перевод.
  let a1NoTr: number | undefined;
  let a1Base: number | undefined;
  let a1Tr: number | undefined;
  let a1Period: number | undefined;
  let a1UserLogin: string | undefined;

  test.beforeAll(async () => {
    const h = await adminHeaders();
    const noTr = await axios.post(
      `${API_URL}/catalog/countries`,
      { slug: `a1-notr-${uniq}`, nameRu: `А1 Без перевода ${uniq}` },
      h,
    );
    a1NoTr = noTr.data.id;
    const base = await axios.post(
      `${API_URL}/catalog/countries`,
      { slug: `a1-base-${uniq}`, nameRu: `А1 База ${uniq}`, nameEn: `A1 Base ${uniq}` },
      h,
    );
    a1Base = base.data.id;
    const tr = await axios.post(
      `${API_URL}/catalog/countries`,
      { slug: `a1-tr-${uniq}`, nameRu: `А1 Перевод ${uniq}`, nameEn: `A1 Column ${uniq}` },
      h,
    );
    a1Tr = tr.data.id;
    // Manual-перевод EN — должен перекрывать nameEn-колонку в content-full.
    await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'country', entityId: a1Tr, field: 'name', lang: 'en', value: `A1 Manual ${uniq}` },
      h,
    );
    // Период без titleEn и без перевода → en=null; countryId нужен фронту для фильтра.
    const period = await axios.post(
      `${API_URL}/catalog/periods`,
      { countryId: a1Base, titleRu: `А1 период ${uniq}` },
      h,
    );
    a1Period = period.data.id;
    await settleQueue();
  });

  test.afterAll(async () => {
    // Чистка best-effort: период → страны → translation-строки → тест-юзер.
    try {
      const h = await adminHeaders();
      if (a1Period) await axios.delete(`${API_URL}/catalog/periods/${a1Period}`, h).catch(() => {});
      for (const id of [a1NoTr, a1Base, a1Tr]) {
        if (id) await axios.delete(`${API_URL}/catalog/countries/${id}`, h).catch(() => {});
      }
      const ids = [a1NoTr, a1Base, a1Tr].filter((v): v is number => Boolean(v));
      if (ids.length) {
        await dbRun(
          `DELETE FROM translation WHERE entity = 'country' AND entityId IN (${ids.map(() => '?').join(',')})`,
          ids,
        );
      }
      if (a1UserLogin) {
        await dbRun('DELETE FROM "user" WHERE login = ?', [a1UserLogin]);
      }
    } catch {
      // Чистка best-effort — падение cleanup не валит отчёт.
    }
  });

  test('content-full country: без перевода en=null; с nameEn-колонкой en=nameEn; перевод перекрывает колонку', async () => {
    const res = await axios.get(`${API_URL}/admin/i18n/content-full`, {
      params: { entity: 'country' },
      headers: (await adminHeaders()).headers,
    });
    expect(res.status).toBe(200);
    expect(res.data.entity).toBe('country');
    const items = res.data.items as Array<{ entityId: number; ru: string | null; en: string | null }>;
    expect(res.data.count).toBe(items.length);
    const byId = new Map(items.map((it) => [it.entityId, it]));

    // Страна без перевода и без nameEn-колонки → en=null (предзаполнить нечем).
    expect(byId.get(a1NoTr!)?.ru).toBe(`А1 Без перевода ${uniq}`);
    expect(byId.get(a1NoTr!)?.en).toBeNull();

    // Базовый EN-источник — колонка nameEn (перевода нет).
    expect(byId.get(a1Base!)?.ru).toBe(`А1 База ${uniq}`);
    expect(byId.get(a1Base!)?.en).toBe(`A1 Base ${uniq}`);

    // Manual-перевод перекрывает nameEn-колонку.
    expect(byId.get(a1Tr!)?.en).toBe(`A1 Manual ${uniq}`);
  });

  test('content-full period: RU=titleRu, en=null (нет titleEn/перевода), countryId проставлен', async () => {
    const res = await axios.get(`${API_URL}/admin/i18n/content-full`, {
      params: { entity: 'period' },
      headers: (await adminHeaders()).headers,
    });
    expect(res.status).toBe(200);
    const item = (res.data.items as Array<{ entityId: number; ru: string | null; en: string | null; countryId?: number }>)
      .find((it) => it.entityId === a1Period);
    expect(item).toBeDefined();
    expect(item?.ru).toBe(`А1 период ${uniq}`);
    expect(item?.en).toBeNull();
    expect(item?.countryId).toBe(a1Base);
  });

  test('правка EN country через PUT видна в content-full и в публичном GET', async () => {
    const h = await adminHeaders();
    const put = await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'country', entityId: a1NoTr, field: 'name', lang: 'en', value: `A1 Edited ${uniq}` },
      h,
    );
    expect(put.status).toBe(200);
    expect(put.data.source).toBe('manual');

    const full = await axios.get(`${API_URL}/admin/i18n/content-full`, {
      params: { entity: 'country' },
      headers: h.headers,
    });
    const item = (full.data.items as Array<{ entityId: number; en: string | null }>)
      .find((it) => it.entityId === a1NoTr);
    expect(item?.en).toBe(`A1 Edited ${uniq}`);

    // Публичная карта переводов тоже отдаёт новую строку (не сломали GET /i18n/content).
    const pub = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(a1NoTr) },
    });
    expect(pub.data.translations[`country:${a1NoTr}:name`]).toBe(`A1 Edited ${uniq}`);
  });

  test('content-full: без токена → 401; обычный пользователь → 403; entity=ui/bogus → 400', async () => {
    await expect(
      axios.get(`${API_URL}/admin/i18n/content-full`, { params: { entity: 'country' } }),
    ).rejects.toMatchObject({ response: { status: 401 } });

    const token = await createUserToken('a1');
    a1UserLogin = `e2e-i18n-a1-${uniq}`;
    await expect(
      axios.get(`${API_URL}/admin/i18n/content-full`, {
        params: { entity: 'country' },
        headers: { Authorization: `Bearer ${token}` },
      }),
    ).rejects.toMatchObject({ response: { status: 403 } });

    const h = await adminHeaders();
    for (const badEntity of ['ui', 'bogus']) {
      const res = await axios.get(`${API_URL}/admin/i18n/content-full`, {
        params: { entity: badEntity },
        headers: h.headers,
        validateStatus: () => true,
      });
      expect(res.status).toBe(400);
    }
  });
});
