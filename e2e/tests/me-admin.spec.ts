import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API+SSR-стиль. Задача 12 (ЛК + админка):
//  ЛК: создание экземпляра через API задачи 05 → статус меняется → витрина
//      GET /catalog/types/:slug обновляется (owners/sale) → удаление;
//      сообщения A→B (unread-count, thread, ответ); профиль PATCH about (+403 чужому),
//      аватар через /files/:id/meta;
//  Админка: dry-run и apply джобы по fixture-источнику (отчёт pagesFetched и т.д.),
//      фидбек POST юзером → admin-список → done; курсы PUT margin → /rates/current;
//      аудит GET содержит bulk_set_rarity (кто/что/когда); переводы PUT manual → GET;
//      SSR: /me/** и /admin/** без cookie → редирект на /login, с cookie → 200.
//
// Приёмы как в collections.spec.ts (file-записи и активация юзеров — прямым SQL
// в dev-БД; S3 в dev-среде может отсутствовать) и import-idempotent.spec.ts
// (fixture-адаптер, базовая линия типов страны, очистка по baseline).
// Backend: :3001, THROTTLE_DISABLED=true; frontend SSR: :3000 (E2E_BASE_URL).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');
// Манифест фото (задача A4): тот же env/путь, что и на бэкенде (photoManifestPath()).
const PHOTO_MANIFEST_PATH = process.env.PHOTO_MANIFEST_PATH
  ? path.resolve(process.cwd(), process.env.PHOTO_MANIFEST_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/photo-availability.json');
// Outbox console-транспорта mailer (apps/backend/data/outbox) — для проверки
// активационного письма при admin-создании юзера (как в rarity.spec.ts).
const OUTBOX_DIR = process.env.MAIL_OUTBOX_DIR
  ? path.resolve(process.cwd(), process.env.MAIL_OUTBOX_DIR)
  : path.resolve(process.cwd(), 'apps/backend/data/outbox');
const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;

const uniq = `e2e-me-admin${Date.now()}`;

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

const adminHeaders = async () => ({
  headers: { Authorization: `Bearer ${await adminToken()}` },
});

function dbRun(sql: string, params: unknown[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.run(sql, params, (err) => {
      db.close();
      err ? reject(err) : resolve();
    });
  });
}
function dbAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.all(sql, params, (err, rows) => {
      db.close();
      err ? reject(err) : resolve(rows as T[]);
    });
  });
}

interface TestUser { token: string; id: number; login: string }
const createdUsers: Array<{ id: number }> = [];
const insertedFileKeys: string[] = [];
let fileCounter = 0;

/**
 * Юзер через admin API (как в collections.spec.ts): POST /users + активация
 * прямой записью в dev-БД. С задачи 12 admin-create шлёт activation-письмо в
 * outbox (console-режим) — на поток активации из письма не опираемся.
 */
async function createUser(tag: string): Promise<TestUser> {
  const login = `e2e-ma-${tag}-${uniq}`;
  const h = await adminHeaders();
  await axios.post(
    `${API_URL}/users`,
    { login, email: `${login}@test.local`, password: 'test1234', role: 'user' },
    h,
  );
  const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`User ${login} not found in DB`);
  await dbRun('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?', [userId]);
  const loginRes = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
  const user = { token: loginRes.data.access_token as string, id: userId, login };
  createdUsers.push({ id: userId });
  return user;
}

/** Самый свежий активационный токен для email из outbox (приём как в rarity.spec.ts). */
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

/** Вставить n записей file (inStorage=true, image/png) напрямую в dev-БД. */
async function insertPhotoFileIds(n: number, tag: string): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const key = `uploads/e2e-ma-${tag}-${uniq}-${fileCounter++}.png`;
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
  typeSlug?: string;
}

/** Минимальная связка категория+страна+период+тип (как в collections.spec.ts). */
async function createCatalogChain(tag: string): Promise<ChainIds> {
  const h = await adminHeaders();
  const cat = await axios.post(
    `${API_URL}/catalog/categories`,
    { nameRu: `Категория ${tag}`, slug: `e2e-ma-cat-${tag}-${uniq}` },
    h,
  );
  const country = await axios.post(
    `${API_URL}/catalog/countries`,
    { nameRu: `Страна ${tag}`, slug: `e2e-ma-country-${tag}-${uniq}`, continent: 'eu', status: 'current' },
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
      slug: `e2e-ma-type-${tag}-${uniq}`,
    },
    h,
  );
  return {
    categoryId: cat.data.id,
    countryId: country.data.id,
    periodId: period.data.id,
    typeId: type.data.id,
    typeSlug: type.data.slug,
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

const auth = (u: TestUser) => ({ headers: { Authorization: `Bearer ${u.token}` } });

// ── Импорт: хелперы как в import-idempotent.spec.ts ────────────────

interface JobData {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  mode: string;
  statsJsonb: Record<string, unknown> | null;
}

/** Ждём терминального статуса джобы (воркер слота опрашивает очередь ~2с). */
async function waitJobFinished(jobId: number, timeoutMs = 60_000): Promise<JobData> {
  const h = await adminHeaders();
  const deadline = Date.now() + timeoutMs;
  let job: JobData = { id: jobId, status: 'queued', mode: 'dry_run', statsJsonb: null };
  while (Date.now() < deadline) {
    job = (await axios.get(`${API_URL}/import/jobs/${jobId}`, h)).data;
    if (job.status === 'done' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Джоба #${jobId} не завершилась за ${timeoutMs} мс`);
}

/** Total типов в каталога (глобальный счётчик — устойчив к остаткам прошлых прогонов). */
async function totalTypesCount(): Promise<number> {
  const res = await axios.get(`${API_URL}/catalog/types`, { params: { limit: 1 } });
  return Number(res.data.total);
}

/** Полное множество id типов (пагинация limit=100 — максимум DTO TypeFilterQueryDto). */
async function allTypeIdSet(): Promise<Set<number>> {
  const out = new Set<number>();
  let offset = 0;
  for (;;) {
    const res = await axios.get(`${API_URL}/catalog/types`, { params: { limit: 100, offset } });
    for (const t of res.data.items as Array<{ id: number }>) out.add(t.id);
    offset += 100;
    if (offset >= Number(res.data.total)) break;
  }
  return out;
}

/** Множество slug всех стран. */
async function countrySlugs(): Promise<Set<string>> {
  const res = await axios.get(`${API_URL}/catalog/countries`);
  return new Set<string>((res.data as Array<{ slug: string }>).map((c) => c.slug));
}

// ── Спек ────────────────────────────────────────────────────────────

test.describe('задача 12: ЛК + админка', () => {
  // Два прогона импорта (dry-run ~2с + apply ~2с поллинга) — таймаут шире дефолтного.
  test.setTimeout(180_000);

  let chain: ChainIds;
  let userA: TestUser;
  let userB: TestUser;
  let photoIds: number[];
  let instanceId: number;

  test.beforeAll(async () => {
    chain = await createCatalogChain('main');
    userA = await createUser('a');
    userB = await createUser('b');
    photoIds = await insertPhotoFileIds(1, 'photo');
  });

  test.afterAll(async () => {
    // Экземпляры удалены тестом; фото-записи и юзеры — по собранному стейту.
    for (const key of insertedFileKeys) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    await cleanupCatalog(chain);
    if (createdUsers.length) {
      const ids = createdUsers.map((u) => u.id);
      // Порядок FK: сообщения/фидбек/экземпляры → activation → юзеры.
      await dbRun(
        `DELETE FROM "message" WHERE fromUserId IN (${ids.join(',')}) OR toUserId IN (${ids.join(',')})`,
      ).catch(() => {});
      await dbRun(`DELETE FROM feedback_message WHERE userId IN (${ids.join(',')})`).catch(() => {});
      await dbRun(
        `DELETE FROM instance_photo WHERE instanceId IN (SELECT id FROM collection_instance WHERE userId IN (${ids.join(',')}))`,
      ).catch(() => {});
      await dbRun(`DELETE FROM collection_instance WHERE userId IN (${ids.join(',')})`).catch(() => {});
      await dbRun(`DELETE FROM email_activation WHERE userId IN (${ids.join(',')})`).catch(() => {});
      await dbRun(`DELETE FROM "user" WHERE id IN (${ids.join(',')})`).catch(() => {});
    }
  });

  // ── ЛК: коллекция ─────────────────────────────────────────────────

  test('ЛК: создание экземпляра → статус → витрина обновляется → удаление', async () => {
    const number = `А111AA ${uniq.slice(-6)}`;
    // Создание (API задачи 05): тип из цепочки, фото — прямая file-запись.
    const create = await axios.post(
      `${API_URL}/collections/instances`,
      { plateTypeId: chain.typeId, number, status: 'in_collection', photoFileIds: photoIds },
      auth(userA),
    );
    expect(create.status).toBe(201);
    instanceId = create.data.id;

    // Список своей коллекции: экземпляр виден + обогащение типом (задача 12).
    const coll = await axios.get(`${API_URL}/collections`, { params: { userId: userA.id } });
    expect(coll.data.total).toBe(1);
    const item = coll.data.items.find((i: { id: number }) => i.id === instanceId);
    expect(item).toBeTruthy();
    expect(item.number).toBe(number);
    expect(item.type?.slug).toBe(chain.typeSlug);

    // Витрина типа: владелец появился.
    const showcase1 = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}`);
    expect(showcase1.data.showcase.ownersCount).toBeGreaterThanOrEqual(1);
    expect(showcase1.data.showcase.owners.map((o: { userId: number }) => o.userId)).toContain(userA.id);

    // Смена статуса in_collection → for_sale: владельцы уходят, цена в sale[].
    const patch = await axios.patch(
      `${API_URL}/collections/instances/${instanceId}`,
      { status: 'for_sale', priceRub: 5000 },
      auth(userA),
    );
    expect(patch.status).toBe(200);
    const showcase2 = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}`);
    expect(showcase2.data.showcase.sale).toHaveLength(1);
    expect(showcase2.data.showcase.sale[0].priceRub).toBe(5000);
    expect(showcase2.data.showcase.owners.map((o: { userId: number }) => o.userId)).not.toContain(userA.id);

    // Удаление → витрина пуста, коллекция пуста.
    const del = await axios.delete(`${API_URL}/collections/instances/${instanceId}`, auth(userA));
    expect(del.status).toBe(200);
    instanceId = 0;
    const coll2 = await axios.get(`${API_URL}/collections`, { params: { userId: userA.id } });
    expect(coll2.data.total).toBe(0);
    const showcase3 = await axios.get(`${API_URL}/catalog/types/${chain.typeSlug}`);
    expect(showcase3.data.showcase.ownersCount).toBe(0);
    expect(showcase3.data.showcase.sale).toHaveLength(0);
  });

  // ── ЛК: сообщения ─────────────────────────────────────────────────

  test('Сообщения: A→B, B видит unread, отвечает; thread читает входящие', async () => {
    const body = `e2e-me-admin ${uniq} A→B`;
    const send = await axios.post(`${API_URL}/messages`, { toUserId: userB.id, body }, auth(userA));
    expect(send.status).toBe(201);

    // B: счётчик непрочитанных растёт, сообщение во входящих.
    const unreadB1 = await axios.get(`${API_URL}/messages/unread-count`, auth(userB));
    expect(unreadB1.data.unread).toBeGreaterThanOrEqual(1);
    const incoming = await axios.get(`${API_URL}/messages/incoming`, { ...auth(userB), params: { limit: 50 } });
    expect(incoming.data.items.some((m: { body: string }) => m.body === body)).toBe(true);

    // Открытие thread помечает входящие прочитанными → unread B обнуляется
    // (relative: стало меньше прежнего; точный ноль — если до теста не было).
    const threadBefore = await axios.get(`${API_URL}/messages/thread/${userA.id}`, auth(userB));
    expect(threadBefore.status).toBe(200);
    const unreadB2 = await axios.get(`${API_URL}/messages/unread-count`, auth(userB));
    expect(unreadB2.data.unread).toBeLessThan(unreadB1.data.unread);

    // Ответ B → A: во «входящих» A появляется, в thread обе стороны.
    const reply = await axios.post(
      `${API_URL}/messages`,
      { toUserId: userA.id, body: `e2e-me-admin ${uniq} B→A ответ` },
      auth(userB),
    );
    expect(reply.status).toBe(201);
    const thread = await axios.get(`${API_URL}/messages/thread/${userA.id}`, auth(userB));
    const bodies = thread.data.items.map((m: { body: string }) => m.body);
    expect(bodies).toContain(body);
    expect(bodies).toContain(`e2e-me-admin ${uniq} B→A ответ`);
    const outgoingA = await axios.get(`${API_URL}/messages/outgoing`, { ...auth(userA), params: { limit: 50 } });
    expect(outgoingA.data.items.some((m: { body: string }) => m.body.includes('A→B'))).toBe(true);
  });

  // ── ЛК: профиль ───────────────────────────────────────────────────

  test('Профиль: PATCH about свой — ок, чужой — 403; аватар fileId сохраняется', async () => {
    const aboutText = `О себе ${uniq}`;
    const patch = await axios.patch(`${API_URL}/users/${userA.id}`, { about: aboutText }, auth(userA));
    expect(patch.status).toBe(200);

    const pub = await axios.get(`${API_URL}/users/${userA.id}`);
    expect(pub.data.about).toBe(aboutText);

    // Чужой PATCH → 403 (права внутри UsersService.update).
    const forbidden = await statusOf(
      axios.patch(`${API_URL}/users/${userA.id}`, { about: 'взлом' }, auth(userB)),
    );
    expect(forbidden).toBe(403);

    // Аватар: file-запись → PATCH avatarFileId → публичный профиль отдаёт id;
    // /files/:id/meta доступен владельцу (эндпоинт задачи 12).
    const [avatarFileId] = await insertPhotoFileIds(1, 'avatar');
    const patchAvatar = await axios.patch(
      `${API_URL}/users/${userA.id}`,
      { avatarFileId },
      auth(userA),
    );
    expect(patchAvatar.status).toBe(200);
    const pub2 = await axios.get(`${API_URL}/users/${userA.id}`);
    expect(pub2.data.avatarFileId).toBe(avatarFileId);
    const meta = await axios.get(`${API_URL}/files/${avatarFileId}/meta`, auth(userA));
    expect(meta.status).toBe(200);
    expect(meta.data.fileKey).toContain('e2e-ma-avatar');
  });

  // Файл С владельцем (не сирота userId=null): чужому → 403, владельцу → 200
  // (фикс дуальной проверки 12: сироты осознанно доступны всем аутентифицированным).
  test('Файлы: GET /files/:id/meta — чужой файл с владельцем → 403, владелец видит', async () => {
    const key = `uploads/e2e-ma-owned-${uniq}.png`;
    await dbRun(
      `INSERT INTO "file" ("fileKey", "contentType", "inStorage", "userId") VALUES (?, 'image/png', 1, ?)`,
      [key, userA.id],
    );
    insertedFileKeys.push(key);
    const rows = await dbAll<{ id: number }>('SELECT id FROM "file" WHERE "fileKey" = ?', [key]);
    const fileId = rows[0].id;

    const forbidden = await statusOf(axios.get(`${API_URL}/files/${fileId}/meta`, auth(userB)));
    expect(forbidden).toBe(403);
    const owner = await axios.get(`${API_URL}/files/${fileId}/meta`, auth(userA));
    expect(owner.status).toBe(200);
    expect(owner.data.fileKey).toBe(key);
  });

  // ── Админка: создание юзера (активация из письма) ────────────────

  // Задача 12: POST /users (admin, с email) → письмо активации в outbox →
  // логин до активации 403 → GET /auth/activate/<token> → логин 200.
  test('Админ-создание юзера: activation-письмо в outbox, до активации 403, после — вход', async () => {
    const login = `e2e-ma-act-${uniq}`;
    const email = `${login}@test.local`;
    const created = await axios.post(
      `${API_URL}/users`,
      { login, email, password: 'test1234', role: 'user' },
      await adminHeaders(),
    );
    expect([200, 201]).toContain(created.status);

    // Письмо ушло в outbox console-транспорта; токен активации — в ссылке /activate/<token>.
    const token = latestMailToken(email);
    if (token) {
      // До клика по ссылке emailVerified=false → логин запрещён (403, задача 07).
      // При EMAIL_VERIFICATION_REQUIRED=false юзер сразу verified — проверка 403 не применяется.
      expect(await statusOf(axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' }))).toBe(403);
      const act = await axios.get(`${API_URL}/auth/activate/${token}`, { validateStatus: () => true });
      expect(act.status).toBe(200);
    }

    // После активации вход работает.
    const ok = await axios.post(`${API_URL}/auth/login`, { login, password: 'test1234' });
    expect(ok.data.access_token).toBeTruthy();

    // Юзер на удаление в afterAll (порядок FK: activation → user).
    const rows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', [login]);
    if (rows[0]) createdUsers.push({ id: rows[0].id });
  });

  // ── Админка: запрет самоудаления (админ не может удалить свою учётку) ──

  test('Удаление: admin DELETE /users/<свой id> → 400, аккаунт жив; другого юзера удаляет', async () => {
    const adminRows = await dbAll<{ id: number }>('SELECT id FROM "user" WHERE login = ?', ['admin']);
    expect(adminRows.length, 'учётка admin в БД').toBeGreaterThan(0);
    const adminId = adminRows[0]!.id;

    // Самоудаление → 400 с сообщением про собственную учётку.
    const selfRes = await axios.delete(`${API_URL}/users/${adminId}`, {
      ...(await adminHeaders()),
      validateStatus: () => true,
    });
    expect(selfRes.status).toBe(400);
    expect(String((selfRes.data as { message?: string }).message)).toContain('собственную');

    // Юзер жив: админ-список содержит его id, вход по-прежнему работает.
    const list = await axios.get(`${API_URL}/users`, await adminHeaders());
    expect((list.data as Array<{ id: number }>).map((u) => u.id)).toContain(adminId);

    // Другого юзера админ удаляет нормально (после теста строки нет в БД;
    // afterAll-очистка по уже удалённому id — no-op).
    const u = await createUser('selfdel-other');
    const del = await axios.delete(`${API_URL}/users/${u.id}`, await adminHeaders());
    expect([200, 204]).toContain(del.status);
    expect(await dbAll('SELECT id FROM "user" WHERE id = ?', [u.id])).toHaveLength(0);
  });

  // ── Админка: сброс пароля юзера (фича «сброс пароля админом + принудительная смена») ──

  test('Сброс пароля админом: temp в outbox → старые токены 401 → вход с temp (mustChangePassword) → смена → вход новым', async () => {
    const login = `e2e-ma-reset-${uniq}`;
    const email = `${login}@test.local`;
    const u = await createUser('reset');

    // До сброса старый токен юзера работает.
    expect((await axios.get(`${API_URL}/auth/me`, auth(u))).status).toBe(200);

    // Не-админу сброс закрыт (403), анониму — 401.
    expect(
      await statusOf(axios.post(`${API_URL}/users/${u.id}/reset-password`, {}, auth(u))),
    ).toBe(403);
    expect(await statusOf(axios.post(`${API_URL}/users/${u.id}/reset-password`, {}))).toBe(401);

    // Админ сбрасывает пароль — БЕЗ тела: временный пароль генерит и шлёт сам backend.
    const reset = await axios.post(
      `${API_URL}/users/${u.id}/reset-password`,
      {},
      await adminHeaders(),
    );
    expect([200, 201]).toContain(reset.status);

    // Старый JWT юзера невалиден (tokenVersion++ — все сессии сброшены).
    expect(await statusOf(axios.get(`${API_URL}/auth/me`, auth(u)))).toBe(401);

    // Письмо сброса во outbox console-транспорта: временный пароль из текста.
    let files: string[] = [];
    try {
      files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
    } catch {
      throw new Error(`Outbox не найден: ${OUTBOX_DIR}`);
    }
    interface ResetMail { sentAt: string; to: string; text: string; html: string }
    const mails: ResetMail[] = [];
    for (const f of files) {
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as ResetMail;
        if (rec.to === email && rec.text.includes('Временный пароль:')) mails.push(rec);
      } catch {
        // чужие/битые файлы пропускаем
      }
    }
    expect(mails.length, `письмо сброса для ${email}`).toBeGreaterThan(0);
    mails.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1));
    const m = mails[0].text.match(/Временный пароль:\s*([A-Za-z0-9]{12})/);
    expect(m, 'временный пароль в тексте письма').not.toBeNull();
    const tempPassword = m![1];

    // Вход с временным паролем → 200 + флаг mustChangePassword.
    const loginTemp = await axios.post(`${API_URL}/auth/login`, { login, password: tempPassword });
    expect(loginTemp.status).toBe(200);
    expect(loginTemp.data.mustChangePassword).toBe(true);
    const tempToken = loginTemp.data.access_token as string;

    // Принудительная смена: текущий (=временный) + новый (PATCH /auth/password — эндпоинт каркаса).
    const changed = await axios.patch(
      `${API_URL}/auth/password`,
      { currentPassword: tempPassword, newPassword: 'newpass1234' },
      { headers: { Authorization: `Bearer ${tempToken}` } },
    );
    expect(changed.status).toBe(200);

    // Токен после смены тоже отозван (при mustChangePassword tokenVersion++ — юзер логинится заново).
    expect(
      await statusOf(
        axios.get(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${tempToken}` } }),
      ),
    ).toBe(401);

    // Вход новым паролем → 200, флага нет.
    const loginNew = await axios.post(`${API_URL}/auth/login`, { login, password: 'newpass1234' });
    expect(loginNew.status).toBe(200);
    expect(loginNew.data.mustChangePassword).toBeFalsy();
    expect(loginNew.data.access_token).toBeTruthy();
  });

  // ── Админка: импорт (fixture) ─────────────────────────────────────

  test('Админ: dry-run и apply джобы по fixture-источнику, отчёт', async () => {
    const h = await adminHeaders();
    const fixtureUrl = `file://${process.cwd()}/apps/backend/test/fixtures/wlp-sample.html`;

    // Базовая линия, устойчивая к остаткам прошлых прогонов (страна фикстуры
    // могла остаться как 'russia' или с суффиксом 'russia-2' при занятом slug):
    // глобальный набор стран + total типов каталога.
    const countriesBefore = await countrySlugs();
    const typesBefore = await allTypeIdSet();
    const totalBefore = await totalTypesCount();
    let sourceId: number | undefined;

    try {
      const src = await axios.post(
        `${API_URL}/import/sources`,
        { name: `E2E me-admin ${uniq}`, url: fixtureUrl, adapter: 'fixture', enabled: true },
        h,
      );
      expect([200, 201]).toContain(src.status);
      sourceId = src.data.id;

      // «Проверить ресурс» = dry_run: 202 → done, отчёт без записи в каталог.
      const dry = await axios.post(`${API_URL}/import/jobs`, { source_id: sourceId, mode: 'dry_run' }, h);
      expect(dry.status).toBe(202);
      const dryDone = await waitJobFinished(dry.data.id);
      expect(dryDone.status).toBe('done');
      const dryStats = dryDone.statsJsonb ?? {};
      expect(Number(dryStats.pagesFetched)).toBeGreaterThanOrEqual(1);
      expect(dryStats.errors).toEqual([]);
      // Dry-run ничего не записал: ни новых стран, ни роста числа типов.
      const countriesAfterDry = await countrySlugs();
      expect([...countriesAfterDry].filter((s) => !countriesBefore.has(s))).toEqual([]);
      expect(await totalTypesCount()).toBe(totalBefore);

      // «Импортировать» = apply: упsert без дублей — каталог вырос ровно на created.
      const apply = await axios.post(`${API_URL}/import/jobs`, { source_id: sourceId, mode: 'apply' }, h);
      expect(apply.status).toBe(202);
      const applyDone = await waitJobFinished(apply.data.id);
      expect(applyDone.status).toBe('done');
      const applyStats = applyDone.statsJsonb ?? {};
      expect(applyStats.errors).toEqual([]);
      expect(Number(applyStats.pagesFetched)).toBeGreaterThanOrEqual(1);
      const created = Number(applyStats.created ?? 0);
      const updated = Number(applyStats.updated ?? 0);
      const unchanged = Number(applyStats.unchanged ?? 0);
      const typesTotal = Number(applyStats.typesTotal ?? 0);
      // Полнота отчёта: каждая запись попала ровно в одну корзину.
      expect(created + updated + unchanged).toBe(typesTotal);
      // Upsert-семантика: набор вырос ровно на created (без дублей поверх существующих).
      expect(await totalTypesCount()).toBe(totalBefore + created);

      // Записи появились: новые страны (если создавались) содержат типы;
      // если всё уже существовало (остатки прошлого прогона) — записи прошли
      // через unchanged/updated (идемпотентность, как AC-11 задачи 04).
      const countriesAfterApply = await countrySlugs();
      const newSlugs = [...countriesAfterApply].filter((s) => !countriesBefore.has(s));
      if (created > 0) {
        // Типы могли создаться и под уже существующей страной (слот занят,
        // upsert по sourceRef) — проверяем дельту id, а не только новые страны.
        const typesAfter = await allTypeIdSet();
        const delta = [...typesAfter].filter((id) => !typesBefore.has(id));
        expect(delta.length).toBe(created);
        if (newSlugs.length) {
          for (const slug of newSlugs) {
            const t = await axios.get(`${API_URL}/catalog/types`, { params: { country: slug, limit: 1 } });
            expect(Number(t.data.total)).toBeGreaterThanOrEqual(1);
          }
        }
      } else {
        expect(updated + unchanged).toBeGreaterThanOrEqual(1);
      }
    } finally {
      // Очистка каталога: Дельта-подход — все типы, созданные этим прогоном
      // (независимо от того, под новую или существующую страну), затем новые
      // страны с их периодами. Остатки прошлых прогонов не трогаем.
      try {
        const typesAfter = await allTypeIdSet();
        for (const id of [...typesAfter].filter((x) => !typesBefore.has(x))) {
          await axios.delete(`${API_URL}/catalog/types/${id}`, h).catch(() => {});
        }
        for (const slug of [...(await countrySlugs())].filter((s) => !countriesBefore.has(s))) {
          const detail = await axios
            .get(`${API_URL}/catalog/countries/${encodeURIComponent(slug)}`, h)
            .catch(() => null);
          if (!detail) continue;
          for (const p of (detail.data.periods ?? []) as Array<{ id: number }>) {
            await axios.delete(`${API_URL}/catalog/periods/${p.id}`, h).catch(() => {});
          }
          await axios.delete(`${API_URL}/catalog/countries/${detail.data.country.id}`, h).catch(() => {});
        }
      } catch {
        // каталог недоступен — очистка пропущена
      }
      if (sourceId) {
        // На источнике висят джобы этого прогона (FK без каскада) — DELETE может
        // быть отклонён; чистим максимум (как в import-idempotent.spec.ts).
        await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
      }
    }
  });

  // ── Админка: фидбек ───────────────────────────────────────────────

  test('Фидбек: юзер отправляет → admin видит в списке → отмечает done', async () => {
    const body = `e2e-me-admin feedback ${uniq}`;
    const post = await axios.post(`${API_URL}/feedback`, { body }, auth(userA));
    expect([200, 201]).toContain(post.status);

    // Admin-список (алиас /api/admin/feedback): обращение находится, status=new.
    const list = await axios.get(`${API_URL}/admin/feedback`, { ...(await adminHeaders()), params: { limit: 50 } });
    const found = list.data.items.find((f: { body: string }) => f.body === body);
    expect(found).toBeTruthy();
    expect(found.status).toBe('new');

    // PATCH done → идемпотентно видно в списке.
    const done = await axios.patch(`${API_URL}/admin/feedback/${found.id}`, { status: 'done' }, await adminHeaders());
    expect(done.status).toBe(200);
    const list2 = await axios.get(`${API_URL}/admin/feedback`, { ...(await adminHeaders()), params: { limit: 50 } });
    const found2 = list2.data.items.find((f: { id: number }) => f.id === found.id);
    expect(found2?.status).toBe('done');
  });

  // ── Админка: валюты ───────────────────────────────────────────────

  test('Валюты: PUT ручной курс+margin → /rates/current пересчитался; restore', async () => {
    const h = await adminHeaders();
    const prev = (await axios.get(`${API_URL}/admin/settings/rates`, h)).data;

    try {
      const put = await axios.put(
        `${API_URL}/admin/settings/rates`,
        { rateUsdManual: 90, rateMarginPercent: 15 },
        h,
      );
      expect(put.status).toBe(200);
      // Эффективный = ceil2(90 × 1.15) = 103.5 (roundUp2 — архитектура §5.3).
      const current = await axios.get(`${API_URL}/rates/current`);
      expect(current.data.marginPercent).toBe(15);
      expect(Number(current.data.usd)).toBe(103.5);
    } finally {
      // Восстановление настроек (иначе следующий прогон/sale-price-conversion
      // увидит чужие значения курсов).
      await axios
        .put(
          `${API_URL}/admin/settings/rates`,
          {
            rateUsdManual: prev.rateUsdManual ?? null,
            rateEurManual: prev.rateEurManual ?? null,
            rateMarginPercent: prev.rateMarginPercent ?? 10,
          },
          h,
        )
        .catch(() => {});
    }
  });

  // ── Админка: аудит ────────────────────────────────────────────────

  test('Аудит: bulk_set_rarity виден (кто/что/когда) после bulk-редкости', async () => {
    const h = await adminHeaders();
    // Bulk-редкость по типу цепочки (задача 20 API; UI-покрытие — в bulk-rarity.spec).
    const bulk = await axios.post(
      `${API_URL}/catalog/types/rarity/bulk`,
      { items: [{ id: chain.typeId, rarity: 7 }], override: true },
      h,
    );
    // Nest по умолчанию отдаёт 201 на POST; принимаем и 200.
    expect([200, 201]).toContain(bulk.status);
    expect(bulk.data.updated).toBe(1);

    // GET /api/audit (новый эндпоинт задачи 12): запись есть, actorLogin/createdAt
    // заполнены. У bulk-аудита entityId=NULL (одна запись на батч), id типов —
    // в detailsJsonb.items (architecture §5.7).
    const audit = await axios.get(`${API_URL}/audit`, { ...h, params: { limit: 50 } });
    expect(audit.status).toBe(200);
    const entry = audit.data.items.find(
      (a: {
        action: string;
        entityId: number | null;
        detailsJsonb: { items?: Array<{ id: number }> } | null;
      }) =>
        a.action === 'bulk_set_rarity' &&
        (a.entityId === chain.typeId ||
          Boolean(a.detailsJsonb?.items?.some((it) => it.id === chain.typeId))),
    );
    expect(entry).toBeTruthy();
    expect(typeof entry.actorId).toBe('number');
    expect(entry.actorLogin).toBeTruthy();
    expect(entry.createdAt).toBeTruthy();
    expect(entry.detailsJsonb).toBeTruthy();

    // Не-админу endpoint закрыт (403), анониму — 401.
    expect(await statusOf(axios.get(`${API_URL}/audit`, auth(userA)))).toBe(403);
    expect(await statusOf(axios.get(`${API_URL}/audit`))).toBe(401);
  });

  // ── Админка: переводы ─────────────────────────────────────────────

  test('Переводы: PUT manual en → GET /i18n/content отдаёт', async () => {
    const h = await adminHeaders();
    const value = `Testland Manual ${uniq}`;
    const put = await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'country', entityId: chain.countryId, field: 'name', value },
      h,
    );
    expect([200, 201]).toContain(put.status);

    const got = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(chain.countryId) },
    });
    expect(got.data.translations[`country:${chain.countryId}:name`]).toBe(value);

    // Повторная ручная правка перезаписывает предыдущую (architecture §5.4).
    const value2 = `Testland Manual 2 ${uniq}`;
    await axios.put(
      `${API_URL}/i18n/content`,
      { entity: 'country', entityId: chain.countryId, field: 'name', value: value2 },
      h,
    );
    const got2 = await axios.get(`${API_URL}/i18n/content`, {
      params: { entity: 'country', lang: 'en', ids: String(chain.countryId) },
    });
    expect(got2.data.translations[`country:${chain.countryId}:name`]).toBe(value2);
  });

  // ── Публичные категории (решение оркестратора задачи 12) ──────────

  test('Публичный GET /api/catalog/categories — id/slug/nameRu/nameEn без токена', async () => {
    const res = await axios.get(`${API_URL}/catalog/categories`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data)).toBe(true);
    expect(res.data.length).toBeGreaterThanOrEqual(4); // системные категории seed
    const civil = res.data.find((c: { slug: string }) => c.slug === 'civil');
    expect(civil).toBeTruthy();
    expect(civil.id).toBeGreaterThan(0);
    expect(typeof civil.nameRu).toBe('string');
    expect(typeof civil.nameEn).toBe('string');
    // Мутации остаются admin-only.
    expect(
      await statusOf(axios.post(`${API_URL}/catalog/categories`, { nameRu: 'x' })),
    ).toBe(401);
  });

  test('Админ: GET /catalog/types/:slug/photos — эталон БД + URL манифеста (задача A4)', async () => {
    const local = await createCatalogChain('photos');
    try {
      const h = await adminHeaders();
      const url = (slug: string) => `${API_URL}/catalog/types/${encodeURIComponent(slug)}/photos`;

      // Новый тип без эталона и sourceRef — пустой, но валидный ответ.
      const empty = await axios.get(url(local.typeSlug!), h);
      expect(empty.status).toBe(200);
      expect(empty.data.referenceUrl).toBeNull();
      expect(empty.data.manifestPhotoUrl).toBeNull();

      // Доступ: анонимус → 401, неизвестный slug → 404.
      expect(await statusOf(axios.get(url(local.typeSlug!)))).toBe(401);
      expect(await statusOf(axios.get(url(`nope-${uniq}`), h))).toBe(404);

      // sourceRef из манифеста → manifestPhotoUrl (только реальный URL из файла).
      let entries: Array<{ typeRef: string; photoUrl: string }> = [];
      try {
        const manifest = JSON.parse(fs.readFileSync(PHOTO_MANIFEST_PATH, 'utf8'));
        entries = Array.isArray(manifest.entries) ? manifest.entries : [];
      } catch {
        /* нет манифеста в среде — проверяем только ветку null */
      }
      if (entries.length) {
        const entry = entries[0];
        await axios.patch(`${API_URL}/catalog/types/${local.typeId}`, { sourceRef: entry.typeRef }, h);
        const matched = await axios.get(url(local.typeSlug!), h);
        expect(matched.data.sourceRef).toBe(entry.typeRef);
        expect(matched.data.manifestPhotoUrl).toBe(entry.photoUrl);
      }

      // Эталон: file-запись + PATCH referenceFileId → referenceUrl на публичный стрим.
      const [fileId] = await insertPhotoFileIds(1, 'photos-ref');
      await axios.patch(`${API_URL}/catalog/types/${local.typeId}`, { referenceFileId: fileId }, h);
      const withRef = await axios.get(url(local.typeSlug!), h);
      expect(withRef.data.referenceFileId).toBe(fileId);
      expect(withRef.data.referenceUrl).toBe(`/api/catalog/types/${encodeURIComponent(local.typeSlug!)}/reference`);
    } finally {
      await cleanupCatalog(local);
    }
  });

  // ── SSR-стиль ─────────────────────────────────────────────────────

  test('SSR: /me/** и /admin/** без cookie → /login; с cookie → 200', async () => {
    // Без авторизации — редирект на /login (middleware auth, SSR).
    const guest = await axios.get(`${BASE_URL}/me/collection`, {
      maxRedirects: 0,
      validateStatus: () => true,
    });
    expect(guest.status).toBe(302);
    expect(String(guest.headers.location)).toContain('/login');

    const guestAdmin = await axios.get(`${BASE_URL}/admin/catalog`, {
      maxRedirects: 0,
      validateStatus: () => true,
    });
    expect(guestAdmin.status).toBe(302);

    // Cookie admin'а (auth_token httpOnly из set-cookie логина) → 200 + контент.
    const loginRes = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'admin', password: 'admin123' }),
    });
    const jar = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    expect(jar).toContain('auth_token');

    const mePage = await axios.get(`${BASE_URL}/me/collection`, {
      headers: { Cookie: jar },
      validateStatus: () => true,
    });
    expect(mePage.status).toBe(200);
    expect(mePage.data).toContain('Моя коллекция');

    const adminPage = await axios.get(`${BASE_URL}/admin/catalog`, {
      headers: { Cookie: jar },
      validateStatus: () => true,
    });
    expect(adminPage.status).toBe(200);
    expect(adminPage.data).toContain('Каталог');
  });

  // Гейтинг админ-панели по роли (фикс: юзер не должен видеть /admin):
  // SSR /admin под cookie юзера (role=user) → 302 на главную (панель не
  // рендерится), под cookie админа → 200 + контент панели.
  test('гейтинг по роли: юзер → /admin → редирект на /; admin → 200', async () => {
    const u = await createUser('gate');
    const userLogin = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: u.login, password: 'test1234' }),
    });
    const userJar = (userLogin.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(';')[0])
      .join('; ');
    expect(userJar).toContain('auth_token');

    // Юзер (role=user) на /admin: сессия жива (не /login), но панель не видна —
    // middleware admin редиректит на главную.
    const userAdmin = await axios.get(`${BASE_URL}/admin`, {
      headers: { Cookie: userJar },
      maxRedirects: 0,
      validateStatus: () => true,
    });
    expect(userAdmin.status).toBe(302);
    const loc = String(userAdmin.headers.location);
    expect(loc).not.toContain('/login');
    expect(loc).not.toContain('/admin');

    // Переход по редиректу — главная, без контента админ-панели.
    const home = await axios.get(`${BASE_URL}${loc.startsWith('/') ? loc : `/${loc}`}`, {
      headers: { Cookie: userJar },
      validateStatus: () => true,
    });
    expect(home.status).toBe(200);
    expect(home.data).not.toContain('Пользователи');

    // Админ — видит панель как раньше.
    const adminLogin = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'admin', password: 'admin123' }),
    });
    const adminJar = (adminLogin.headers.getSetCookie?.() ?? [])
      .map((c) => c.split(';')[0])
      .join('; ');
    const adminPage = await axios.get(`${BASE_URL}/admin`, {
      headers: { Cookie: adminJar },
      validateStatus: () => true,
    });
    expect(adminPage.status).toBe(200);
    expect(adminPage.data).toContain('Пользователи');
  });
});