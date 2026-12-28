import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API-стиль: чистый бизнес-каталог, браузер не нужен (работает и при E2E_USE_BROWSER=false).
// Backend API (см. basic.spec.ts): E2E_API_URL || http://localhost:3001/api.
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';

// Dev-БД (SQLite) — нужна только для витрина-агрегата: API создания экземпляров
// (collections) ещё нет (задача 06), а витрина считается по collection_instance.
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `e2e${Date.now()}`;

// ──Helpers ─────────────────────────────────────────────────────────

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

/** Создать обычного пользователя (role='user') и вернуть {token, id}. */
async function createUser(suffix: string): Promise<{ token: string; id: number }> {
  const login = `e2e-cat-user-${suffix}-${uniq}`;
  const token = await adminToken();
  await axios.post(
    `${API_URL}/users`,
    { login, email: `${login}@test.local`, password: 'test1234', role: 'user' },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  // С задачи 12 админский POST /users шлёт activation-письмо (outbox), но логин
  // без подтверждения → 403 до клика по ссылке — активируем напрямую в dev-БД
  // (детерминизм; цикл активации из письма покрывает me-admin.spec.ts).
  await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [userId]);
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  return { token: loginRes.data.access_token, id: userId };
}

interface CatalogIds {
  categoryId?: number;
  countryId?: number;
  periodId?: number;
  typeId?: number;
}

/** Удалить созданные сущности (в обратном порядке FK), игнорируя ошибки. */
async function cleanupCatalog(ids?: CatalogIds) {
  if (!ids) return; // beforeAll упал —.chain не создан, чистить нечего.
  const token = await adminToken();
  const h = { headers: { Authorization: `Bearer ${token}` } };
  if (ids.typeId) await axios.delete(`${API_URL}/catalog/types/${ids.typeId}`, h).catch(() => {});
  if (ids.periodId) await axios.delete(`${API_URL}/catalog/periods/${ids.periodId}`, h).catch(() => {});
  if (ids.countryId) await axios.delete(`${API_URL}/catalog/countries/${ids.countryId}`, h).catch(() => {});
  if (ids.categoryId) await axios.delete(`${API_URL}/catalog/categories/${ids.categoryId}`, h).catch(() => {});
}

/** Создать связку категория+страна+период+тип с уникальными slug; вернуть id и slug. */
async function createCatalogChain(tag: string) {
  const token = await adminToken();
  const h = { headers: { Authorization: `Bearer ${token}` } };

  const catRes = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}`, slug: `e2e-cat-${tag}-${uniq}` },
    h,
  );
  const countryRes = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
    h,
  );
  const periodRes = await axios.post(
    `${API_URL}/catalog/periods`,
    { countryId: countryRes.data.id, fromYear: 1900, toYear: 1950, titleRu: `Период ${tag}` },
    h,
  );
  const typeRes = await axios.post(
    `${API_URL}/catalog/types`,
    {
      periodId: periodRes.data.id,
      typeCategoryId: catRes.data.id,
      form: 'rect',
      region: `Region-${tag}`,
      slug: `e2e-type-${tag}-${uniq}`,
    },
    h,
  );

  return {
    ids: {
      categoryId: catRes.data.id,
      countryId: countryRes.data.id,
      periodId: periodRes.data.id,
      typeId: typeRes.data.id,
    } as CatalogIds,
    categorySlug: catRes.data.slug,
    countrySlug: countryRes.data.slug,
    typeSlug: typeRes.data.slug,
  };
}

// ──1. Публичное чтение (без авторизации) ───────────────────────────

test.describe('catalog: публичное чтение', () => {
  let chain: Awaited<ReturnType<typeof createCatalogChain>>;

  test.beforeAll(async () => {
    chain = await createCatalogChain('read');
  });

  test.afterAll(async () => {
    await cleanupCatalog(chain?.ids);
  });

  test('GET /countries — список стран (aggregate, счётчик типов)', async () => {
    const res = await axios.get(`${API_URL}/catalog/countries`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data)).toBe(true);
    const country = res.data.find((c: { slug: string }) => c.slug === chain.countrySlug);
    expect(country).toBeDefined();
    expect(country.typesCount).toBe(1);
  });

  test('GET /countries/:slug — страна + её периоды + grouped «города/регионы»', async () => {
    const res = await axios.get(`${API_URL}/catalog/countries/${chain.countrySlug}`);
    expect(res.status).toBe(200);
    expect(res.data.country.slug).toBe(chain.countrySlug);
    expect(res.data.periods.some((p: { id: number }) => p.id === chain.ids.periodId)).toBe(true);
    // Тип цепочки с region='Region-read' → группа регионов со счётчиком
    // (перестройка каталога, 2026-12-27).
    expect(
      res.data.regions.some(
        (r: { region: string; typesCount: number }) => r.region === 'Region-read' && r.typesCount >= 1,
      ),
    ).toBe(true);
  });

  test('GET /continents — 6 записей (5 континентов + other) со счётчиками стран/типов', async () => {
    const res = await axios.get(`${API_URL}/catalog/continents`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data)).toBe(true);
    expect(res.data).toHaveLength(6);
    expect(res.data.map((c: { code: string }) => c.code)).toEqual(['af', 'am', 'as', 'eu', 'oc', 'other']);
    for (const c of res.data as Array<Record<string, unknown>>) {
      expect(typeof c.nameRu).toBe('string');
      expect(typeof c.nameEn).toBe('string');
      expect(Number.isInteger(c.countriesCount)).toBe(true);
      expect(Number.isInteger(c.typesCount)).toBe(true);
    }
    // Инвариант: каждая страна ровно в одной группе → сумма стран по континентам = все страны.
    const allCountries = await axios.get(`${API_URL}/catalog/countries`);
    const sum = (res.data as Array<{ countriesCount: number }>).reduce((acc, c) => acc + c.countriesCount, 0);
    expect(sum).toBe(allCountries.data.length);
  });

  test('GET /countries?continent= — фильтр по континенту; неизвестный код → 400', async () => {
    const eu = await axios.get(`${API_URL}/catalog/countries`, { params: { continent: 'eu' } });
    expect(eu.status).toBe(200);
    expect(eu.data.some((c: { slug: string }) => c.slug === chain.countrySlug)).toBe(true);
    expect(eu.data.every((c: { continent: string }) => c.continent === 'eu')).toBe(true);

    // 'other' = general/NULL/'' (витринная группировка «Прочее»).
    const other = await axios.get(`${API_URL}/catalog/countries`, { params: { continent: 'other' } });
    expect(other.status).toBe(200);
    expect(
      other.data.every((c: { continent: string | null }) => !c.continent || c.continent === 'general' || c.continent === ''),
    ).toBe(true);

    const bad = await statusOf(
      axios.get(`${API_URL}/catalog/countries`, { params: { continent: 'zz' } }),
    );
    expect(bad).toBe(400);
  });

  test('GET /periods/:id — период + его типы', async () => {
    const res = await axios.get(`${API_URL}/catalog/periods/${chain.ids.periodId}`);
    expect(res.status).toBe(200);
    expect(res.data.period.id).toBe(chain.ids.periodId);
    expect(res.data.types.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);
  });

  test('GET /types — фильтры country/category/q', async () => {
    const byCountry = await axios.get(`${API_URL}/catalog/types`, { params: { country: chain.countrySlug } });
    expect(byCountry.status).toBe(200);
    expect(byCountry.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    const byCategory = await axios.get(`${API_URL}/catalog/types`, { params: { category: chain.categorySlug } });
    expect(byCategory.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    const byQ = await axios.get(`${API_URL}/catalog/types`, { params: { q: uniq } });
    expect(byQ.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    // Фильтр «чужая» страна → пусто (наш тип не попал).
    const other = await axios.get(`${API_URL}/catalog/types`, { params: { country: `no-such-country-${uniq}` } });
    expect(other.data.items).toHaveLength(0);
  });

  test('GET /types — фильтр period (по числовому id; slug фильтрами не поддерживается)', async () => {
    const byPeriod = await axios.get(`${API_URL}/catalog/types`, { params: { period: chain.ids.periodId } });
    expect(byPeriod.status).toBe(200);
    expect(byPeriod.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    // Другой период той же страны → наш тип не попадает.
    const h = await adminHeaders();
    const periodRes = await axios.post(
      `${API_URL}/catalog/periods`,
      { countryId: chain.ids.countryId, fromYear: 1951, toYear: 2000, titleRu: `Период-другой ${uniq}` },
      h,
    );
    try {
      const byOther = await axios.get(`${API_URL}/catalog/types`, { params: { period: periodRes.data.id } });
      expect(byOther.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(false);
    } finally {
      await axios.delete(`${API_URL}/catalog/periods/${periodRes.data.id}`, h).catch(() => {});
    }
  });

  test('GET /types — rarityMin/rarityMax: границы включительно, тип с rarity вне диапазона не попадает', async () => {
    const h = await adminHeaders();
    const created = await axios.post(
      `${API_URL}/catalog/types`,
      {
        periodId: chain.ids.periodId,
        typeCategoryId: chain.ids.categoryId,
        region: `Rarity-${uniq}`,
        rarity: 5,
        slug: `e2e-rarity-${uniq}`,
      },
      h,
    );
    expect(created.status).toBe(201);
    const scope = { country: chain.countrySlug };
    try {
      const withMin = await axios.get(`${API_URL}/catalog/types`, { params: { ...scope, rarityMin: 5 } });
      expect(withMin.data.items.some((t: { slug: string }) => t.slug === `e2e-rarity-${uniq}`)).toBe(true);

      const minAbove = await axios.get(`${API_URL}/catalog/types`, { params: { ...scope, rarityMin: 6 } });
      expect(minAbove.data.items.some((t: { slug: string }) => t.slug === `e2e-rarity-${uniq}`)).toBe(false);

      const withMax = await axios.get(`${API_URL}/catalog/types`, { params: { ...scope, rarityMax: 5 } });
      expect(withMax.data.items.some((t: { slug: string }) => t.slug === `e2e-rarity-${uniq}`)).toBe(true);

      const maxBelow = await axios.get(`${API_URL}/catalog/types`, { params: { ...scope, rarityMax: 4 } });
      expect(maxBelow.data.items.some((t: { slug: string }) => t.slug === `e2e-rarity-${uniq}`)).toBe(false);
    } finally {
      await axios.delete(`${API_URL}/catalog/types/${created.data.id}`, h).catch(() => {});
    }
  });

  test('GET /types — фильтры region (точное совпадение) и form', async () => {
    const byRegion = await axios.get(
      `${API_URL}/catalog/types`,
      { params: { region: 'Region-read' } },
    );
    expect(byRegion.status).toBe(200);
    expect(byRegion.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    const noRegion = await axios.get(
      `${API_URL}/catalog/types`,
      { params: { region: `No-such-region-${uniq}` } },
    );
    expect(noRegion.data.items).toHaveLength(0);

    const byForm = await axios.get(`${API_URL}/catalog/types`, { params: { form: 'rect' } });
    expect(byForm.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(true);

    const wrongForm = await axios.get(`${API_URL}/catalog/types`, { params: { form: 'square' } });
    expect(wrongForm.data.items.some((t: { slug: string }) => t.slug === chain.typeSlug)).toBe(false);
  });

  test('GET /types/:slug — детальная страница типа (404 на несуществующий)', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}`);
    expect(res.status).toBe(200);
    expect(res.data.type.slug).toBe(chain.typeSlug);
    expect(res.data.country.slug).toBe(chain.countrySlug);
    expect(res.data.category.slug).toBe(chain.categorySlug);
    expect(res.data.showcase).toBeDefined();

    const notFound = await statusOf(axios.get(`${API_URL}/catalog/types/e2e-no-such-type-${uniq}`));
    expect(notFound).toBe(404);
    const countryNotFound = await statusOf(axios.get(`${API_URL}/catalog/countries/e2e-no-such-country-${uniq}`));
    expect(countryNotFound).toBe(404);
  });
});

// ──2. Права доступа (RolesGuard) ───────────────────────────────────

test.describe('catalog: права admin CRUD', () => {
  test('без токена → 401', async () => {
    const status = await statusOf(
      axios.post(`${API_URL}/catalog/countries`, { nameRu: 'Без токена', slug: `e2e-noauth-${uniq}` }),
    );
    expect(status).toBe(401);
  });

  test('обычный пользователь → 403', async () => {
    const user = await createUser('forbidden');
    const status = await statusOf(
      axios.post(
        `${API_URL}/catalog/countries`,
        { nameRu: 'Не админ', slug: `e2e-forbidden-${uniq}` },
        { headers: { Authorization: `Bearer ${user.token}` } },
      ),
    );
    expect(status).toBe(403);
  });

  test('админ → 201 (create) и cleanup', async () => {
    const h = await adminHeaders();
    const res = await axios.post(
      `${API_URL}/catalog/countries`,
      { nameRu: 'Админ страна', slug: `e2e-admin-ok-${uniq}`, continent: 'eu' },
      h,
    );
    expect(res.status).toBe(201);
    await axios.delete(`${API_URL}/catalog/countries/${res.data.id}`, h);
  });
});

// ──3. Витрина-агрегат (типы статусов in_collection|want|for_sale) ──

test.describe('catalog: витрина-агрегат', () => {
  let chain: Awaited<ReturnType<typeof createCatalogChain>>;
  let ownerUserId: number;
  let wantUserId: number;
  let saleUserId: number;
  let exchangeUserId: number;
  let forSaleInstanceId: number;

  test.beforeAll(async () => {
    chain = await createCatalogChain('showcase');
    const typeId = chain.ids.typeId!;

    const owner = await createUser('owner');
    const wantU = await createUser('want');
    const saleU = await createUser('sale');
    const exchangeU = await createUser('exchange');
    ownerUserId = owner.id;
    wantUserId = wantU.id;
    saleUserId = saleU.id;
    exchangeUserId = exchangeU.id;

    // Экземпляры создаём напрямую в dev-БД: collections API появится в задаче 06.
    // Частичный unique (plateTypeId, number) WHERE in_collection → разные номера.
    const insert = async (userId: number, number: string, status: string, priceRub: number | null) => {
      await dbRun(
        'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, ?)',
        [userId, typeId, number, status, priceRub],
      );
    };
    await insert(ownerUserId, `A-${uniq}`, 'in_collection', null);
    await insert(ownerUserId, `B-${uniq}`, 'in_collection', null); // второй экземпляр того же владельца
    await insert(wantUserId, `C-${uniq}`, 'want', null);
    await insert(exchangeUserId, `D-${uniq}`, 'for_exchange', null); // не должен попасть в разделы
    const saleRes = await dbAll<{ id: number }>(
      'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, ?) RETURNING id',
      [saleUserId, typeId, `E-${uniq}`, 'for_sale', 500],
    ).catch(async () => {
      // SQLite без RETURNING (старые версии) — вставим и найдём по номеру.
      await insert(saleUserId, `E-${uniq}`, 'for_sale', 500);
      return dbAll<{ id: number }>(
        'SELECT id FROM collection_instance WHERE plateTypeId = ? AND number = ?',
        [typeId, `E-${uniq}`],
      );
    });
    forSaleInstanceId = saleRes[0].id;
  });

  test.afterAll(async () => {
    await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [chain?.ids.typeId]).catch(() => {});
    await cleanupCatalog(chain?.ids);
  });

  test('тип с экземплярами отдаёт три раздела одним ответом; for_exchange не попадает', async () => {
    const res = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}`);
    expect(res.status).toBe(200);

    const { showcase } = res.data;
    expect(showcase).toBeDefined();

    // in_collection: два экземпляра одного владельца → ownersCount=1, owners=[owner].
    expect(showcase.ownersCount).toBe(1);
    expect(showcase.owners).toHaveLength(1);
    expect(showcase.owners[0].userId).toBe(ownerUserId);

    // want: ровно один, наш пользователь.
    expect(showcase.want).toHaveLength(1);
    expect(showcase.want[0].userId).toBe(wantUserId);

    // for_sale: ровно один, с ценой и instanceId.
    expect(showcase.sale).toHaveLength(1);
    expect(showcase.sale[0].instanceId).toBe(forSaleInstanceId);
    expect(showcase.sale[0].userId).toBe(saleUserId);
    expect(Number(showcase.sale[0].priceRub)).toBe(500);

    // for_exchange не попадает ни в один раздел.
    const allUserIds = [
      ...showcase.owners.map((o: { userId: number }) => o.userId),
      ...showcase.want.map((w: { userId: number }) => w.userId),
      ...showcase.sale.map((s: { userId: number }) => s.userId),
    ];
    expect(allUserIds).not.toContain(exchangeUserId);
  });
});

// ──4. Admin CRUD страны: создание → публичный список; slug-конфликт → 409 ──

test.describe('catalog: admin CRUD страны', () => {
  test('созданная страна появляется в публичном списке; дубль slug → 409; delete → исчезает', async () => {
    const h = await adminHeaders();
    const slug = `e2e-crud-${uniq}`;

    const created = await axios.post(
      `${API_URL}/catalog/countries`,
      { nameRu: 'CRUD страна', slug, continent: 'as', status: 'current' },
      h,
    );
    expect(created.status).toBe(201);

    // Публичный список (без токена) содержит новую страну.
    const list = await axios.get(`${API_URL}/catalog/countries`);
    expect(list.data.some((c: { slug: string }) => c.slug === slug)).toBe(true);
    const detail = await axios.get(`${API_URL}/catalog/countries/${slug}`);
    expect(detail.status).toBe(200);

    try {
      // Повторный create с тем же slug → 409.
      const conflict = await statusOf(
        axios.post(`${API_URL}/catalog/countries`, { nameRu: 'Дубль', slug }, h),
      );
      expect(conflict).toBe(409);
    } finally {
      await axios.delete(`${API_URL}/catalog/countries/${created.data.id}`, h);
    }

    // После удаления страны нет ни в списке, ни в detalе.
    const listAfter = await axios.get(`${API_URL}/catalog/countries`);
    expect(listAfter.data.some((c: { slug: string }) => c.slug === slug)).toBe(false);
    const gone = await statusOf(axios.get(`${API_URL}/catalog/countries/${slug}`));
    expect(gone).toBe(404);
  });
});

// ──3. Admin-поля «любое поле в любом окне»: период целиком, regionEn/категория/описания типа ──

test.describe('catalog: admin — поля периода/типа и переводы описания', () => {
  interface PeriodView {
    id: number;
    titleRu: string | null;
    titleEn: string | null;
    fromYear: number | null;
    toYear: number | null;
  }

  test('период: добавление к стране со всеми полями → правка всех полей → очистка годов null', async () => {
    const h = await adminHeaders();
    const chain = await createCatalogChain('per');
    let extraPeriodId: number | undefined;
    try {
      // 1) Добавление периода к стране: titleRu/titleEn/fromYear/toYear.
      const created = await axios.post(
        `${API_URL}/catalog/periods`,
        {
          countryId: chain.ids.countryId,
          titleRu: 'Период е2е RU',
          titleEn: 'E2E Period EN',
          fromYear: 1960,
          toYear: 1970,
        },
        h,
      );
      expect(created.status).toBe(201);
      const pid = created.data.id as number;
      extraPeriodId = pid;

      // Публичный список страны содержит период со всеми полями.
      const detail = await axios.get<{ periods: PeriodView[] }>(
        `${API_URL}/catalog/countries/${chain.countrySlug}`,
      );
      expect(detail.data.periods.find((p) => p.id === pid)).toMatchObject({
        titleRu: 'Период е2е RU',
        titleEn: 'E2E Period EN',
        fromYear: 1960,
        toYear: 1970,
      });

      // 2) Правка всех полей периода.
      const patched = await axios.patch(
        `${API_URL}/catalog/periods/${pid}`,
        { titleRu: 'Период е2е RU v2', titleEn: 'E2E Period EN v2', fromYear: 1961, toYear: 1971 },
        h,
      );
      expect(patched.status).toBe(200);
      expect(patched.data).toMatchObject({ titleRu: 'Период е2е RU v2', fromYear: 1961, toYear: 1971 });

      // 3) Очистка годов: явный null проходит валидацию (@IsOptional) и стирает колонки.
      const cleared = await axios.patch(`${API_URL}/catalog/periods/${pid}`, { fromYear: null, toYear: null }, h);
      expect(cleared.status).toBe(200);
      expect(cleared.data.fromYear).toBeNull();
      expect(cleared.data.toYear).toBeNull();
      // Названия не тронуты (partial PATCH).
      expect(cleared.data.titleRu).toBe('Период е2е RU v2');
    } finally {
      // Лишний период — до страны (FK); цепочку чистит хелпер (тип→период→страна→категория).
      if (extraPeriodId) await axios.delete(`${API_URL}/catalog/periods/${extraPeriodId}`, h).catch(() => {});
      await cleanupCatalog(chain.ids);
    }
  });

  test('тип: regionEn + смена категории при правке; описание EN через attrsJsonb; RU — PUT /i18n/content lang=ru', async () => {
    const h = await adminHeaders();
    const chain = await createCatalogChain('typ');
    const tid = chain.ids.typeId!;
    let secondCategoryId: number | undefined;
    try {
      // Вторая категория — чтобы доказать смену категории ПРИ ПРАВКЕ (раньше только при создании).
      const cat2 = await axios.post(
        `${API_URL}/catalog/categories`,
        { nameRu: 'Категория е2е вторая', slug: `e2e-cat2-${uniq}-typ` },
        h,
      );
      secondCategoryId = cat2.data.id;

      // regionEn + описание EN (attrsJsonb.description) + смена категории — одним PATCH.
      const patched = await axios.patch(
        `${API_URL}/catalog/types/${tid}`,
        {
          regionEn: 'Moscow Oblast',
          typeCategoryId: secondCategoryId,
          attrsJsonb: { description: 'English description e2e' },
        },
        h,
      );
      expect(patched.status).toBe(200);
      expect(patched.data.regionEn).toBe('Moscow Oblast');

      // Детальная страница типа отдаётregionEn, attrsJsonb.description и новую категорию.
      const detail = await axios.get<{ type: { regionEn: string | null; attrsJsonb: unknown; typeCategoryId: number } }>(
        `${API_URL}/catalog/types/${chain.typeSlug}`,
      );
      expect(detail.data.type.regionEn).toBe('Moscow Oblast');
      expect(detail.data.type.typeCategoryId).toBe(secondCategoryId);
      const raw = detail.data.type.attrsJsonb;
      const attrs = typeof raw === 'string' ? JSON.parse(raw) : raw;
      expect((attrs as { description?: string }).description).toBe('English description e2e');

      // RU-описание — строка перевода lang=ru (source=manual): её показывает RU-локаль витрины.
      const putRu = await axios.put(
        `${API_URL}/i18n/content`,
        { entity: 'plate_type', entityId: tid, field: 'description', lang: 'ru', value: 'Русское описание е2е' },
        h,
      );
      expect(putRu.status).toBe(200);
      const ruMap = await axios.get<{ translations: Record<string, string> }>(`${API_URL}/i18n/content`, {
        params: { entity: 'plate_type', lang: 'ru', ids: tid },
      });
      expect(ruMap.data.translations[`plate_type:${tid}:description`]).toBe('Русское описание е2е');

      // Пара вне белого списка TRANSLATABLE_FIELDS → 400 (защита от мусора).
      const badField = await statusOf(
        axios.put(`${API_URL}/i18n/content`, { entity: 'plate_type', entityId: tid, field: 'name', lang: 'ru', value: 'x' }, h),
      );
      expect(badField).toBe(400);
    } finally {
      if (secondCategoryId) await axios.delete(`${API_URL}/catalog/categories/${secondCategoryId}`, h).catch(() => {});
      await cleanupCatalog(chain.ids);
    }
  });
});