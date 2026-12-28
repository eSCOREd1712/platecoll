import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Задача 08 (обратная связь): POST /api/feedback (авторизованный
// юзер, тело ≤4000) → запись в БД (status='new') + дубль письмом админу
// (console-транспорт mailer: JSON в apps/backend/data/outbox — как активация
// задачи 07); admin: GET /api/feedback и алиас GET /api/admin/feedback
// (architecture §4), PATCH /api/feedback/:id {status:'done'} — идемпотентно,
// мутация в audit_log. Права: аноним → 401 (POST и GET); обычный юзер → 403
// на GET/PATCH (AdminGuard). Лимит: тело >4000 → 400 (DTO @MaxLength + бэстоп
// сервиса). Backend: :3001, THROTTLE_DISABLED=true (лимит 5/мин в e2e не мешает;
// даже с троттлером прогон укладывается — 2 POST от юзера за минуту).
//
// Получатель письма админа resolveAdminEmail (feedback.service): env ADMIN_EMAIL
// (приоритет) → первый admin-пользователь. В dev-среде admin-юзер может не иметь
// email и ADMIN_EMAIL может быть не виден процессу теста — тогда сервис письмо
// НЕ отправляет (emailedAt=null): проверка outbox в этом случае честно скипается
// (test.skip с причиной), остальные AC-asserты выполняются.
//
// Юзер регистрируется через публичный API (поток задачи 07: register → письмо
// активации в outbox → activate → login JWT), как в auth-register.spec.ts.
// DELETE API для feedback нет — cleanup прямым SQL в dev-БД.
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
const uniq = `e2e-fb${Date.now()}`;
const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;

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

// Зарегистрированные этим прогоном юзеры (для cleanup в afterAll).
const registered: Array<{ id: number; email: string }> = [];
let seq = 0;

/** Зарегистрировать юзера через публичный API (поток задачи 07: register → activate → login). */
async function registerUser(tag: string): Promise<{ token: string; id: number }> {
  const email = `e2e-fb-${tag}-${uniq}-${seq++}@test.local`;
  const res = await axios.post(
    `${API_URL}/auth/register`,
    { email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(res.status, `register ${tag}`).toBe(201);
  const id = (res.data as { user: { id: number } }).user.id;
  registered.push({ id, email });
  // Активация: токен из письма в outbox (задача 07); письма нет при
  // EMAIL_VERIFICATION_REQUIRED=false — юзер уже verified (задача A2).
  const actToken = latestMailToken(email);
  if (actToken) {
    const act = await axios.get(`${API_URL}/auth/activate/${actToken}`, { validateStatus: () => true });
    expect(act.status, `activate ${tag}`).toBe(200);
  }
  const login = await axios.post(`${API_URL}/auth/login`, { login: email, password: PASSWORD });
  return { token: login.data.access_token, id };
}

const auth = (u: { token: string }) => ({ headers: { Authorization: `Bearer ${u.token}` } });

interface Mail { sentAt: string; to: string; subject: string; text: string; html: string }

/** Письмо фидбека в outbox по уникальному телу (text === body). */
function findFeedbackMail(body: string): Mail | undefined {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return undefined;
  }
  let best: Mail | undefined;
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as Mail;
      if (rec.text === body) {
        if (!best || best.sentAt < rec.sentAt) best = rec;
      }
    } catch {
      // чужие/битые файлы пропускаем
    }
  }
  return best;
}

/**
 * Вероятные получатели письма админа — та же логика, что FeedbackService
 * resolveAdminEmail: env ADMIN_EMAIL (приоритет) → первый admin-пользователь.
 * Пустой набор = получатель не разрешается → сервис письмо не отправляет
 * (emailedAt=null). Точный адрес в outbox сверяется только по DB-кандидату:
 * ADMIN_EMAIL бэкенда процессу теста не виден, а он имеет приоритет — жёсткий
 * ассерт на адрес дал бы ложный fail при override-конфиге.
 */
async function plausibleAdminRecipients(): Promise<string[]> {
  const out: string[] = [];
  const fromEnv = (process.env.ADMIN_EMAIL || '').trim();
  if (fromEnv) out.push(fromEnv);
  const rows = await dbAll<{ email: string | null }>(
    'SELECT email FROM "user" WHERE role = ? ORDER BY id ASC LIMIT 1',
    ['admin'],
  );
  if (rows[0]?.email) out.push(rows[0].email);
  return out;
}

// Записи feedback этого прогона — cleanup в afterAll.
const feedbackIds: number[] = [];

// ──Спек ────────────────────────────────────────────────────────────

test.describe('feedback: обращения пользователей (задача 08)', () => {
  let user: { token: string; id: number };

  test.beforeAll(async () => {
    user = await registerUser('fb');
  });

  test.afterAll(async () => {
    // Cleanup: записи feedback — прямым SQL (DELETE API нет);
    // юзер — admin DELETE /users/:id, при недоступности API — SQL
    // (как в auth-register.spec.ts). audit_log не чистим (append-only by design).
    if (feedbackIds.length) {
      await dbRun(`DELETE FROM feedback_message WHERE id IN (${feedbackIds.join(',')})`).catch(() => {});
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
      const ids = registered.map((u) => u.id);
      await dbRun(`DELETE FROM email_activation WHERE userId IN (${ids.join(',')})`).catch(() => {});
      await dbRun(`DELETE FROM "user" WHERE id IN (${ids.join(',')})`).catch(() => {});
    }
  });

  test('AC1: POST /api/feedback → 201, status=new; дубль письмом админу в outbox', async () => {
    const body = `e2e ${uniq} feedback body`;
    const res = await axios.post(
      `${API_URL}/feedback`,
      { body },
      { ...auth(user), validateStatus: () => true },
    );
    expect([200, 201]).toContain(res.status);
    const rec = res.data as {
      id: number;
      userId: number;
      body: string;
      status: string;
      emailedAt: string | null;
    };
    expect(rec.id).toBeGreaterThan(0);
    feedbackIds.push(rec.id);
    expect(rec.userId).toBe(user.id);
    expect(rec.body).toBe(body);
    expect(rec.status).toBe('new');

    // Дубль письма админу (console-транспорт → outbox).
    const mail = findFeedbackMail(body);
    const plausible = await plausibleAdminRecipients();
    if (mail) {
      expect(mail.to, 'получатель письма админу').toBeTruthy();
      expect(mail.subject).toBe(`PlateColl: обратная связь от пользователя #${rec.id}`);
      expect(rec.emailedAt ?? null).not.toBeNull(); // сервис отмечает emailedAt после отправки
      // Точный адрес не ассертим: ADMIN_EMAIL бэкенда процессу теста не виден, а он
      // имеет приоритет над email admin-юзера — жёсткая сверка дала бы ложный fail
      // при override-конфиге. Факт отправки подтверждают subject+text+emailedAt.
    } else if (rec.emailedAt ?? null) {
      throw new Error(
        `Feedback #${rec.id}: emailedAt установлен, но письма в outbox нет (транспорт не console?)`,
      );
    } else if (plausible.length === 0) {
      // ADMIN_EMAIL не виден процессу теста и у admin-юзера нет email →
      // resolveAdminEmail → null, сервис письмо не отправляет (logged warn).
      // AC «дубль на email админа» в этом окружении не проверяем — честный skip;
      // остальные AC этого теста (запись, status=new) уже проверены выше.
      test.skip(
        true,
        'получатель письма админа не разрешается (нет ADMIN_EMAIL, у admin нет email) — письмо в outbox не проверяемо',
      );
    } else {
      throw new Error(
        `Feedback #${rec.id}: ожидалось письмо на ${plausible.join(', ')}, но в outbox его нет`,
      );
    }
  });

  test('AC2: admin видит запись в GET /api/feedback и /api/admin/feedback; юзер → 403', async () => {
    const admin = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const id = feedbackIds[0];
    expect(id, 'запись из AC1').toBeGreaterThan(0);

    const g1 = await axios.get(`${API_URL}/feedback`, admin);
    expect(g1.status).toBe(200);
    expect((g1.data.items as Array<{ id: number }>).some((i) => i.id === id)).toBe(true);

    // Алиас из architecture §4.
    const g2 = await axios.get(`${API_URL}/admin/feedback`, admin);
    expect(g2.status).toBe(200);
    expect((g2.data.items as Array<{ id: number }>).some((i) => i.id === id)).toBe(true);

    // Обычный юзер — AdminGuard → 403.
    expect(
      await statusOf(axios.get(`${API_URL}/feedback`, { ...auth(user), validateStatus: () => true })),
    ).toBe(403);
  });

  test('AC3: admin PATCH status=done → 200 (идемпотентно); юзер → 403; плохой статус → 400; нет записи → 404', async () => {
    const admin = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const id = feedbackIds[0];

    const p1 = await axios.patch(`${API_URL}/feedback/${id}`, { status: 'done' }, admin);
    expect(p1.status).toBe(200);
    expect((p1.data as { status: string }).status).toBe('done');
    // Идемпотентно: повтор → 200, статус остаётся done (audit не дублируется).
    const p2 = await axios.patch(`${API_URL}/feedback/${id}`, { status: 'done' }, admin);
    expect(p2.status).toBe(200);
    expect((p2.data as { status: string }).status).toBe('done');

    // Юзер — AdminGuard → 403.
    expect(
      await statusOf(
        axios.patch(
          `${API_URL}/feedback/${id}`,
          { status: 'done' },
          { ...auth(user), validateStatus: () => true },
        ),
      ),
    ).toBe(403);
    // Статус вне набора → 400 (DTO @IsIn(['done'])).
    expect(
      await statusOf(
        axios.patch(
          `${API_URL}/feedback/${id}`,
          { status: 'new' },
          { ...admin, validateStatus: () => true },
        ),
      ),
    ).toBe(400);
    // Несуществующая запись → 404.
    expect(
      await statusOf(
        axios.patch(
          `${API_URL}/feedback/999999999`,
          { status: 'done' },
          { ...admin, validateStatus: () => true },
        ),
      ),
    ).toBe(404);
  });

  test('Права: аноним → 401 (POST и GET)', async () => {
    expect(
      await statusOf(axios.post(`${API_URL}/feedback`, { body: 'anon' }, { validateStatus: () => true })),
    ).toBe(401);
    expect(
      await statusOf(axios.get(`${API_URL}/feedback`, { validateStatus: () => true })),
    ).toBe(401);
  });

  test('Лимиты: тело 4001 символ → 400', async () => {
    const res = await axios.post(
      `${API_URL}/feedback`,
      { body: 'x'.repeat(4001) },
      { ...auth(user), validateStatus: () => true },
    );
    expect(res.status).toBe(400);
  });
});