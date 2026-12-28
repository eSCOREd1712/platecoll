import { test, expect } from '@playwright/test';
import axios from 'axios';
import path from 'path';
import { createRequire } from 'module';

// API/SSR-стиль (задача 11): страницы Nuxt (:3000) тянутся axios-ом — в HTML
// должно быть то, что обещает AC: гость видит каталог и витрину БЕЗ токена,
// действия ведут на /login, register/activate/login отдают формы. Браузер не
// нужен (работает и при E2E_USE_BROWSER=false). Frontend: E2E_BASE_URL ||
// http://localhost:3000; backend API: E2E_API_URL || http://localhost:3001/api.
//
// Фикстуры (паттерн catalog.spec.ts / showcase-sections.spec.ts): связка
// категория+страна+период+тип через админ-API; экземпляры коллекции и файл
// эталона — прямые записи в dev-SQLite (как в showcase-sections.spec.ts);
// about юзера — прямой UPDATE (админский POST /users полей profile не имеет).
const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');

const uniq = `pp${Date.now()}`;
const SALE_PRICE_RUB = 75_000;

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

/** Создать юзера через админ-API; вернуть id из БД (логин ≠ email → виден в профиле). */
async function createUserId(suffix: string): Promise<number> {
  const login = `e2e-pub-${suffix}-${uniq}`;
  const h = await adminHeaders();
  await axios.post(
    `${API_URL}/users`,
    { login, email: `${login}@test.local`, password: 'test1234', role: 'user' },
    h,
  );
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  if (!rows[0]?.id) throw new Error(`User ${login} not found in DB`);
  return rows[0].id;
}

interface ChainIds {
  categoryId?: number;
  countryId?: number;
  periodId?: number;
  typeId?: number;
}

/** Минимальная связка каталога с уникальными slug/именами; вернуть id + slug'и. */
async function createCatalogChain(tag: string) {
  const h = await adminHeaders();
  const cat = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}-${uniq}`, slug: `e2e-pub-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    {
      nameRu: `Страна ${tag}-${uniq}`,
      slug: `e2e-pub-country-${tag}-${uniq}`,
      continent: 'eu',
      status: 'current',
    },
    h,
  );
  const period = await axios.post(
    `${API_URL}/catalog/periods`,
    { countryId: country.data.id, fromYear: 1900, toYear: 2050, titleRu: `Период ${tag}-${uniq}` },
    h,
  );
  const type = await axios.post(
    `${API_URL}/catalog/types`,
    {
      periodId: period.data.id,
      typeCategoryId: cat.data.id,
      form: 'rect',
      region: `Region-${tag}-${uniq}`,
      slug: `e2e-pub-type-${tag}-${uniq}`,
    },
    h,
  );
  return {
    ids: {
      categoryId: cat.data.id,
      countryId: country.data.id,
      periodId: period.data.id,
      typeId: type.data.id,
    } as ChainIds,
    categoryName: cat.data.nameRu as string,
    countryName: country.data.nameRu as string,
    countrySlug: country.data.slug as string,
    periodTitle: period.data.titleRu as string,
    typeSlug: type.data.slug as string,
    typeRegion: type.data.region as string,
  };
}

async function cleanupCatalog(ids?: ChainIds) {
  if (!ids) return;
  const h = await adminHeaders();
  if (ids.typeId) await axios.delete(`${API_URL}/catalog/types/${ids.typeId}`, h).catch(() => {});
  if (ids.periodId) await axios.delete(`${API_URL}/catalog/periods/${ids.periodId}`, h).catch(() => {});
  if (ids.countryId) await axios.delete(`${API_URL}/catalog/countries/${ids.countryId}`, h).catch(() => {});
  if (ids.categoryId) await axios.delete(`${API_URL}/catalog/categories/${ids.categoryId}`, h).catch(() => {});
}

/** GET страницы frontend → {status, html}; бросает только на сетевых ошибках. */
async function getPage(urlPath: string): Promise<{ status: number; html: string }> {
  const res = await axios.get<string>(`${BASE_URL}${urlPath}`, {
    responseType: 'text',
    transformResponse: [(d) => d], // строка как есть (не JSON-парсинг)
    validateStatus: () => true,
  });
  return { status: res.status, html: String(res.data) };
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('public pages: SSR-страницы гостя (задача 11)', () => {
  let chain: Awaited<ReturnType<typeof createCatalogChain>>;
  // Тип БЕЗ эталона — негативная ветка reference-эндпоинта (404 без S3).
  let plainChain: Awaited<ReturnType<typeof createCatalogChain>>;
  // Реально загруженный в storage эталон (позитивная ветка 200 + image/*).
  let uploadedFileKey: string | null = null;
  let ownerAId: number;
  let ownerBId: number;
  const ownerALogin = `e2e-pub-a-${uniq}`;
  const ownerBLogin = `e2e-pub-b-${uniq}`;
  const aboutText = `About-page-${uniq}`;
  const fileKey = `uploads/e2e-pub-${uniq}.png`;
  const numbers = { a: `PUB-A-${uniq}`, b: `PUB-B-${uniq}`, sale: `SALE-${uniq}` };

  test.beforeAll(async () => {
    chain = await createCatalogChain('chain');
    plainChain = await createCatalogChain('plain');

    ownerAId = await createUserId('a');
    ownerBId = await createUserId('b');
    await dbRun('UPDATE "user" SET about = ? WHERE id = ?', [aboutText, ownerAId]);

    // Экземпляры напрямую в dev-BD (частичный unique (plateTypeId, number)
    // WHERE in_collection — номера уникальны через uniq): A владеет+продаёт,
    // B владеет+хочет. Витрина агрегируется бэкендом (showcase owners/want/sale).
    await dbRun(
      'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, NULL)',
      [ownerAId, chain.ids.typeId, numbers.a, 'in_collection'],
    );
    await dbRun(
      'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, NULL)',
      [ownerBId, chain.ids.typeId, numbers.b, 'in_collection'],
    );
    await dbRun(
      'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, ?)',
      [ownerBId, chain.ids.typeId, `WANT-${uniq}`, 'want'],
    );
    await dbRun(
      'INSERT INTO collection_instance (userId, plateTypeId, number, status, priceRub) VALUES (?, ?, ?, ?, ?)',
      [ownerAId, chain.ids.typeId, numbers.sale, 'for_sale', SALE_PRICE_RUB],
    );

    // Эталон-фото: запись file в БД + привязка к типу через админ-PATCH.
    await dbRun(
      `INSERT INTO "file" ("fileKey", "contentType", "inStorage") VALUES (?, 'image/png', 1)`,
      [fileKey],
    );
    const fileRows = await dbAll<{ id: number }>('SELECT id FROM "file" WHERE "fileKey" = ?', [fileKey]);
    await axios.patch(
      `${API_URL}/catalog/types/${chain.ids.typeId}`,
      { referenceFileId: fileRows[0].id },
      await adminHeaders(),
    );
  });

  test.afterAll(async () => {
    await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [chain?.ids?.typeId]).catch(() => {});
    await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [fileKey]).catch(() => {});
    // Реально загруженный эталон (позитивная ветка reference-теста) — удаление
    // через API (объект в S3 + строка file), при недоступности — игнорируем.
    if (uploadedFileKey) {
      const hf = await adminHeaders();
      await axios.delete(`${API_URL}/files`, { params: { fileKey: uploadedFileKey }, ...hf }).catch(() => {});
    }
    await cleanupCatalog(chain?.ids);
    await cleanupCatalog(plainChain?.ids);
    const h = await adminHeaders();
    for (const id of [ownerAId, ownerBId]) {
      if (id) await axios.delete(`${API_URL}/users/${id}`, h).catch(() => {});
    }
  });

  test('GET / — SSR-шапка: LanguageSwitch + навигация; auth-блок — ClientOnly (SWR-безопасно)', async () => {
    const { status, html } = await getPage('/');
    expect(status).toBe(200);
    expect(html).toContain('Язык интерфейса'); // LanguageSwitch смонтирован в layouts/default
    // Навигация убрана из шапки (решение пользователя 2026-12-27, 6f4b8bf):
    // вместо ссылки «Каталог» — клик по бренду/логотипу ведёт на главную.
    expect(html).toContain('/logo-icon.svg');
    // Фикс дуальной проверки task11 (SWR + cookie): auth-зависимая часть хедера —
    // под <ClientOnly>, т.к. /catalog/** и /plates/** кэшируются (swr 60с):
    // в SSR-HTML нет ни гостевых, ни админских auth-ссылок — кэш отдаёт
    // одинаковый HTML всем, реальный вариант подставит гидратация.
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('href="/login"');
    // Кэш-инвариантность: хедер с cookie залогиненного = хедер гостя.
    const withAuth = await axios.get<string>(`${BASE_URL}/`, {
      responseType: 'text',
      transformResponse: [(d) => d],
      headers: { Cookie: 'auth_logged_in=1' },
      validateStatus: () => true,
    });
    const headerOf = (doc: string) => {
      const start = doc.indexOf('<header');
      return start < 0 ? '' : doc.slice(start, doc.indexOf('</header>') + '</header>'.length);
    };
    expect(headerOf(String(withAuth.data))).toBe(headerOf(html));
  });

  test('GET /catalog — сетка континентов (перестройка «Континент → Страна», 2026-12-27)', async () => {
    const { status, html } = await getPage('/catalog');
    expect(status).toBe(200);
    // countries больше не рендерятся списком на /catalog — 28.12: КАРТА
    // континентов (SSR-svg) + плитка «Прочее» под ней.
    expect(html).toContain('viewBox="0 0 1000 500"');
    expect(html).toContain('href="/catalog/continent/other"');
    expect(html).not.toContain(`href="/catalog/${chain.countrySlug}"`);
  });

  test('GET /catalog/continent/:code — страны континента (CountryCard + имя континента)', async () => {
    // ?e2e= — против stale swr-кэша (60с): страница /catalog/continent/eu — общий URL,
    // без бастинга первый запрос после создания страны отдаёт кэш до неё.
    const { status, html } = await getPage(`/catalog/continent/eu?e2e=${uniq}`);
    expect(status).toBe(200);
    expect(html).toContain('Европа'); // имя из GET /catalog/continents (SSR, локаль ru)
    expect(html).toContain(chain.countryName);
    expect(html).toContain(`href="/catalog/${chain.countrySlug}"`);
  });

  test('GET /catalog?q= — поиск по типам (q → /catalog/types?q=)', async () => {
    const { status, html } = await getPage(`/catalog?q=${encodeURIComponent(uniq)}`);
    expect(status).toBe(200);
    // i18n-sweep: h3 карточки = локализованная категория (регион/slug больше не заголовок).
    expect(html).toContain(chain.categoryName); // карточка найденного типа
    expect(html).toContain(`href="/plates/${chain.typeSlug}"`);
  });

  test('GET /catalog/:country — «регионы первичны»: секция «Города и регионы» главная, периоды скрыты', async () => {
    // Иерархия «регионы первичны» (решение 2026-12-28): у страны есть регион
    // (тип цепочки) → секция «Города и регионы» первый блок, секция
    // «Периоды выпуска» СКРЫТА — годы живут внутри региона (?region=X).
    const { status, html } = await getPage(`/catalog/${chain.countrySlug}`);
    expect(status).toBe(200);
    expect(html).toContain(chain.countryName);
    // Регион типа цепочки → плитка regions со счётчиком → ?region=X.
    expect(html).toContain(chain.typeRegion);
    expect(html).toContain(`href="/catalog/${chain.countrySlug}?region=`);
    // Периоды скрыты: нет заголовка/ссылок периода и его годов/титула.
    expect(html).not.toContain(chain.periodTitle);
    expect(html).not.toContain(`href="/catalog/${chain.countrySlug}/${chain.ids.periodId}"`);
    expect(html).not.toContain('1900–2050');
  });

  test('GET /catalog/:country?region=X — периоды этого региона (годы внутри региона)', async () => {
    const { status, html } = await getPage(
      `/catalog/${chain.countrySlug}?region=${encodeURIComponent(chain.typeRegion)}`,
    );
    expect(status).toBe(200);
    expect(html).toContain(chain.countryName);
    // Секция регионов остаётся главной (плитки для переключения регионов).
    expect(html).toContain(chain.typeRegion);
    expect(html).toContain(`href="/catalog/${chain.countrySlug}?region=`);
    // Периоды выбранного региона видны: годы + титул + ссылка на период.
    expect(html).toContain('1900–2050');
    expect(html).toContain(chain.periodTitle);
    expect(html).toContain(`href="/catalog/${chain.countrySlug}/${chain.ids.periodId}"`);
  });

  test('GET /catalog/:country/:period — типы периода (карточки → /plates/:slug)', async () => {
    const { status, html } = await getPage(`/catalog/${chain.countrySlug}/${chain.ids.periodId}`);
    expect(status).toBe(200);
    expect(html).toContain(chain.countryName);
    // i18n-sweep: h3 карточки = локализованная категория (регион/slug больше не заголовок).
    expect(html).toContain(chain.categoryName);
    expect(html).toContain(`href="/plates/${chain.typeSlug}"`);
  });

  test('GET /plates/:slug — витрина ГОСТЯ без токена: эталон, owners/want/sale, действия → /login', async () => {
    // AC задачи 11: гость видит витрину без входа;.actions ведут на /login.
    const { status, html } = await getPage(`/plates/${chain.typeSlug}`);
    expect(status).toBe(200);

    // Эталон-фото: публичный эндпоинт каталога (фикс task11: гость видит без JWT;
    // файл резолвится бэкендом из reference_file_id — fileKey в URL не светится).
    expect(html).toContain(`/api/catalog/types/${chain.typeSlug}/reference`);

    // Разделы витрины (SSR-HTML содержит все панели — v-show).
    expect(html).toContain('У кого есть');
    // Формулировка ТЗ §5.3: «хочу купить» (было «Хочут» — фикс дуальной проверки).
    // Формулировка таба (ТЗ §5.3 «хочу купить») — actions.wantBuy переопределяемая
    // в /admin/i18n (28.12: «Ищу») — проверяем ОДИН из вариантов.
    expect(html).toMatch(/Хочу купить|Ищу/);
    expect(html).toContain('Продают');
    expect(html).toContain(ownerALogin); // owners + sale
    expect(html).toContain(ownerBLogin); // owners + want

    // Характеристики: «не оценён» для rarity=null, категории, действия.
    expect(html).toContain('Не оценён');
    // Действия гостя («Добавить в коллекцию» → /login) рендерятся ТОЛЬКО на клиенте
    // (ClientOnly, 5f6e675) — в SSR-HTML их нет; структурная проверка действий —
    // в browser-flows (гость-витрина, data-testid=plate-actions).
    expect(html).not.toContain('href="/admin"');
    // Цена sale-экземпляра: PriceTag рендерит RUB (конвертация зависит от курсов).
    expect(html).toContain('₽');
  });

  test('GET /api/catalog/types/:slug/reference — публичный эталон без токена', async () => {
    // Негативная ветка (работает без S3): тип БЕЗ привязанного эталона → 404.
    const noRef = await axios.get(`${API_URL}/catalog/types/${plainChain.typeSlug}/reference`, {
      validateStatus: () => true,
    });
    expect(noRef.status).toBe(404);

    // Публичность: запрос БЕЗ токена не получает 401 (баг дуальной проверки:
    // files/stream был под JwtAuthGuard → гость не видел фото-эталон).
    // Позитивная ветка (200 + image/*) требует реального объекта в хранилище:
    // пробуем настоящую multipart-загрузку; если S3 в dev-среде недоступен —
    // storage-guard skip (решение оркестратора; подъём MinIO — задача 14).
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'e2e-pub-ref.png');
    const up = await fetch(`${API_URL}/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await adminToken()}` },
      body: fd,
    });
    if (!up.ok) {
      test.skip(true, `S3 недоступен в dev-среде (POST /files → ${up.status}) — стрим эталона не проверить`);
      return;
    }
    const { fileId, fileKey } = (await up.json()) as { fileId: number; fileKey: string };
    uploadedFileKey = fileKey;
    // Привязка загруженного файла к типу (админ-PATCH) → стрим БЕЗ токена.
    await axios.patch(
      `${API_URL}/catalog/types/${chain.ids.typeId}`,
      { referenceFileId: fileId },
      await adminHeaders(),
    );
    const res = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}/reference`, {
      responseType: 'arraybuffer',
      validateStatus: () => true,
    });
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toMatch(/^image\//);
    expect(Buffer.from(res.data as ArrayBuffer).length).toBe(png.length);
  });

  test('GET /users/:id — публичный профиль + коллекция (InstanceCard)', async () => {
    const { status, html } = await getPage(`/users/${ownerAId}`);
    expect(status).toBe(200);
    expect(html).toContain(ownerALogin);
    expect(html).toContain(aboutText);
    expect(html).toContain(numbers.a); // экземпляр in_collection
    expect(html).toContain(numbers.sale); // экземпляр for_sale
    expect(html).toContain('В коллекции');
  });

  test('GET /register — форма регистрации (email/пароль)', async () => {
    const { status, html } = await getPage('/register');
    expect(status).toBe(200);
    expect(html).toContain('<form');
    expect(html).toContain('type="email"');
    expect(html).toContain('type="password"');
    expect(html).toContain('Регистрация');
  });

  test('GET /activate/:token — страница активации отдаётся (SSR не консюмирует токен)', async () => {
    const fakeToken = 'a'.repeat(64);
    const { status, html } = await getPage(`/activate/${fakeToken}`);
    expect(status).toBe(200);
    expect(html).toContain('Проверяем ссылку активации');
    // Активация — client-only: в SSR-HTML нет состояния ok/error.
    expect(html).not.toContain('Email успешно подтверждён');
  });

  test('GET /login — форма входа', async () => {
    const { status, html } = await getPage('/login');
    expect(status).toBe(200);
    expect(html).toContain('<form');
    expect(html).toContain('type="password"');
  });
});