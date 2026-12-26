# Platecoll

Портал platecoll.ru — MVP из ТЗ [`tz/01-portal-mvp.md`](tz/01-portal-mvp.md). Проект инициализирован на каркасе VibeSetup UI.

## Стек

- **Backend**: NestJS (порт `3001`), модули auth / users / files / health / branding; БД — SQLite (dev) / PostgreSQL (prod); S3-совместимое хранилище (MinIO локально).
- **Frontend**: Nuxt 3 SSR (порт `3000`), Tailwind, брендинг через env (`BRAND_TITLE`).
- **Инфраструктура**: Docker Compose, Ansible-деплой, e2e на Playwright.

Документация и план работ:

- [`docs/`](docs/) — архитектура (`docs/architecture.md`, C4), контекст проекта.
- [`tasks/`](tasks/) — задачи проекта (`tasks/index.md`).
- [`AGENTS.md`](AGENTS.md) — правила работы в проекте.

## Команды

```bash
npm install          # установка зависимостей (workspaces: apps/backend, apps/frontend, e2e)

npm run dev          # backend (:3001) + frontend (:3000) concurrently
npm run dev:log      # то же с записью логов в logs/
npm run kill:backend # точечная остановка сервисов по PID
npm run kill:frontend

npm run build        # сборка frontend + backend
npm run typecheck    # typecheck обоих сервисов

npm run test:e2e     # e2e (Playwright, конфиг playwright.config.mts)
```

Миграции и утилиты — `npm run migration:*`, `npm run db:reset`, `npm run create-admin` (см. `package.json`).

## Окружение

Шаблоны env: `.env.example`, `apps/backend/.env{,.example,.local.example}`, `apps/frontend/.env{,.local.example}`, `docker/.env.example`, `e2e/.env`. Секреты деплоя — SOPS-шифрование (`.envs/<env>/secret.enc.yaml`, скрипты `scripts/encrypt.sh` / `scripts/decrypt.sh`).

> Dev-сервисы локально не запускаются агентом — только по явной просьбе пользователя. Пуш на remote — только по явной команде.