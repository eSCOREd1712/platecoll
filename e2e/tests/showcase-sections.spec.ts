import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 06 (AC-06): витрина GET /catalog/types/:slug отдаёт разделы
// owners / want / sale — фокус здесь на уникальности владельцев и цене в sale[].
// (Базовый витрина-агрегат уже покрыт в catalog.spec.ts — здесь не дублируем,
// а проверяем 2 уникальных владельца + for_sale с ценой через API задачи 05.)
// Экземпляры in_collection/want создаём напрямую в dev SQLite (частичный unique
// (plateTypeId, number) WHERE in_collection), for_sale — через API с фото.
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `e2e-show${Date.now()}`;

// ──Helpers ─────────────────────────────────────────────────────────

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
  const login = `e2e-show-${suffix}-${uniq}`;
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  await axios.post(`${API_URL}/users`, { login, email: `${login}@test.local`, password: 'test1234', role: 'user' }, h);
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  // Админ-созданный юзер с email не активирован → login отдаёт 403;
  // активируем прямо в dev SQLite (паттерн collections.spec.ts).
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
    const key = `uploads/e2e-show-${tag}-${uniq}-${fileCounter++}.png`;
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
    { nameRu: `Категория ${tag}`, slug: `e2e-show-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-show-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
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
      slug: `e2e-show-type-${tag}-${uniq}`,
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

test.describe('showcase sections: owners/want/sale с ценой (задача 06, AC-06)', () => {
  const SALE_PRICE_RUB = 75_000;
  let chain: ChainIds | undefined;
  let typeSlug: string | undefined;
  let ownerA: { token: string; id: number };
  let ownerB: { token: string; id: number };
  let wantUser: { token: string; id: number };
  let saleUser: { token: string; id: number };
  let saleInstanceId: number | undefined;

  test.beforeAll(async () => {
    chain = await createCatalogChain('sections');
    typeSlug = `e2e-show-type-sections-${uniq}`;
    const typeId = chain.typeId!;

    ownerA = await createUser('ownerA');
    ownerB = await createUser('ownerB');
    wantUser = await createUser('want');
    saleUser = await createUser('sale');

    // in_collection напрямую в БД: владелец A — два экземпляра, B — один.
    const insert = (userId: number, number: string, status: string) =>
      dbRun(
        'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, NULL)',
        [userId, typeId, number, status],
      );
    await insert(ownerA.id, `A1-${uniq}`, 'in_collection');
    await insert(ownerA.id, `A2-${uniq}`, 'in_collection');
    await insert(ownerB.id, `B1-${uniq}`, 'in_collection');
    await insert(wantUser.id, `W1-${uniq}`, 'want');

    // for_sale через API (задача 05): цена обязательна, фото 1–2 (file-записи в БД).
    const photoFileIds = await insertPhotoFileIds(1, 'sale');
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      {
        plateTypeId: typeId,
        number: `S-${uniq}`,
        status: 'for_sale',
        priceRub: SALE_PRICE_RUB,
        photoFileIds,
      },
      { headers: { Authorization: `Bearer ${saleUser.token}` } },
    );
    expect(res.status).toBe(201);
    saleInstanceId = res.data.id;
  });

  test.afterAll(async () => {
    if (saleInstanceId) {
      await axios
        .delete(`${API_URL}/collections/instances/${saleInstanceId}`, {
          headers: { Authorization: `Bearer ${saleUser?.token}` },
        })
        .catch(() => {});
    }
    for (const key of insertedFileKeys) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    // in_collection/want-экземпляры (без FK на file) — прямым DELETE по типу.
    if (chain?.typeId) {
      await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [chain.typeId]).catch(() => {});
    }
    await cleanupCatalog(chain);
  });

  test('GET /catalog/types/:slug — owners: 2 уникальных владельца (3 in_collection)', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${typeSlug}`);
    expect(res.status).toBe(200);
    const { showcase } = res.data;

    expect(showcase.ownersCount).toBe(2);
    expect(showcase.owners).toHaveLength(2);
    const ownerIds = showcase.owners.map((o: { userId: number }) => o.userId).sort();
    expect(ownerIds).toEqual([ownerA.id, ownerB.id].sort());
    // Владелец A с двумя экземплярами учтён один раз (уникальность по userId).
    expect(new Set(ownerIds).size).toBe(2);
  });

  test('GET /catalog/types/:slug — want: пользователь want', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${typeSlug}`);
    expect(res.data.showcase.want).toHaveLength(1);
    expect(res.data.showcase.want[0].userId).toBe(wantUser.id);
  });

  test('GET /catalog/types/:slug — sale: экземпляр for_sale с ценой priceRub', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${typeSlug}`);
    expect(res.data.showcase.sale).toHaveLength(1);
    const sale = res.data.showcase.sale[0];
    expect(sale.instanceId).toBe(saleInstanceId);
    expect(sale.userId).toBe(saleUser.id);
    expect(Number(sale.priceRub)).toBe(SALE_PRICE_RUB);
    // Курс для конвертации PriceTag берётся из публичного /rates/current (см.
    // sale-price-conversion.spec.ts): price_usd = ceil2(priceRub / rates.usd).
  });
});
