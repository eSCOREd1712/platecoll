import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 05 (модуль collections): CRUD экземпляров личных коллекций
// (POST /api/collections/instances, PATCH/DELETE /api/collections/instances/:id),
// фото 1–2, уникальность «(type, number) среди in_collection» → 409, правила цены,
// права владельца (чужое → 403, без токена → 401). Backend: :3001.
//
// Фото: сервис требует file.id со существующей записью file (inStorage=true,
// image-MIME). Реальная multipart-загрузка зависит от доступности S3 в dev-среде,
// поэтому file-записи создаются НАПРЯМУЮ в dev-БД (тот же приём, что в
// catalog.spec.ts для collection_instance). FK instance_photo.fileId при этом
// удовлетворён._cleanup_ удаляет их по fileKey.
// dev-БД — SQLite (apps/backend/data/database.sqlite), как в catalog.spec.ts.
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `e2e-coll${Date.now()}`;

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
  const login = `e2e-coll-${suffix}-${uniq}`;
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  // email обязателен в DTO (фикс task07). С задачи 12 admin-create шлёт
  // activation-письмо (outbox), но emailVerified=false до клика по ссылке →
  // активируем напрямую в dev-БД (детерминизм; полный цикл из письма — в me-admin.spec.ts).
  await axios.post(`${API_URL}/users`, { login, email: `${login}@test.local`, password: 'test1234', role: 'user' }, h);
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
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
    const key = `uploads/e2e-coll-${tag}-${uniq}-${fileCounter++}.png`;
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
    { nameRu: `Категория ${tag}`, slug: `e2e-coll-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-coll-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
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
      slug: `e2e-coll-type-${tag}-${uniq}`,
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

test.describe('collections: экземпляры (задача 05)', () => {
  let typeId: number;
  let owner: { token: string; id: number };
  let other: { token: string; id: number };
  let chain: ChainIds | undefined;

  test.beforeAll(async () => {
    chain = await createCatalogChain('main');
    typeId = chain.typeId!;
    owner = await createUser('owner');
    other = await createUser('other');
  });

  test.afterAll(async () => {
    // Прямые file-записи этого прогона (экземпляры удалены тестами в finally;
    // порядок FK: сначала instance_photo+cascade по instance нет — но remove()
    // сервиса чистит instance_photo сам, поэтому к этому моменту ссылок нет).
    for (const key of insertedFileKeys) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    await cleanupCatalog(chain);
  });

  /** Создать экземпляр владельца; вернуть фактический статус и тело (без ассерта —
   *  проверку статуса делает вызывающий, иначе statusOf() поймает AssertionError → -1). */
  async function createInstance(
    body: Record<string, unknown>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      { plateTypeId: typeId, ...body },
      { headers: { Authorization: `Bearer ${owner.token}` }, validateStatus: () => true },
    );
    return { status: res.status, data: res.data as Record<string, unknown> };
  }

  test('AC1 happy path: создание с 2 фото → 201 + JSON; видно в GET ?userId=', async () => {
    const photoFileIds = await insertPhotoFileIds(2, 'happy');
    const number = `A${Date.now().toString(36).toUpperCase()}`;
    let instanceId: number | undefined;
    try {
      const { status, data } = await createInstance({ number, photoFileIds, comment: 'e2e happy' });
      expect(status).toBe(201);
      instanceId = data.id as number;
      expect(instanceId).toBeGreaterThan(0);
      expect(data.number).toBe(number);
      expect(data.status).toBe('in_collection'); // дефолтный статус
      expect(data.photoFileIds).toEqual(photoFileIds);
      expect(data.priceRub ?? null).toBeNull();

      // Публичное чтение коллекции (без токена).
      const col = await axios.get(`${API_URL}/collections`, { params: { userId: owner.id } });
      expect(col.status).toBe(200);
      expect(col.data.userId).toBe(owner.id);
      const item = col.data.items.find((i: { id: number }) => i.id === instanceId);
      expect(item).toBeDefined();
      expect(item.number).toBe(number);
      expect(col.data.counts.in_collection).toBeGreaterThanOrEqual(1);
      expect(col.data.total).toBeGreaterThanOrEqual(1);
    } finally {
      if (instanceId) {
        await axios
          .delete(`${API_URL}/collections/instances/${instanceId}`, {
            headers: { Authorization: `Bearer ${owner.token}` },
          })
          .catch(() => {});
      }
    }
  });

  test('AC2 валидации: 0/3 фото, плохой статус, цена вне for_sale, цена <= 0 → 400', async () => {
    const two = await insertPhotoFileIds(2, 'valid');
    const three = await insertPhotoFileIds(3, 'valid3');
    const num = () => `V${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1000)}`;

    // 0 фото → 400 (ArrayMinSize).
    expect(await statusOf(createInstance({ number: num(), photoFileIds: [] }))).toBe(400);
    // 3 фото → 400 (ArrayMaxSize).
    expect(await statusOf(createInstance({ number: num(), photoFileIds: three }))).toBe(400);
    // Статус вне набора → 400 (IsIn).
    expect(await statusOf(createInstance({ number: num(), photoFileIds: two, status: 'draft' }))).toBe(400);
    // price_rub при статусе != for_sale → 400.
    expect(
      await statusOf(createInstance({ number: num(), photoFileIds: two, priceRub: 100 })),
    ).toBe(400);
    // for_sale без цены → 400.
    expect(
      await statusOf(createInstance({ number: num(), photoFileIds: two, status: 'for_sale' })),
    ).toBe(400);
    // for_sale с ценой 0 → 400 (сервис требует > 0).
    expect(
      await statusOf(
        createInstance({ number: num(), photoFileIds: two, status: 'for_sale', priceRub: 0 }),
      ),
    ).toBe(400);
    // Отрицательная цена → 400 (DTO @Min(0)).
    expect(
      await statusOf(
        createInstance({ number: num(), photoFileIds: two, status: 'for_sale', priceRub: -5 }),
      ),
    ).toBe(400);
    // Все запросы отклонены до записи —_instances_ не осталось; на всякий случай
    // проверяем, что публичная коллекция не содержит наших временных номеров.
    const col = await axios.get(`${API_URL}/collections`, { params: { userId: owner.id } });
    for (const item of col.data.items as Array<{ number: string }>) {
      expect(item.number.startsWith('V')).toBe(false);
    }
  });

  test('AC3/AC5 дубликаты: тот же (type, number) в in_collection → 409; в want — ок; переход want→in_collection при дубле → 409', async () => {
    const photo = await insertPhotoFileIds(1, 'dup');
    const number = `D${Date.now().toString(36).toUpperCase()}`;
    const ids: number[] = [];
    try {
      // A: in_collection.
      const a = await createInstance({ number, photoFileIds: photo });
      ids.push(a.data.id as number);
      // B: тот же (type, number)но в статусе in_collection → 409 (дубликат).
      expect(await statusOf(createInstance({ number, photoFileIds: photo }))).toBe(409);
      // C: тот же (type, number)но в статусе want → 201 (не дубликат).
      const c = await createInstance({ number, photoFileIds: photo, status: 'want' });
      ids.push(c.data.id as number);
      // Перевод C в in_collection при живом A → 409 (уникальность при апдейте).
      expect(
        await statusOf(
          axios.patch(
            `${API_URL}/collections/instances/${c.data.id}`,
            { status: 'in_collection' },
            { headers: { Authorization: `Bearer ${owner.token}` }, validateStatus: () => true },
          ),
        ),
      ).toBe(409);
      // A уходит из in_collection (want) → тогда C уже может занять место: 200.
      expect(
        await statusOf(
          axios.patch(
            `${API_URL}/collections/instances/${a.data.id}`,
            { status: 'want' },
            { headers: { Authorization: `Bearer ${owner.token}` }, validateStatus: () => true },
          ),
        ),
      ).toBe(200);
      expect(
        await statusOf(
          axios.patch(
            `${API_URL}/collections/instances/${c.data.id}`,
            { status: 'in_collection' },
            { headers: { Authorization: `Bearer ${owner.token}` }, validateStatus: () => true },
          ),
        ),
      ).toBe(200);
    } finally {
      for (const id of ids) {
        await axios
          .delete(`${API_URL}/collections/instances/${id}`, { headers: { Authorization: `Bearer ${owner.token}` } })
          .catch(() => {});
      }
    }
  });

  test('AC5 for_sale требует цену > 0: PATCH без цены → 400; с ценой → 200', async () => {
    const photo = await insertPhotoFileIds(1, 'sale');
    let instanceId: number | undefined;
    try {
      const { data } = await createInstance({
        number: `S${Date.now().toString(36).toUpperCase()}`,
        photoFileIds: photo,
      });
      instanceId = data.id as number;
      const patch = async (body: Record<string, unknown>, expectStatus: number) => {
        const r = await axios.patch(`${API_URL}/collections/instances/${instanceId}`, body, {
          headers: { Authorization: `Bearer ${owner.token}` },
          validateStatus: () => true,
        });
        expect(r.status).toBe(expectStatus);
        return r.data as Record<string, unknown>;
      };

      // Переход в for_sale без цены → 400.
      await patch({ status: 'for_sale' }, 400);
      // С ценой → 200, цена сохранена.
      const updated = await patch({ status: 'for_sale', priceRub: 500 }, 200);
      expect(updated.status).toBe('for_sale');
      expect(Number(updated.priceRub)).toBe(500);
    } finally {
      if (instanceId) {
        await axios
          .delete(`${API_URL}/collections/instances/${instanceId}`, {
            headers: { Authorization: `Bearer ${owner.token}` },
          })
          .catch(() => {});
      }
    }
  });

  test('AC4 права: владелец редактирует/удаляет → 200; чужой → 403; без токена → 401', async () => {
    const photo = await insertPhotoFileIds(1, 'rights');
    let instanceId: number | undefined;
    try {
      const { data } = await createInstance({
        number: `R${Date.now().toString(36).toUpperCase()}`,
        photoFileIds: photo,
        comment: 'до',
      });
      instanceId = data.id as number;

      // Чужой пользователь: PATCH и DELETE → 403 (не 404).
      expect(
        await statusOf(
          axios.patch(
            `${API_URL}/collections/instances/${instanceId}`,
            { comment: 'взлом' },
            { headers: { Authorization: `Bearer ${other.token}` }, validateStatus: () => true },
          ),
        ),
      ).toBe(403);
      expect(
        await statusOf(
          axios.delete(`${API_URL}/collections/instances/${instanceId}`, {
            headers: { Authorization: `Bearer ${other.token}` },
            validateStatus: () => true,
          }),
        ),
      ).toBe(403);

      // Без токена: PATCH/DELETE/POST → 401.
      expect(
        await statusOf(
          axios.patch(
            `${API_URL}/collections/instances/${instanceId}`,
            { comment: 'анон' },
            { validateStatus: () => true },
          ),
        ),
      ).toBe(401);
      expect(
        await statusOf(
          axios.delete(`${API_URL}/collections/instances/${instanceId}`, { validateStatus: () => true }),
        ),
      ).toBe(401);
      expect(
        await statusOf(
          axios.post(
            `${API_URL}/collections/instances`,
            { plateTypeId: typeId, number: `X${uniq}`, photoFileIds: photo },
            { validateStatus: () => true },
          ),
        ),
      ).toBe(401);

      // Владелец редактирует → 200, изменение apply-нулось.
      const patched = await axios.patch(
        `${API_URL}/collections/instances/${instanceId}`,
        { comment: 'после' },
        { headers: { Authorization: `Bearer ${owner.token}` } },
      );
      expect(patched.status).toBe(200);
      expect(patched.data.comment).toBe('после');

      // Владелец удаляет → 200; экземпляр исчезает из публичного чтения.
      const removed = await axios.delete(`${API_URL}/collections/instances/${instanceId}`, {
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      expect(removed.status).toBe(200);
      expect(removed.data).toEqual({ deleted: true });
      instanceId = undefined; // удалён — finally не трогает

      const col = await axios.get(`${API_URL}/collections`, { params: { userId: owner.id } });
      expect((col.data.items as Array<{ id: number }>).some((i) => i.id === data.id)).toBe(false);
    } finally {
      if (instanceId) {
        await axios
          .delete(`${API_URL}/collections/instances/${instanceId}`, {
            headers: { Authorization: `Bearer ${owner.token}` },
          })
          .catch(() => {});
      }
    }
  });
});
