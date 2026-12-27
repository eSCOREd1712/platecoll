import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 06 (витрина + курсы):
// - экземпляр for_sale создаётся через API (задача 05): POST /api/collections/instances
//   {plateTypeId, number, status:'for_sale', priceRub, photoFileIds[1..2]};
// - GET /api/rates/current (публично): {usd, eur, updatedAt, marginPercent};
// - admin GET/PUT /api/admin/settings/rates (DTO в camelCase: rateUsdManual/rateEurManual/rateMarginPercent);
// - эффективный курс = (ручной | ЦБ) × (1 + margin%/100), округление вверх до 2 знаков
//   (rates.service.ts roundUp2); ручный курс перекрывает ЦБ; margin применяется всегда.
// Конвертация цены на бэке НЕ публична (RatesService.convertRubTo — внутренний метод):
// формула PriceTag (фронт, задачи 11/12): price_usd = ceil2(priceRub / usd_эфф),
// price_eur = ceil2(priceRub / eur_эфф). Здесь проверяем курсы/приоритет/округление.
// Фото: file-записи напрямую в dev SQLite (как в collections.spec.ts).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `e2e-sale${Date.now()}`;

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

/** Создать обычного пользователя (role='user') и вернуть {token, id}. */
async function createUser(suffix: string): Promise<{ token: string; id: number }> {
  const login = `e2e-sale-${suffix}-${uniq}`;
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  await axios.post(`${API_URL}/users`, { login, email: `${login}@test.local`, password: 'test1234', role: 'user' }, h);
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  // Email обязателен в CreateUserDto; без активации login отдаёт 403
  // (паттерн collections.spec.ts).
  await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [userId]);
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  return { token: loginRes.data.access_token, id: userId };
}

// File-записи, вставленные напрямую в БД: чистим по ключам в afterAll.
const insertedFileKeys: string[] = [];
let fileCounter = 0;

/** Вставить n записей file (inStorage=true, image/png) напрямую в dev-БД; вернуть file.id. */
async function insertPhotoFileIds(n: number, tag: string): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const key = `uploads/e2e-sale-${tag}-${uniq}-${fileCounter++}.png`;
    await dbRun(
      `INSERT INTO "file" ("fileKey", "contentType", "inStorage") VALUES (?, 'image/png', 1)`,
      [key],
    );
    insertedFileKeys.push(key);
    const rows = await dbAll<{ id: number }>('SELECT id FROM "file" WHERE "fileKey" = ?', [key]);
    ids.push(rows[0].id);
  }
  return ids;
}

interface ChainIds {
  categoryId?: number;
  countryId?: number;
  periodId?: number;
  typeId?: number;
}

/** Минимальная связка категория+страна+период+тип (как в catalog.spec.ts). */
async function createCatalogChain(tag: string): Promise<ChainIds> {
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  const cat = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}`, slug: `e2e-sale-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-sale-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
    h,
  );
  const period = await axios.post(
    `${API_URL}/catalog/periods`,
    { countryId: country.data.id, fromYear: 1900, toYear: 2050, titleRu: `Период ${tag}` },
    h,
  );
  const type = await axios.post(
    `${API_URL}/catalog/types`,
    {
      periodId: period.data.id,
      typeCategoryId: cat.data.id,
      form: 'rect',
      region: `Region-${tag}`,
      slug: `e2e-sale-type-${tag}-${uniq}`,
    },
    h,
  );
  return { categoryId: cat.data.id, countryId: country.data.id, periodId: period.data.id, typeId: type.data.id };
}

async function cleanupCatalog(ids?: ChainIds) {
  if (!ids) return;
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  if (ids.typeId) await axios.delete(`${API_URL}/catalog/types/${ids.typeId}`, h).catch(() => {});
  if (ids.periodId) await axios.delete(`${API_URL}/catalog/periods/${ids.periodId}`, h).catch(() => {});
  if (ids.countryId) await axios.delete(`${API_URL}/catalog/countries/${ids.countryId}`, h).catch(() => {});
  if (ids.categoryId) await axios.delete(`${API_URL}/catalog/categories/${ids.categoryId}`, h).catch(() => {});
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('sale price conversion: курсы и конвертация (задача 06, AC-07)', () => {
  let chain: ChainIds | undefined;
  let typeSlug: string | undefined;
  let seller: { token: string; id: number };
  let instanceId: number;
  const PRICE_RUB = 100_000;

  test.beforeAll(async () => {
    chain = await createCatalogChain('rates');
    typeSlug = `e2e-sale-type-rates-${uniq}`;
    seller = await createUser('seller');

    // Экземпляр for_sale через API (задача 05): фото — file-записи в dev-БД.
    const photoFileIds = await insertPhotoFileIds(1, 'sale');
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      {
        plateTypeId: chain.typeId,
        number: `S-${uniq}`,
        status: 'for_sale',
        priceRub: PRICE_RUB,
        photoFileIds,
      },
      { headers: { Authorization: `Bearer ${seller.token}` } },
    );
    expect(res.status).toBe(201);
    instanceId = res.data.id;
  });

  test.afterAll(async () => {
    // Настройки курсов — к дефолту (manual null, margin 10).
    await axios
      .put(
        `${API_URL}/admin/settings/rates`,
        { rateUsdManual: null, rateEurManual: null, rateMarginPercent: 10 },
        { headers: { Authorization: `Bearer ${await adminToken()}` } },
      )
      .catch(() => {});
    // Экземпляр удаляем через API (сервис чистит instance_photo), затем file-записи.
    if (instanceId) {
      await axios
        .delete(`${API_URL}/collections/instances/${instanceId}`, {
          headers: { Authorization: `Bearer ${seller.token}` },
        })
        .catch(() => {});
    }
    for (const key of insertedFileKeys) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    await cleanupCatalog(chain);
  });

  test('for_sale экземпляр с priceRub=100000 виден в витрине: sale[0].priceRub', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${typeSlug}`);
    expect(res.status).toBe(200);
    expect(res.data.showcase.sale).toHaveLength(1);
    expect(Number(res.data.showcase.sale[0].priceRub)).toBe(PRICE_RUB);
    expect(res.data.showcase.sale[0].instanceId).toBe(instanceId);
  });

  test('GET /rates/current (публично): usd/eur — числа, marginPercent по умолчанию 10', async () => {
    const res = await axios.get(`${API_URL}/rates/current`);
    expect(res.status).toBe(200);
    expect(typeof res.data.usd).toBe('number');
    expect(res.data.usd).toBeGreaterThan(0);
    expect(typeof res.data.eur).toBe('number');
    expect(res.data.eur).toBeGreaterThan(0);
    expect(res.data.marginPercent).toBe(10);
    // updatedAt — дата кэша ЦБ или null (кэша нет); поле обязательно присутствует.
    expect('updatedAt' in res.data).toBe(true);
  });

  test('admin PUT rateUsdManual=100 + margin=10 → эффективный usd = 110; ручной курс игнорирует ЦБ', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    // До PUT: usd считается от кэша ЦБ (≠ 110 при ручном override).
    const before = await axios.get(`${API_URL}/rates/current`);
    expect(before.data.usd).not.toBe(110);

    const put = await axios.put(
      `${API_URL}/admin/settings/rates`,
      { rateUsdManual: 100, rateMarginPercent: 10 },
      h,
    );
    expect(put.status).toBe(200);
    expect(put.data.rateUsdManual).toBe(100);
    expect(put.data.rateMarginPercent).toBe(10);

    // usd = (100 manual) × 1.1 = 110 — ручной курс перекрыл ЦБ (ЦБ-значение ≠ 100).
    const after = await axios.get(`${API_URL}/rates/current`);
    expect(after.data.usd).toBe(110);
    expect(after.data.marginPercent).toBe(10);
    // EUR не тронут: manual для EUR не задан → автокурс ЦБ (кэш стабилен в рамках прогона).
    expect(after.data.eur).toBe(before.data.eur);
  });

  test('изменение margin → пересчёт сразу (PUT → GET, без перезапуска)', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    await axios.put(`${API_URL}/admin/settings/rates`, { rateMarginPercent: 20 }, h);
    const at20 = await axios.get(`${API_URL}/rates/current`);
    expect(at20.data.marginPercent).toBe(20);
    expect(at20.data.usd).toBe(120); // 100 × 1.2

    await axios.put(`${API_URL}/admin/settings/rates`, { rateMarginPercent: 0 }, h);
    const at0 = await axios.get(`${API_URL}/rates/current`);
    expect(at0.data.usd).toBe(100); // margin=0 → курс без надбавки
  });

  test('округление вверх до 2 знаков: 33.33 × 1.1 = 36.663 → 36.67', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    await axios.put(`${API_URL}/admin/settings/rates`, { rateUsdManual: 33.33, rateMarginPercent: 10 }, h);
    const res = await axios.get(`${API_URL}/rates/current`);
    // Наивный ceil(36.663*100)/100 без float-защиты дал бы 36.67, но 90×1.1-подобные
    // значения (99.00000000000001) — 99.01; roundUp2 в сервисе округляет это в 99.00.
    expect(res.data.usd).toBe(36.67);
  });

  test('сброс override: PUT rateUsdManual=null → возвращаемся к автокурсу ЦБ', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    await axios.put(`${API_URL}/admin/settings/rates`, { rateUsdManual: null }, h);
    const settings = await axios.get(`${API_URL}/admin/settings/rates`, h);
    expect(settings.data.rateUsdManual).toBeNull();
    // effective.usd снова считается от ЦБ (не 33.33×1.1 и не 110).
    expect(settings.data.effective.usd).not.toBe(36.67);
  });

  test('PUT /admin/settings/rates: без токена → 401, обычный пользователь → 403; admin GET → 200', async () => {
    const noToken = await statusOf(
      axios.put(`${API_URL}/admin/settings/rates`, { rateMarginPercent: 5 }, { validateStatus: () => true }),
    );
    expect(noToken).toBe(401);

    const forbidden = await statusOf(
      axios.put(
        `${API_URL}/admin/settings/rates`,
        { rateMarginPercent: 5 },
        { headers: { Authorization: `Bearer ${seller.token}` }, validateStatus: () => true },
      ),
    );
    expect(forbidden).toBe(403);

    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const get = await axios.get(`${API_URL}/admin/settings/rates`, h);
    expect(get.status).toBe(200);
    expect(get.data).toHaveProperty('rateUsdManual');
    expect(get.data).toHaveProperty('rateMarginPercent');
    expect(get.data.effective).toBeDefined();
    expect(typeof get.data.effective.usd).toBe('number');
  });
});
