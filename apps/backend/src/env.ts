/**
 * Загрузчик переменных окружения.
 *
 * Порядок (значения позже — важнее):
 *   1. `.env`         — базовый, под версионным контролем (общие дефолты).
 *   2. `.env.local`   — локальный, НЕ под версионным контролем (gitignore),
 *                       переопределяет `.env`. Сюда кладут личные креды (S3 и т.п.).
 *
 * Файлы ищутся по очереди в нескольких каталогах (cwd и каталог бэкенд-пакета),
 * чтобы работало и при запуске через `npm run --workspace=apps/backend`
 * (cwd = apps/backend), и через `node dist/main` (cwd = /app, __dirname = dist).
 *
 * Внешние переменные окружения (прод-контейнер, systemd) имеют наивысший
 * приоритет: dotenv без override не перезаписывает уже заданные process.env.* —
 * поэтому прод-значения из окружения всегда побеждают оба файла.
 */
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';

const candidates = Array.from(
  new Set([process.cwd(), path.resolve(__dirname, '..')]),
);

let baseLoaded = false;
for (const dir of candidates) {
  const envPath = path.join(dir, '.env');
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    baseLoaded = true;
  }

  const localPath = path.join(dir, '.env.local');
  if (fs.existsSync(localPath)) {
    // override:true — значения из .env.local перезаписывают .env.
    // Внешние process.env значения при этом dotenv НЕ трогает (не переопределяет).
    dotenv.config({ path: localPath, override: true });
  }
}

// Подстраховка: если ни один .env не найден — поведение по умолчанию (no-op).
if (!baseLoaded) {
  dotenv.config();
}

/**
 * Переключатель верификации email (задача A2 — временное отключение).
 * EMAIL_VERIFICATION_REQUIRED=true|false; пусто/не задано/ любое другое значение
 * → TRUE (текущее поведение: регистрация с письмом активации). При false новые
 * пользователи (register, админ-создание POST /users, смена email админом)
 * сразу получают emailVerified=true, activation-письмо НЕ отправляется.
 * На сервере значение задаётся в docker/env (рендерится из ansible env.j2).
 */
export function emailVerificationRequired(): boolean {
  return (process.env.EMAIL_VERIFICATION_REQUIRED || 'true').toLowerCase() !== 'false';
}

/**
 * Задача 19 (M2): JWT_SECRET без fallback в проде.
 * NODE_ENV=production без явного секрета из env → процесс НЕ стартует (exit 1);
 * в dev сохраняется прежний дефолт ('dev-secret-change-me' в JwtModule/JwtStrategy),
 * но печатается предупреждение. Вызывается на импорте (env.ts — первый импорт main.ts).
 */
export function assertJwtSecretPolicy(): void {
  if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    console.error(
      'FATAL: JWT_SECRET не задан. В production (NODE_ENV=production) секрет обязан '
        + 'приходить из окружения (.env.local / env контейнера); отказ запуска с dev-дефолтом.',
    );
    process.exit(1);
  }
  if (!process.env.JWT_SECRET) {
    console.warn(
      '[env] JWT_SECRET не задан — используется dev-дефолт. Не делать так в production!',
    );
  }
}

/**
 * Ponytail-audit 2026-12-28 (point 5): no fallback for admin password in production.
 * Same policy as JWT_SECRET (M2), but checked at seed time: an empty DB in production
 * without ADMIN_PASSWORD must not spawn a live admin/admin — startup is rejected.
 * Called from AppModule.seedAdmin() when the DB is empty (if users already exist,
 * the password is not needed, and startup does not fail).
 */
export function assertAdminPasswordPolicy(): void {
  if (process.env.NODE_ENV === 'production' && !process.env.ADMIN_PASSWORD) {
    console.error(
      'FATAL: ADMIN_PASSWORD is not set. In production (NODE_ENV=production), seeding the first '
        + 'admin with a default password is forbidden; set ADMIN_PASSWORD in the environment '
        + '(docker/env / vars.yml) or pre-create the admin.',
    );
    process.exit(1);
  }
}

assertJwtSecretPolicy();