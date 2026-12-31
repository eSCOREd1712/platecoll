# Recovery checkpoint — после перезагрузки Mac

> Дата: 2026-12-29 (финализация). Сессия $6.81, 2ч31м.
> Состояние: 20/23 задач, деплой на сервер выполнен, пуш в GitHub активен.
>
> **macOS spawn EBADF:** после macOS 27.3.1 `posix_spawn` в нагруженных
> node-процессах падает EBADF (nuxt#29744, openclaw#2532). Воркараунд:
> `nuxt dev --no-fork` (apps/frontend/package.json). Если после обновления
> macOS уйдёт — флаг можно снять.

## Немедленные действия после перезагрузки

```
cd ~/platecoll
# 1. caffeinate (Mac не спит) — 2 экземпляра под живые pi-процессы:
# NB: pgrep -f "pi " цепляет не только pi (был случай с Telemost) — сверь PID!
nohup caffeinate -i -w $(pgrep -x pi | head -1) > /dev/null 2>&1 &
# 2. status:watch
nohup npm run status:watch >> logs/status-watch-agent.log 2>&1 & echo $! > logs/status-watch.pid
# 3. backend
nohup env THROTTLE_DISABLED=true MAIL_TRANSPORT=console EMAIL_VERIFICATION_REQUIRED=false NODE_OPTIONS="--max-old-space-size=2048" npm run dev:backend >> logs/dev-backend-agent.log 2>&1 &
# 4. frontend
nohup env NODE_OPTIONS="--max-old-space-size=2048" npm run dev:frontend >> logs/dev-frontend-agent.log 2>&1 &
# 5. Проверка
curl -s -o /dev/null -w "be:%{http_code} " http://127.0.0.1:3001/api/health
curl -s -o /dev/null -w "fe:%{http_code}\n" http://localhost:3000/
npm run sync:check
```

⚠️ backend/frontend могут запуститься не с первого раза — повторить шаги 3–4 если 000/503.

## Состояние проекта (29.12, финализация)

- **Выполнено 20/23 задач** (закрыты 14 — деплой, 21 — каталог+манифест).
- **Git:** `eSCOREd1712/platecoll`, master, origin добавлен, пушится. Два окна pi —
  перед пушем `git pull --rebase`.
- **Сервер 157.228.170.91:** https://platecoll.ru — HTTPS, HSTS, /api/health OK.
  Стек: nginx-proxy + acme-companion, Docker, Postgres 16, MinIO (сборка из исходников GHCR).
- **Локально:** Backend :3001 (node dist/main.js, SQLite), Frontend :3000 (Nuxt --no-fork),
  E2E 122/130, EMAIL_VERIFICATION_REQUIRED=false.
- **⚠ ЗАПУСК БЭКЕНДА — только из apps/backend** (не из корня!): TypeORM путь
  `./data/database.sqlite` относительный — из корня резолвится в ПУСТУЮ базу
  `platecoll/data/` вместо `platecoll/apps/backend/data/` (баг 29.12: сайт пустой).
  Команда: `cd apps/backend && node dist/main.js` (nest CLI пропал из node_modules).
- **Блокеры:** SMTP не настроен (письма → console), gitleaks не в CI, бэкапы off-host,
  CI/CD deploy не автоматизирован (ручной запуск с сервера).
- **Соседнее окно:** деплой/MinIO/CI — пушит в тот же master.
- **Правила:** весь UI через i18n-ключи (админ-переопределения); редкость — бейджем;
  верификация email off; useAsyncData на динамических роутах — watch параметр.

