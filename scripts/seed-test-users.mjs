#!/usr/bin/env node
/**
 * Задача 20: локальные тестовые учётки admin + collector1 + collector2.
 *
 * Механика (решения задокументированы здесь же):
 *  - пароли генерируются crypto.randomBytes при ПЕРВОМ создании юзера и
 *    сохраняются в scripts/.test-credentials.local.json (в .gitignore);
 *  - повторный запуск НИЧЕГО не пересоздаёт: существующие юзеры не трогаются
 *    (ни пароль, ни роль), печатаются логины и путь к файлу;
 *  - основной путь создания — API POST /api/users под админом (лlogин admin из
 *    env SEED_ADMIN_LOGIN/SEED_ADMIN_PASSWORD, по умолчанию admin/admin123);
 *    CreateUserDto требует email (фикс task07), а вход неактивированного email
 *    запрещён (задача 07) → после создания флаг email_verified выставляется
 *    ПРЯМОЙ записью в SQLite (осознанный выбор для локальных тест-учёток);
 *  - fallback без API (backend не поднят / нет админа) — прямая запись в
 *    SQLite (apps/backend/data/database.sqlite или env DB_SQLITE_PATH),
 *    bcrypt cost 10, email NULL, email_verified=1 (каркасные юзеры входят
 *    по логину без активации — см. auth.service.validateLogin).
 *
 * Запуск: npm run seed:test-users
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from 'node:process';
import bcrypt from 'bcrypt';
import sqlite3 from 'sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CREDS_PATH = path.join(ROOT, 'scripts', '.test-credentials.local.json');
const DB_PATH = process.env.DB_SQLITE_PATH
  ? path.resolve(ROOT, process.env.DB_SQLITE_PATH)
  : path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const API_URL = process.env.SEED_API_URL || process.env.E2E_API_URL || `http://localhost:${process.env.PORT || 3001}/api`;
// Каркасные креды админа (задача 03 seed); переопределяются через env.
const SEED_CREDS = {
  login: env.SEED_ADMIN_LOGIN || 'admin',
  password: env.SEED_ADMIN_PASSWORD || 'admin123',
};
const EMAIL_DOMAIN = 'test-users.local';

const TARGETS = [
  { login: 'admin', role: 'admin' },
  { login: 'collector1', role: 'user' },
  { login: 'collector2', role: 'user' },
];

// ── SQLite helpers ────────────────────────────────────────────────

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, (err) => (err ? reject(err) : resolve(db)));
  });
}
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
const run = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

async function findUser(db, login) {
  const rows = await all(db, 'SELECT id, role, email, emailVerified FROM "user" WHERE login = ?', [login]);
  return rows[0] ?? null;
}

// ── Основной поток ─────────────────────────────────────────────────

let prevCreds = {};
try {
  prevCreds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
} catch {
  // нет файла / битый — стартуем с чистого creds-стейта
}
const prevUsers = prevCreds?.users ?? {};

// Пароль для нового юзера: из прежнего файла (стабильность между запусками)
// либо свежий генерат. Существующим юзерам пароли НЕ выдаём заново.
const genPassword = () => randomBytes(18).toString('base64url');

let db = null;
let dbError = null;
try {
  if (!fs.existsSync(DB_PATH)) throw new Error(`файл БД не найден: ${DB_PATH}`);
  db = await openDb();
} catch (e) {
  dbError = e.message;
}

// Пробуем API-режим: админский JWT.
let apiToken = null;
try {
  const res = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: SEED_CREDS.login, password: SEED_CREDS.password }),
  });
  if (res.ok) {
    const data = await res.json();
    apiToken = data.access_token ?? null;
  }
} catch {
  // backend недоступен → direct-режим
}
if (!apiToken && !db) {
  console.error('❌ Ни API (backend недоступен или админ не пускает), ни SQLite не доступны.');
  console.error(`   API: ${API_URL} (admin-логин: ${SEED_CREDS.login})`);
  console.error(`   БД:  ${DB_PATH} (${dbError})`);
  process.exit(1);
}

const out = {}; // login → {role, password, status}
for (const target of TARGETS) {
  const { login, role } = target;
  let existing = null;
  if (db) {
    try {
      existing = await findUser(db, login);
    } catch (e) {
      console.warn(`⚠️ Не удалось проверить "${login}" в БД: ${e.message}`);
    }
  }

  if (existing) {
    // Повторный запуск: НЕ трогаем (ни пароль, ни роль). Role-drift — только warn.
    if (existing.role !== role) {
      console.warn(`⚠️ "${login}" имеет роль "${existing.role}", целевая "${role}" — НЕ меняю (идемпотентность).`);
    }
    out[login] = {
      role: existing.role,
      password: prevUsers[login]?.password ?? null,
      status: 'existing',
    };
    continue;
  }

  // Юзера нет → создаём. Пароль: из прежнего creds-файла либо новый.
  const password = prevUsers[login]?.password ?? genPassword();
  let createdVia = 'direct-sqlite';

  if (apiToken) {
    try {
      const res = await fetch(`${API_URL}/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken}` },
        body: JSON.stringify({ login, password, role, email: `${login}@${EMAIL_DOMAIN}` }),
      });
      if (res.status === 201) {
        createdVia = 'api';
      } else if (res.status === 409) {
        // Гонка/уже есть — помечаем existing и идём дальше.
        out[login] = { role, password: null, status: 'existing' };
        console.warn(`⚠️ "${login}" уже существует (409) — пропускаю создание.`);
        continue;
      } else {
        console.warn(`⚠️ API POST /users для "${login}" → ${res.status}; пробую прямую запись.`);
      }
    } catch (e) {
      console.warn(`⚠️ API недоступен при создании "${login}" (${e.message}); пробую прямую запись.`);
    }
  }

  if (createdVia !== 'api') {
    if (!db) {
      console.error(`❌ Не могу создать "${login}": API не сработал, а БД недоступна (${dbError}).`);
      process.exit(1);
    }
    const hash = await bcrypt.hash(password, 10);
    try {
      await run(
        db,
        'INSERT INTO "user" ("login", "passwordHash", "role", "email", "emailVerified") VALUES (?, ?, ?, NULL, 1)',
        [login, hash, role],
      );
    } catch (e) {
      console.error(`❌ Не удалось создать "${login}" в SQLite: ${e.message}`);
      process.exit(1);
    }
  }

  out[login] = { role, password, status: 'created', via: createdVia };
}

// Email-активация для юзеров, созданных через API (CreateUserDto требует email,
// а вход с неподтверждённым email запрещён — задача 07): флаги email_verified=1
// прямой записью. Осознанный выбор для ЛОКАЛЬНЫХ тест-учёток (см. шапку).
if (db) {
  for (const target of TARGETS) {
    try {
      const u = await findUser(db, target.login);
      if (u && u.email && !u.emailVerified) {
        await run(db, 'UPDATE "user" SET emailVerified = 1 WHERE id = ?', [u.id]);
        console.log(`✉️ "${target.login}": email_verified=true выставлен прямой записью (тест-учётка).`);
      }
    } catch (e) {
      console.warn(`⚠️ Не смог выставить email_verified для "${target.login}": ${e.message}`);
    }
  }
}

// Creds-файл: мержим прежние записи (пароли существующих юзеров не пересоздаём).
const merged = { ...prevUsers };
for (const [login, info] of Object.entries(out)) {
  if (info.password != null) merged[login] = { role: info.role, password: info.password, createdByScript: true };
  else if (!merged[login]) merged[login] = { role: info.role, password: null, createdByScript: false };
}
// Пишем файл только если состав учёток/паролей РЕАЛЬНО изменился — иначе
// повторный запуск оставляет байт-в-байт тот же файл (идемпотентность проверяют e2e).
const usersUnchanged =
  fs.existsSync(CREDS_PATH) && JSON.stringify(merged) === JSON.stringify(prevUsers);
if (!usersUnchanged) {
  const credsDoc = {
    comment: 'Локальные тестовые учётки (задача 20). Файл в .gitignore — секреты в git не попадают.',
    updatedAt: new Date().toISOString(),
    users: merged,
  };
  fs.mkdirSync(path.dirname(CREDS_PATH), { recursive: true });
  fs.writeFileSync(CREDS_PATH, `${JSON.stringify(credsDoc, null, 2)}\n`, { mode: 0o600 });
}

// ── Итоговый принт ────────────────────────────────────────────────

console.log('\nТестовые учётки (задача 20):');
for (const [login, info] of Object.entries(out)) {
  const pwNote =
    info.status === 'existing'
      ? info.password != null
        ? 'пароль из файла (не пересоздавался)'
        : 'пароль неизвестен скрипту (каркасный сидж/внешний)'
      : info.via === 'api'
        ? 'создан через API, пароль сохранён'
        : 'создан прямой записью, пароль сохранён';
  console.log(`  ${login.padEnd(12)} role=${String(info.role).padEnd(5)} ${info.status.padEnd(8)} — ${pwNote}`);
}
console.log(`\nКреды: ${path.relative(ROOT, CREDS_PATH)}`);
console.log('Повторный запуск пароли НЕ пересоздаёт (только печатает этот список).');

if (db) db.close();