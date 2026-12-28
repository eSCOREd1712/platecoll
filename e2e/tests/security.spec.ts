import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

// API-стиль. Гейты безопасности задачи 19 (§6 + app-находки аудита 2026-12-27):
// - security-заголовки на /api/health: CSP (frame-ancestors/object-src 'none',
//   base-uri 'none', form-action 'self'), nosniff, Referrer-Policy, X-Frame-Options,
//   HSTS (helmet по умолчанию), Permissions-Policy минимум; X-Powered-By скрыт;
// - невалидный JWT → 401; анонимный feedback → 401;
// - upload >10MB → 400 (multer LIMIT_FILE_SIZE); неверный MIME → 400
//   (whitelist jpeg/jpg/png/webp — как PHOTO_MIME_TYPES задачи 03);
// - presigned-upload: без contentType → 400, text/html → 400, size >10MB → 400
//   (фикс дуальной проверки: обход MIME-whitelist через presign закрыт);
// - чужой DELETE /api/files и update-meta → 403 (только владелец/admin);
//   неизвестный fileKey → 404.
// Подмена from в сообщениях уже покрыта в messages.spec — здесь НЕ дублируется.
// Владение проверяется на строках, вставленных напрямую в dev-SQLite (приём
// collections.spec.ts): успешная выгрузка в S3 требует настроенного бакета,
// которого e2e-окружение не гарантирует; позитивные пути (владелец удаляет
// свой файл) покрыты unit-тестом task19-security.spec с мок-сервисом S3.
// Троттлер в e2e-окружении выключен (THROTTLE_DISABLED=true). Backend: :3001.
//
// Токен активации достаётся из outbox (console-транспорт mailer), как в
// auth-register.spec.ts.
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3') as typeof import('sqlite3');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(process.cwd(), process.env.DB_SQLITE_PATH)
  : path.resolve(process.cwd(), 'apps/backend/data/database.sqlite');
const OUTBOX_DIR = process.env.MAIL_OUTBOX_DIR
  ? path.resolve(process.cwd(), process.env.MAIL_OUTBOX_DIR)
  : path.resolve(process.cwd(), 'apps/backend/data/outbox');

const PASSWORD = 'e2e-Test-Passw0rd'; // RegisterDto: минимум 8 символов
const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;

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

function dbAll(sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH);
    db.all(sql, params, (err, rows) => {
      db.close();
      err ? reject(err) : resolve(rows as Array<Record<string, unknown>>);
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

/** Самый свежий активационный токен для email из outbox. */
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

const registered: Array<{ id: number; email: string }> = [];
const insertedFiles: string[] = [];
let seq = 0;

/** Регистрация + активация + вход → {id, email, token} (JWT обычного юзера). */
async function registerAndLogin(tag: string): Promise<{ id: number; email: string; token: string }> {
  const email = `e2e-sec-${tag}-${Date.now()}-${seq++}@test.local`;
  const reg = await axios.post(
    `${API_URL}/auth/register`,
    { email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(reg.status, `register ${tag}`).toBe(201);
  const id = (reg.data as { user: { id: number } }).user.id;
  registered.push({ id, email });

  const actToken = latestMailToken(email);
  if (actToken) {
    const act = await axios.get(`${API_URL}/auth/activate/${actToken}`, {
      validateStatus: () => true,
    });
    expect(act.status, `activate ${tag}`).toBe(200);
  } // else: EMAIL_VERIFICATION_REQUIRED=false — юзер уже verified (задача A2)

  const login = await axios.post(
    `${API_URL}/auth/login`,
    { login: email, password: PASSWORD },
    { validateStatus: () => true },
  );
  expect(login.status, `login ${tag}`).toBe(200);
  return { id, email, token: login.data.access_token as string };
}

const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

/** Multipart-загрузка через fetch (FormData/Blob — нативно в node ≥18). */
async function uploadFile(
  token: string,
  buf: Buffer,
  mimetype: string,
  filename: string,
): Promise<number> {
  const fd = new FormData();
  // Uint8Array вместо Buffer — BlobPart-совместимо и по типам, и в рантайме.
  fd.append('file', new Blob([new Uint8Array(buf)], { type: mimetype }), filename);
  const res = await fetch(`${API_URL}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: fd,
  });
  return res.status;
}

// ──Спек ────────────────────────────────────────────────────────────

test.describe('security (задача 19): заголовки, лимиты, владение файлами', () => {
  test.afterAll(async () => {
    // Cleanup: строки file → SQL; токены активации → SQL; юзеры → admin
    // DELETE /users/:id (есть в UsersController), при недоступности API — SQL.
    for (const key of insertedFiles) {
      await dbRun('DELETE FROM "file" WHERE "fileKey" = ?', [key]).catch(() => {});
    }
    try {
      const h = bearer(await adminToken());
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

  test('Заголовки на /api/health: CSP/nosniff/Referrer-Policy/XFO, нет X-Powered-By', async () => {
    const res = await axios.get(`${API_URL}/health`, { validateStatus: () => true });
    expect(res.status).toBe(200);
    const h = res.headers as Record<string, string>;
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    const csp = h['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    // Фикс дуальной проверки task19: base-uri 'none', form-action 'self'.
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'self'");
    // X-Frame-Options: DENY (helmet) или frame-ancestors в CSP — по AC достаточно
    // одного, но стоят оба; проверяем, что заголовок присутствует и значение валидно.
    expect(h['x-frame-options'] ?? '').toMatch(/^(DENY|SAMEORIGIN)$/i);
    expect(h['x-powered-by']).toBeUndefined();
    // Задача 19 §7: HSTS ставит helmet по умолчанию (на http браузеры игнорируют,
    // но заголовок должен присутствовать; на проде дублируется edge nginx).
    expect(h['strict-transport-security']).toBeTruthy();
    // Задача 19 §2 (фикс): Permissions-Policy минимум — камера/микрофон/геолокация запрещены.
    const pp = h['permissions-policy'] ?? '';
    expect(pp).toContain('camera=()');
    expect(pp).toContain('microphone=()');
    expect(pp).toContain('geolocation=()');
  });

  test('Невалидный JWT → 401 (/api/files и /api/auth/me)', async () => {
    const h = bearer('header.payload.podpis-nested-vernyy');
    for (const p of ['/files', '/auth/me']) {
      const res = await axios.get(`${API_URL}${p}`, { ...h, validateStatus: () => true });
      expect(res.status, p).toBe(401);
    }
  });

  test('Анонимный feedback → 401', async () => {
    const res = await axios.post(
      `${API_URL}/feedback`,
      { body: 'сообщение без авторизации' },
      { validateStatus: () => true },
    );
    expect(res.status).toBe(401);
  });

  test('Upload >10MB → 400; неверный MIME → 400 (whitelist jpeg/png/webp)', async () => {
    test.setTimeout(60_000); // 11 МБ буфер — щедро, но без флэки на медленном CI
    const u = await registerAndLogin('upload');
    // 11 МБ валидного MIME — отклоняется лимитом multer до обращения к S3.
    expect(await uploadFile(u.token, Buffer.alloc(11 * 1024 * 1024, 7), 'image/png', 'big.png')).toBe(400);
    // Малый файл с чужим MIME — отклоняется whitelist'ом контроллера.
    expect(await uploadFile(u.token, Buffer.from('не картинка'), 'text/plain', 'note.txt')).toBe(400);
    expect(await uploadFile(u.token, Buffer.from('gif данные'), 'image/gif', 'anim.gif')).toBe(400);
  });

  test('Presigned-upload: без contentType → 400; text/html → 400; size >10MB → 400', async () => {
    const u = await registerAndLogin('presign');
    const post = (body: Record<string, unknown>) =>
      axios.post(`${API_URL}/files/presigned-upload`, body, {
        ...bearer(u.token),
        validateStatus: () => true,
      });
    // Нет contentType (обязательное поле DTO после фикса) → ValidationPipe 400.
    expect((await post({ originalFileName: 'a.png', size: 1024 })).status).toBe(400);
    // MIME вне whitelist → 400 (FileService; обход presign закрыт).
    expect(
      (await post({ originalFileName: 'x.html', contentType: 'text/html', size: 1024 })).status,
    ).toBe(400);
    // Заявленный размер выше лимита → 400 (DTO @Max 10 МБ).
    expect(
      (
        await post({
          originalFileName: 'big.png',
          contentType: 'image/png',
          size: 11 * 1024 * 1024,
        })
      ).status,
    ).toBe(400);
  });

  test('Чужой DELETE/update-meta файла → 403; неизвестный fileKey → 404', async () => {
    const owner = await registerAndLogin('owner');
    const thief = await registerAndLogin('thief');
    const fileKey = `uploads/e2e-sec-${Date.now()}.png`;
    // Строка владельца вставляется напрямую (позитивный путь до S3 не требуется).
    await dbRun(
      'INSERT INTO "file" ("fileKey", "contentType", "inStorage", "userId") VALUES (?, \'image/png\', 1, ?)',
      [fileKey, owner.id],
    );
    insertedFiles.push(fileKey);

    // Чужой пользователь не может удалить файл владельца.
    const del = await axios.delete(
      `${API_URL}/files`,
      { params: { fileKey }, ...bearer(thief.token), validateStatus: () => true },
    );
    expect(del.status).toBe(403);
    // Запись осталась нетронутой.
    const rows = await dbAll('SELECT id FROM "file" WHERE "fileKey" = ?', [fileKey]);
    expect(rows).toHaveLength(1);

    // Чужой update-meta того же файла → 403.
    const meta = await axios.post(
      `${API_URL}/files/update-meta`,
      { fileKey },
      { ...bearer(thief.token), validateStatus: () => true },
    );
    expect(meta.status).toBe(403);

    // Неизвестный fileKey (владелец) → 404, а не 403/200.
    const gone = await axios.delete(
      `${API_URL}/files`,
      { params: { fileKey: `uploads/no-such-${Date.now()}.png` }, ...bearer(owner.token), validateStatus: () => true },
    );
    expect(gone.status).toBe(404);
  });
});