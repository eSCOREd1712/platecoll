import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 09 (AC-10, авто-редкость): формула clamp(10 - floor(log2(owners+1)*2), 0, 10).
// Канонические значения — из unit-тестов apps/backend/test/units/rarity.spec.ts:
// owners 0→10, 1→8, 2→7, 3→6. Пересчёт асинхронный (scheduleRecount → setImmediate),
// поэтому ожидания значения — poll GET /catalog/types/:slug с таймаутом.
// Проверяется: NULL-старт («не оценён»), снижение балла при росте владельцев,
// сохранение ручного override админа (rarity_manual=true) при новых владельцах.
// Юзеры — register+activate из outbox (console-транспорт mailer, как в auth-register.spec.ts);
// цепочка каталога и экземпляры — через API; file-записи для фото — напрямую в dev SQLite
// (тот же приём, что в showcase-sections.spec.ts / collections.spec.ts).
// env: THROTTLE_DISABLED=true (троттлер выключен в e2e-окружении).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');
const OUTBOX_DIR = process.env.MAIL_OUTBOX_DIR
  ? path.resolve(process.cwd(), process.env.MAIL_OUTBOX_DIR)
  : path.resolve(process.cwd(), 'apps/backend/data/outbox');

const PASSWORD = 'e2e-Test-Passw0rd'; // RegisterDto требует минимум 8 символов
const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;
const RECOUNT_POLL_MS = 5_000;

const uniq = `e2e-rar${Date.now()}`;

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// File-записи, вставленные напрямую в БД: чистим по ключам в afterAll.
const insertedFileKeys: string[] = [];
let fileCounter = 0;

/** Вставить n записей file (inStorage=true, image/png) напрямую в dev-БД; вернуть file.id. */
async function insertPhotoFileIds(n: number, tag: string): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const key = `uploads/e2e-rarity-${tag}-${uniq}-${fileCounter++}.png`;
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

// ──Юзеры: register → activate из outbox → login ───────────────────

const registered: Array<{ id: number; email: string }> = [];
let seq = 0;

/** Самый свежий активационный токен для email из outbox (console-транспорт mailer). */
function latestMailToken(email: string): string | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return null; // outbox отсутствует
  }
  interface Mail { sentAt: string; to: string; text: string; html: string }
  const mails: Mail[] = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as Mail;
      if (rec.to === email) mails.push(rec);
    } catch {
      // чужие/битые файлы пропускаем
    }
  }
  if (mails.length === 0) return null; // EMAIL_VERIFICATION_REQUIRED=false (задача A2): юзер уже verified, письма нет
  mails.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1));
  const m = (mails[0].text + '\n' + mails[0].html).match(TOKEN_RE);
  return m ? m[1] : null;
}

/** Зарегистрировать юзера, активировать по письму из outbox, войти → {token, id}. */
async function registerActivateLogin(tag: string): Promise<{ token: string; id: number }> {
  const email = `e2e-rarity-${tag}-${uniq}-${seq++}@test.local`;
  const res = await axios.post(
    `${API_URL}/auth/register`,
    { email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(res.status, `register ${tag}`).toBe(201);
  const userId = (res.data as { user: { id: number } }).user.id;
  registered.push({ id: userId, email });

  const actToken = latestMailToken(email);
  if (actToken) {
    const act = await axios.get(`${API_URL}/auth/activate/${actToken}`, {
      validateStatus: () => true,
    });
    expect(act.status, `activate ${tag}`).toBe(200);
  } // else: EMAIL_VERIFICATION_REQUIRED=false — юзер уже verified (задача A2)
  const login = await axios.post(`${API_URL}/auth/login`, { login: email, password: PASSWORD });
  return { token: login.data.access_token as string, id: userId };
}

// ──Каталог-цепочка (как в showcase-sections.spec.ts) ──────────────

interface ChainIds {
  categoryId?: number;
  countryId?: number;
  periodId?: number;
  typeId?: number;
}

async function createCatalogChain(tag: string): Promise<ChainIds> {
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  const cat = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}`, slug: `e2e-rarity-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-rarity-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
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
      slug: `e2e-rarity-type-${tag}-${uniq}`,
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

// ──Витрина и poll редкости ─────────────────────────────────────────

interface TypeView {
  type: { rarity: number | null; rarityManual: boolean };
  showcase: { ownersCount: number };
}

async function getTypeView(slug: string): Promise<TypeView> {
  const res = await axios.get(`${API_URL}/catalog/types/${slug}`);
  expect(res.status).toBe(200);
  return res.data as TypeView;
}

/**
 * Poll GET /catalog/types/:slug до выполнения предиката (recount асинхронный —
 * scheduleRecount через setImmediate, fire-and-forget). По таймауту — ошибка
 * с последним значением.
 */
async function pollRarity(
  slug: string,
  predicate: (rarity: number | null) => boolean,
  timeoutMs = RECOUNT_POLL_MS,
): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  let last: number | null = null;
  for (;;) {
    last = (await getTypeView(slug)).type.rarity;
    if (predicate(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(`rarity не стала ожидаемой за ${timeoutMs}мс (последнее значение: ${last})`);
    }
    await sleep(200);
  }
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('редкость: автопересчёт + override админа (задача 09, AC-10)', () => {
  let chain: ChainIds | undefined;
  let typeSlug: string | undefined;
  let userA: { token: string; id: number };
  let userB: { token: string; id: number };
  let userC: { token: string; id: number };
  /** Созданные экземпляры: id + токен владельца — для cleanup через API. */
  const createdInstances: Array<{ id: number; token: string }> = [];

  test.beforeAll(async () => {
    chain = await createCatalogChain('rarity');
    typeSlug = `e2e-rarity-type-rarity-${uniq}`;
    userA = await registerActivateLogin('ownerA');
    userB = await registerActivateLogin('ownerB');
    userC = await registerActivateLogin('ownerC');
  });

  test.afterAll(async () => {
    // 1. Экземпляры через API (владелец удаляет instance + instance_photo).
    for (const inst of createdInstances) {
      await axios
        .delete(`${API_URL}/collections/instances/${inst.id}`, {
          headers: { Authorization: `Bearer ${inst.token}` },
        })
        .catch(() => {});
    }
    // 2. Фолбэк прямым SQL (если API-удаление не сработало): фото → экземпляры.
    if (chain?.typeId) {
      await dbRun(
        'DELETE FROM instance_photo WHERE instanceId IN (SELECT id FROM collection_instance WHERE plateTypeId = ?)',
        [chain.typeId],
      ).catch(() => {});
      await dbRun('DELETE FROM collection_instance WHERE plateTypeId = ?', [chain.typeId]).catch(() => {});
    }
    // 3. file-записи, вставленные напрямую в БД.
    for (const key of insertedFileKeys) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    // 4. Юзеры: токены активации → SQL; юзеры → admin DELETE /users/:id (или SQL).
    for (const u of registered) {
      await dbRun('DELETE FROM email_activation WHERE userId = ?', [u.id]).catch(() => {});
    }
    try {
      const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
      for (const u of registered) {
        await axios.delete(`${API_URL}/users/${u.id}`, h).catch(() => {});
      }
    } catch {
      // backend недоступен — чистим ниже напрямую
    }
    if (registered.length) {
      const ids = registered.map((u) => u.id).join(',');
      await dbRun(`DELETE FROM email_activation WHERE userId IN (${ids})`).catch(() => {});
      await dbRun(`DELETE FROM "user" WHERE id IN (${ids})`).catch(() => {});
    }
    // 5. Каталог-цепочка (типы без экземпляров — FK удовлетворены шагами 1–2).
    await cleanupCatalog(chain);
  });

  test('AC-10a: новый тип — rarity null («не оценён») до первого пересчёта', async () => {
    const view = await getTypeView(typeSlug!);
    expect(view.type.rarity).toBeNull();
    expect(view.type.rarityManual).toBe(false);
    expect(view.showcase.ownersCount).toBe(0);
  });

  test('AC-10b: первый владелец (in_collection) → асинхронный пересчёт ставит 8 (owners=1)', async () => {
    // Экземпляр создаём через API — именно мутация экземпляра триггерит scheduleRecount.
    const photoFileIds = await insertPhotoFileIds(1, 'ownerA');
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      { plateTypeId: chain!.typeId, number: `A1-${uniq}`, status: 'in_collection', photoFileIds },
      { headers: { Authorization: `Bearer ${userA.token}` } },
    );
    expect(res.status).toBe(201);
    createdInstances.push({ id: res.data.id, token: userA.token });

    // owners=1 → 10 - floor(log2(2)*2) = 10 - 2 = 8 (unit-тесты rarity.spec.ts: 1→8).
    const rarity = await pollRarity(typeSlug!, (r) => r !== null);
    expect(rarity).toBe(8);
    expect((await getTypeView(typeSlug!)).showcase.ownersCount).toBe(1);
  });

  test('AC-10c: второй владелец → балл снижается до 7 (owners=2)', async () => {
    const photoFileIds = await insertPhotoFileIds(1, 'ownerB');
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      { plateTypeId: chain!.typeId, number: `B1-${uniq}`, status: 'in_collection', photoFileIds },
      { headers: { Authorization: `Bearer ${userB.token}` } },
    );
    expect(res.status).toBe(201);
    createdInstances.push({ id: res.data.id, token: userB.token });

    // owners=2 → 10 - floor(log2(3)*2) = 10 - floor(3.17) = 7 (unit-тесты: 2→7).
    const rarity = await pollRarity(typeSlug!, (r) => r !== null && r !== 8);
    expect(rarity).toBe(7);
    expect((await getTypeView(typeSlug!)).showcase.ownersCount).toBe(2);
  });

  test('AC-10d: override админа (setRarity 5, rarity_manual=true) не перетирается новым владельцем', async () => {
    // Ручная редкость: POST /catalog/types/:id/rarity → rarity=5, rarity_manual=true.
    const setRes = await axios.post(
      `${API_URL}/catalog/types/${chain!.typeId}/rarity`,
      { rarity: 5 },
      { headers: { Authorization: `Bearer ${await adminToken()}` } },
    );
    expect(setRes.status).toBe(201);
    expect(setRes.data.rarity).toBe(5);
    expect(setRes.data.rarityManual).toBe(true);

    // Третий владелец: авто-значение для owners=3 было бы 6 (unit-тесты: 3→6);
    // manual-тип пропускается пересчётом → rarity обязана остаться 5.
    const photoFileIds = await insertPhotoFileIds(1, 'ownerC');
    const res = await axios.post(
      `${API_URL}/collections/instances`,
      { plateTypeId: chain!.typeId, number: `C1-${uniq}`, status: 'in_collection', photoFileIds },
      { headers: { Authorization: `Bearer ${userC.token}` } },
    );
    expect(res.status).toBe(201);
    createdInstances.push({ id: res.data.id, token: userC.token });

    // Дожидаемся, пока экземпляр C виден в витрине (пересчёт уже отработал/отрабатывает),
    // затем удерживаем окно и mehrfach убеждаемся, что rarity НЕ изменилась.
    const ownersDeadline = Date.now() + RECOUNT_POLL_MS;
    let ownersCount = 0;
    while (Date.now() < ownersDeadline) {
      ownersCount = (await getTypeView(typeSlug!)).showcase.ownersCount;
      if (ownersCount === 3) break;
      await sleep(200);
    }
    expect(ownersCount, 'экземпляр C виден в витрине').toBe(3);
    const stableUntil = Date.now() + 1_500;
    while (Date.now() < stableUntil) {
      const view = await getTypeView(typeSlug!);
      expect(view.type.rarity).toBe(5); // override сохраняется, авто-6 не проступает
      expect(view.type.rarityManual).toBe(true);
      await sleep(300);
    }
  });
});