import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// API-стиль. Задача 20: admin bulk-операции над типами каталога + seed тестовых учёток.
// Проверяется: bulk rarity (100 типов одним запросом, override true/false, notFound,
// лимит 500→400, валидационные проблемы списком id, аудит ОДНА запись на батч),
// права (не-admin → 403), bulk-delete занятых типов (409 blocked), идемпотентность
// seed-скрипта (пароли не пересоздаются, юзеры не дублируются).
//
// Решение по status-bulk (задача 20 п.3): у PlateTypeEntity НЕТ поля status —
// статус (in_collection/want/for_exchange/for_sale) принадлежит экземплярам
// коллекции (CollectionInstanceEntity), а не типам. Поэтому bulk реализован
// только для rarity + delete; status-bulk над типами неприменим (отмечено в отчёте).
//
// Учётки: seed-скрипт (npm run seed:test-users) запускается через child_process;
// креды читаются из scripts/.test-credentials.local.json (не хардкодим пароли).
// env: THROTTLE_DISABLED=true (троттлер выключен в e2e-окружении).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url)); // e2e/tests
const ROOT = path.resolve(SPEC_DIR, '..', '..');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const CREDS_PATH = path.join(ROOT, 'scripts', '.test-credentials.local.json');
const SEED_SCRIPT = path.join(ROOT, 'scripts', 'seed-test-users.mjs');
const TEST_LOGINS = ['admin', 'collector1', 'collector2'];

const uniq = `e2e-bulk${Date.now()}`;
const TYPES_COUNT = 100;

// ──Helpers ─────────────────────────────────────────────────────────

let adminTokenCache: string | null = null;
async function adminToken(): Promise<string> {
  if (!adminTokenCache) {
    const res = await axios.post(`${API_URL}/auth/login`, { login: 'admin', password: 'admin123' });
    adminTokenCache = res.data.access_token;
  }
  return adminTokenCache!;
}
const adminH = async () => ({ headers: { Authorization: `Bearer ${await adminToken()}` } });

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
const countUsers = (): Promise<number> =>
  dbAll<{ n: number }>('SELECT COUNT(*) AS n FROM "user" WHERE login IN (?, ?, ?)', TEST_LOGINS).then(
    (r) => r[0].n,
  );

function runSeed(): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [SEED_SCRIPT], { cwd: ROOT }, (err, stdout, stderr) => {
      resolve({ code: err ? (err as NodeJS.ErrnoException & { code?: number }).code ?? 1 : 0, stderr: stderr || String(stdout) });
    });
  });
}

interface TypeRef {
  id: number;
  slug: string;
}

/** Каталог-цепочка (категория+страна+период) с уникальными slug. */
async function createCatalogChain(tag: string): Promise<{ categoryId: number; countryId: number; periodId: number }> {
  const h = await adminH();
  const cat = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}`, slug: `e2e-bulk-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-bulk-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
    h,
  );
  const period = await axios.post(
    `${API_URL}/catalog/periods`,
    { countryId: country.data.id, fromYear: 1900, toYear: 2050, titleRu: `Период ${tag}` },
    h,
  );
  return { categoryId: cat.data.id, countryId: country.data.id, periodId: period.data.id };
}

/** Создать n типов пачкой (параллельно батчами по 10) → ссылки {id, slug}. */
async function createTypes(chain: { periodId: number; categoryId: number }, n: number, tag: string): Promise<TypeRef[]> {
  const refs: TypeRef[] = [];
  const h = await adminH();
  for (let start = 0; start < n; start += 10) {
    const batch = Array.from({ length: Math.min(10, n - start) }, (_, i) => start + i);
    const created = await Promise.all(
      batch.map((i) =>
        axios.post(
          `${API_URL}/catalog/types`,
          {
            periodId: chain.periodId,
            typeCategoryId: chain.categoryId,
            form: 'rect',
            region: `Region-${tag}-${i}`,
            slug: `e2e-bulk-type-${tag}-${uniq}-${i}`,
          },
          h,
        ),
      ),
    );
    for (const res of created) refs.push({ id: res.data.id, slug: res.data.slug });
  }
  return refs;
}

interface TypeView {
  type: { rarity: number | null; rarityManual: boolean };
}
async function getTypeView(slug: string): Promise<TypeView> {
  const res = await axios.get(`${API_URL}/catalog/types/${slug}`);
  return res.data as TypeView;
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('bulk-операции над типами + seed учёток (задача 20)', () => {
  let chain: { categoryId: number; countryId: number; periodId: number };
  let types: TypeRef[] = [];
  let collectorToken = '';
  let collectorId = 0;
  let adminId = 0;
  /** Тип, созданный специально для теста занятого удаления. */
  let busyType: TypeRef | undefined;
  /** Экземпляры, вставленные напрямую в БД (чистим в afterAll). */
  const insertedInstancePlateTypeIds: number[] = [];

  test.beforeAll(async () => {
    // 0. Сносим старые артефакты seed-учёток и creds-файл, чтобы детерминированно
    //    проверить ПЕРВИЧНЫЙ сценарий генерации паролей.
    try {
      const rows = await dbAll<{ id: number }>(
        'SELECT id FROM "user" WHERE login IN (?, ?)',
        ['collector1', 'collector2'],
      );
      const h = await adminH();
      for (const r of rows) {
        await axios.delete(`${API_URL}/users/${r.id}`, h).catch(() => {});
      }
      if (rows.length) {
        await dbRun('DELETE FROM "user" WHERE login IN (?, ?)', ['collector1', 'collector2']).catch(() => {});
      }
    } catch {
      // БД может быть недоступна — тогда чистим только файл ниже
    }
    fs.rmSync(CREDS_PATH, { force: true });

    // 1. Seed: первый запуск создаёт учётки и генерит пароли.
    const seedRes = await runSeed();
    expect(seedRes.code, `seed exit: ${seedRes.stderr}`).toBe(0);
    expect(fs.existsSync(CREDS_PATH)).toBe(true);
    const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8')) as {
      users: Record<string, { role: string; password: string | null }>;
    };
    for (const login of TEST_LOGINS) expect(creds.users[login], `cred entry ${login}`).toBeTruthy();
    expect(creds.users['collector1']!.password, 'collector1 password').toBeTruthy();
    expect(creds.users['collector2']!.password, 'collector2 password').toBeTruthy();

    // 2. collector1 входит по сгенерированному паролю (email_verified fix).
    const loginRes = await axios.post(`${API_URL}/auth/login`, {
      login: 'collector1',
      password: creds.users['collector1']!.password,
    });
    collectorToken = loginRes.data.access_token as string;
    const cu = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', ['collector1']);
    collectorId = cu[0].id;
    const au = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', ['admin']);
    adminId = au[0].id;

    // 3. Каталог-цепочка + 100 типов пачкой.
    chain = await createCatalogChain('bulk');
    types = await createTypes(chain, TYPES_COUNT, 'main');
    expect(types).toHaveLength(TYPES_COUNT);
  });

  test.afterAll(async () => {
    // Экземпляры (прямые вставки) → типы → цепочка.
    for (const plateTypeId of insertedInstancePlateTypeIds) {
      await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [plateTypeId]).catch(() => {});
    }
    const h = await adminH().catch(() => null);
    if (h) {
      const remaining = [...types, ...(busyType ? [busyType] : [])].map((t) => t.id);
      if (remaining.length) {
        await axios.delete(`${API_URL}/catalog/types/bulk`, { ...h, data: { ids: remaining } }).catch(() => {});
      }
      for (const t of [...types, ...(busyType ? [busyType] : [])]) {
        await axios.delete(`${API_URL}/catalog/types/${t.id}`, h).catch(() => {});
      }
    }
    if (chain) {
      await axios.delete(`${API_URL}/catalog/periods/${chain.periodId}`, await adminH()).catch(() => {});
      await axios.delete(`${API_URL}/catalog/countries/${chain.countryId}`, await adminH()).catch(() => {});
      await axios.delete(`${API_URL}/catalog/categories/${chain.categoryId}`, await adminH()).catch(() => {});
    }
  });

  // ---- Bulk rarity ----

  test('AC: 100 типов одним запросом обновляются; AuditLog — одна запись на батч', async () => {
    const before = await dbAll<{ n: number }>(
      'SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND actorId = ?',
      ['bulk_set_rarity', adminId],
    );
    const items = types.map((t, i) => ({ id: t.id, rarity: i % 11 }));
    const res = await axios.post(`${API_URL}/catalog/types/rarity/bulk`, { items }, await adminH());
    expect([200, 201]).toContain(res.status);
    expect(res.data.updated).toBe(TYPES_COUNT);
    expect(res.data.notFound).toEqual([]);

    // Значения применились (выборка из разных концов батча).
    for (const idx of [0, 50, TYPES_COUNT - 1]) {
      const view = await getTypeView(types[idx].slug);
      expect(view.type.rarity, `type #${idx} rarity`).toBe(idx % 11);
      expect(view.type.rarityManual, `type #${idx} rarityManual`).toBe(true);
    }

    // Аудит: РОВНО одна новая запись, meta содержит ids+values.
    const after = await dbAll<{ n: number }>(
      'SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND actorId = ?',
      ['bulk_set_rarity', adminId],
    );
    expect(after[0].n - before[0].n).toBe(1);
    const last = await dbAll<{ detailsJsonb: string | null }>(
      'SELECT detailsJsonb FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT 1',
      ['bulk_set_rarity'],
    );
    const meta = JSON.parse(last[0].detailsJsonb!) as {
      override: boolean;
      items: Array<{ id: number; rarity: number }>;
      updated: number;
      notFound: number[];
    };
    expect(meta.override).toBe(true);
    expect(meta.items).toHaveLength(TYPES_COUNT);
    expect(meta.updated).toBe(TYPES_COUNT);
  });

  test('AC: override=false снимает rarity_manual (rarity не трогаем — решение задачи 20)', async () => {
    const subset = types.slice(0, 5);
    const beforeViews = await Promise.all(subset.map((t) => getTypeView(t.slug)));
    const res = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: subset.map((t) => ({ id: t.id })), override: false },
      await adminH(),
    );
    expect(res.data.updated).toBe(5);
    expect(res.data.notFound).toEqual([]);
    for (let i = 0; i < subset.length; i++) {
      const view = await getTypeView(subset[i].slug);
      expect(view.type.rarityManual, `type #${i}`).toBe(false);
      expect(view.type.rarity, `type #${i} rarity не изменился`).toBe(beforeViews[i].type.rarity);
    }
  });

  test('AC: нет частичных успехов — проблемный элемент отклоняет батч со списком id', async () => {
    const victim = types[10];
    const neighbor = types[11];
    // Состояние ДО запроса: T1 уже ставила всем manual=true — сверяем инвариант
    // «батч не применён» относительно снимка, а не абсолютного значения.
    const beforeVictim = await getTypeView(victim.slug);
    const beforeNeighbor = await getTypeView(neighbor.slug);
    const res = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      {
        items: [
          { id: victim.id, rarity: 99 }, // вне диапазона
          { id: 'not-a-number', rarity: 5 }, // не id
          { id: neighbor.id, rarity: 7 }, // корректный — НЕ применяется (батч цел)
        ],
      },
      { ...(await adminH()), validateStatus: () => true },
    );
    expect(res.status).toBe(400);
    const problems = (res.data as { problems?: Array<{ id: unknown; issue: string }> }).problems ?? [];
    expect(problems).toHaveLength(2);
    expect(problems.map((p) => p.id)).toEqual([victim.id, 'not-a-number']);

    // Батч действительно не применён: ни victim, ни сосед не тронуты.
    expect((await getTypeView(victim.slug)).type).toEqual(beforeVictim.type);
    expect((await getTypeView(neighbor.slug)).type).toEqual(beforeNeighbor.type);
  });

  test('AC: лимит батча — 501 элемент → 400; пустой батч → 400', async () => {
    const over = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: Array.from({ length: 501 }, (_, i) => ({ id: i + 1, rarity: 1 })) },
      { ...(await adminH()), validateStatus: () => true },
    );
    expect(over.status).toBe(400);

    const empty = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: [] },
      { ...(await adminH()), validateStatus: () => true },
    );
    expect(empty.status).toBe(400);
  });

  test('AC: несуществующие id → notFound, остальные обновляются', async () => {
    const real = types[20];
    const fakeId = 987654321;
    const res = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: [{ id: real.id, rarity: 4 }, { id: fakeId, rarity: 5 }] },
      await adminH(),
    );
    expect(res.data.updated).toBe(1);
    expect(res.data.notFound).toEqual([fakeId]);
    expect((await getTypeView(real.slug)).type.rarity).toBe(4);
  });

  test('AC: не-admin → 403 (bulk rarity и bulk delete)', async () => {
    const h = { headers: { Authorization: `Bearer ${collectorToken}` } };
    const rar = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: [{ id: types[0].id, rarity: 1 }] },
      { ...h, validateStatus: () => true },
    );
    expect(rar.status).toBe(403);
    const del = await axios.delete(
      `${API_URL}/catalog/types/bulk`,
      { ...h, data: { ids: [types[0].id] }, validateStatus: () => true },
    );
    expect(del.status).toBe(403);
  });

  // ---- Bulk delete ----

  test('AC: bulk-delete занятого типа → 409 blocked; свободные удаляются', async () => {
    // Занятой тип: экземпляр вставляем напрямую (API требует фото-эталон и владельца).
    const busyCreated = await createTypes(chain, 1, 'busy');
    busyType = busyCreated[0];
    await dbRun(
      'INSERT INTO collection_instance ("userId", "plateTypeId", "number", "status") VALUES (?, ?, ?, ?)',
      [collectorId, busyType.id, `BLK-${uniq}`, 'in_collection'],
    );
    insertedInstancePlateTypeIds.push(busyType.id);

    const freeType = (await createTypes(chain, 1, 'free'))[0];
    types.push(freeType); // попадёт в общий cleanup

    const res = await axios.delete(
      `${API_URL}/catalog/types/bulk`,
      { ...(await adminH()), data: { ids: [busyType.id, freeType.id] }, validateStatus: () => true },
    );
    expect(res.status).toBe(409);
    expect((res.data as { blocked: number[] }).blocked).toEqual([busyType.id]);

    // Решение задачи 20 п.4 («остальные удалить»): свободный тип удалён, занят — нет.
    await expect(axios.get(`${API_URL}/catalog/types/${freeType.slug}`, { validateStatus: () => true })).resolves.toMatchObject({ status: 404 });
    const busyView = await axios.get(`${API_URL}/catalog/types/${busyType.slug}`, { validateStatus: () => true });
    expect(busyView.status).toBe(200);

    // Освобождаем тип и удаляем успешным запросом.
    await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [busyType.id]);
    const retry = await axios.delete(
      `${API_URL}/catalog/types/bulk`,
      { ...(await adminH()), data: { ids: [busyType.id] } },
    );
    expect(retry.status).toBe(200);
    expect(retry.data.deleted).toBe(1);
    expect(retry.data.notFound).toEqual([]);
    busyType = undefined;
  });

  test('AC: bulk-delete — некорректные id → 400 со списком проблем', async () => {
    const res = await axios.delete(
      `${API_URL}/catalog/types/bulk`,
      { ...(await adminH()), data: { ids: [types[0].id, -3, 'x'] }, validateStatus: () => true },
    );
    expect(res.status).toBe(400);
    expect(((res.data as { problems?: unknown[] }).problems ?? [])).toHaveLength(2);
  });

  // ---- Seed-скрипт ----

  test('AC: повторный запуск seed НЕ пересоздаёт пароли и не дублирует юзеров', async () => {
    const credsBefore = fs.readFileSync(CREDS_PATH, 'utf8');
    const usersBefore = await countUsers();

    const second = await runSeed();
    expect(second.code, `seed repeat exit: ${second.stderr}`).toBe(0);

    // Файл байт-в-байт тот же → пароли не регенерировались.
    expect(fs.readFileSync(CREDS_PATH, 'utf8')).toBe(credsBefore);
    // Юзеры не задвоились (count по логинам инвариантен).
    expect(await countUsers()).toBe(usersBefore);
    // И вход по старому паролю всё ещё работает.
    const creds = JSON.parse(credsBefore) as { users: Record<string, { password: string | null }> };
    const reLogin = await axios.post(`${API_URL}/auth/login`, {
      login: 'collector2',
      password: creds.users['collector2']!.password,
    });
    expect(reLogin.status).toBe(200);
  });
});