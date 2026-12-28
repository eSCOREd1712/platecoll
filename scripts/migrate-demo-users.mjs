#!/usr/bin/env node
/**
 * Перенос тестовых юзеров (user1111-1114) из локальной SQLite на сервер PostgreSQL.
 * Запуск: node scripts/migrate-demo-users.mjs
 * Режимы:
 *   dump   — выгрузить JSON (по умолчанию, в tmp/demo-users.json)
 *   sql    — сгенерировать SQL для psql
 */
import sqlite3 from 'sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = path.join(ROOT, 'apps', 'backend', 'data', 'database.sqlite');
const OUT_PATH = path.join(ROOT, 'tmp', 'demo-users.sql');
const LOGINS = ['user1111', 'user1112', 'user1113', 'user1114'];

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, err => err ? reject(err) : resolve(db));
  });
}
const all = (db, sql, params = []) =>
  new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));

async function main() {
  const db = await openDb();

  // Получаем ID тестовых юзеров
  const users = await all(db,
    `SELECT id, login, "passwordHash", email, role, "emailVerified", "tokenVersion", "mustChangePassword",
            "createdAt", "updatedAt", "avatarFileId", about
     FROM "user" WHERE login IN (${LOGINS.map(l => `'${l}'`).join(',')}) ORDER BY id`
  );
  console.error(`Найдено юзеров: ${users.length}`);

  if (users.length === 0) {
    console.error('Нет тестовых юзеров в SQLite');
    return;
  }

  const userIds = users.map(u => u.id);
  const userIdList = userIds.join(',');

  // Collection instances
  const instances = await all(db,
    `SELECT id, "userId", "plateTypeId", number, status, "priceRub", comment, "createdAt", "updatedAt"
     FROM collection_instance WHERE "userId" IN (${userIdList}) ORDER BY id`
  );
  console.error(`Collection instances: ${instances.length}`);

  const instanceIds = instances.map(i => i.id);
  const instanceIdList = instanceIds.join(',');

  // Instance photos
  const photos = instanceIds.length > 0 ? await all(db,
    `SELECT id, "instanceId", "fileId", sort FROM instance_photo WHERE "instanceId" IN (${instanceIdList}) ORDER BY id`
  ) : [];
  console.error(`Instance photos: ${photos.length}`);

  // Files (только те, что привязаны к фото этих юзеров)
  const fileIds = photos.map(p => p.fileId);
  const files = fileIds.length > 0 ? await all(db,
    `SELECT id, "fileKey", "originalName", size, "contentType", "inStorage", "userId", "createdAt", "updatedAt"
     FROM file WHERE id IN (${fileIds.join(',')}) ORDER BY id`
  ) : [];
  console.error(`Files: ${files.length}`);

  // Messages (между этими юзерами или с их участием)
  const messages = await all(db,
    `SELECT id, "fromUserId", "toUserId", body, "plateTypeId", "instanceId", "readAt", "createdAt"
     FROM message WHERE "fromUserId" IN (${userIdList}) OR "toUserId" IN (${userIdList}) ORDER BY id`
  );
  console.error(`Messages: ${messages.length}`);

  // --- Генерация SQL ---
  const sql = [];

  // Отключаем проверки FK на время вставки
  sql.push('SET session_replication_role = replica;');
  sql.push('');

  // Files
  for (const f of files) {
    const inStorage = f.inStorage ? 'true' : 'false';
    sql.push(`INSERT INTO file (id, "fileKey", "originalName", size, "contentType", "inStorage", "userId", "createdAt", "updatedAt")
      VALUES (${f.id}, '${f.fileKey}', ${f.originalName ? `'${f.originalName.replace(/'/g, "''")}'` : 'NULL'},
              ${f.size ? `'${f.size}'` : 'NULL'}, ${f.contentType ? `'${f.contentType}'` : 'NULL'},
              ${inStorage}, ${f.userId ?? 'NULL'}, '${f.createdAt}', '${f.updatedAt}');`);
  }
  if (files.length > 0) {
    sql.push(`SELECT setval('file_id_seq', (SELECT MAX(id) FROM file));`);
  }
  sql.push('');

  // Users
  for (const u of users) {
    const emailVerified = u.emailVerified ? 'true' : 'false';
    const mustChangePassword = u.mustChangePassword ? 'true' : 'false';
    sql.push(`INSERT INTO "user" (id, login, "passwordHash", email, role, "emailVerified", "tokenVersion",
             "mustChangePassword", "createdAt", "updatedAt", "avatarFileId", about)
      VALUES (${u.id}, '${u.login}', '${u.passwordHash}', ${u.email ? `'${u.email}'` : 'NULL'},
              '${u.role}', ${emailVerified}, ${u.tokenVersion}, ${mustChangePassword},
              '${u.createdAt}', '${u.updatedAt}', ${u.avatarFileId ?? 'NULL'}, ${u.about ? `'${u.about.replace(/'/g, "''")}'` : 'NULL'});`);
  }
  sql.push(`SELECT setval('user_id_seq', (SELECT MAX(id) FROM "user"));`);
  sql.push('');

  // Collection instances
  for (const ci of instances) {
    sql.push(`INSERT INTO collection_instance (id, "userId", "plateTypeId", number, status, "priceRub", comment, "createdAt", "updatedAt")
      VALUES (${ci.id}, ${ci.userId}, ${ci.plateTypeId}, '${ci.number}', '${ci.status}',
              ${ci.priceRub ?? 'NULL'}, ${ci.comment ? `'${ci.comment.replace(/'/g, "''")}'` : 'NULL'},
              '${ci.createdAt}', '${ci.updatedAt}');`);
  }
  sql.push(`SELECT setval('collection_instance_id_seq', (SELECT MAX(id) FROM collection_instance));`);
  sql.push('');

  // Instance photos
  for (const p of photos) {
    sql.push(`INSERT INTO instance_photo (id, "instanceId", "fileId", sort)
      VALUES (${p.id}, ${p.instanceId}, ${p.fileId}, ${p.sort});`);
  }
  sql.push(`SELECT setval('instance_photo_id_seq', (SELECT MAX(id) FROM instance_photo));`);
  sql.push('');

  // Messages
  for (const m of messages) {
    sql.push(`INSERT INTO message (id, "fromUserId", "toUserId", body, "plateTypeId", "instanceId", "readAt", "createdAt")
      VALUES (${m.id}, ${m.fromUserId}, ${m.toUserId}, '${m.body.replace(/'/g, "''")}',
              ${m.plateTypeId ?? 'NULL'}, ${m.instanceId ?? 'NULL'},
              ${m.readAt ? `'${m.readAt}'` : 'NULL'}, '${m.createdAt}');`);
  }
  sql.push(`SELECT setval('message_id_seq', (SELECT MAX(id) FROM message));`);
  sql.push('');

  // Включаем FK обратно
  sql.push('SET session_replication_role = origin;');

  fs.writeFileSync(OUT_PATH, sql.join('\n'), 'utf8');
  console.error(`SQL сохранён: ${OUT_PATH} (${sql.length} строк)`);
  console.log(OUT_PATH);
  db.close();
}

main().catch(e => { console.error(e); process.exit(1); });