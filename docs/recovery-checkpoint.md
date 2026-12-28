# Recovery checkpoint — после перезагрузки Mac

> Дата: 2026-12-28. Причина: spawn EBADF (исчерпание FD после ~20 рестартов dev-серверов).
> Возобновление работы: фраза «продолжи».
>
> **ДИАГНОЗ EBADF (28.12, после reboot):** не исчерпание FD — после macOS 27.3.1
> (поставлена 24.12) `posix_spawn` в нагруженных node-процессах падает EBADF
> (известный класс: nuxt#29744, openclaw#2532). Форки @nuxt/cli падают всегда;
> воркараунд — `nuxt dev --no-fork` (вписан в apps/frontend/package.json, dev-скрипт).
> Если после будущих обновлений macOS проблема исчезнет — флаг можно убрать.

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

## Состояние проекта

- **Верификация email ВЫКЛЮЧЕНА (решение пользователя 28.12):** dev-бэкенд стартует с
  `EMAIL_VERIFICATION_REQUIRED=false` (регистрация сразу verified, письма активации не шлются;
  console-транспорт остался). На сервере переменная добавлена в `/opt/platecoll/docker-env`
  (вступит в силу при деплое). e2e-тесты переведены на толерантность к обоим режимам
  (письма нет → шаг активации пропускается; тесты семантики писем — skip).

- **Задачи: 18/23 done** (01–13, 15, 17–20). В работе: нет. Очередь: 14 (деплой), 16 (мониторинг), 21 (MinIO, частично — соседнее окно), 22 (медиа), 23 (UI атрибутов).
- **Гейты:** unit 384/384 · e2e 118 passed / 3 skipped · lint/typecheck чисто.
- **Каталог:** 569 стран (Title Case) / 4136 типов / 2208 RU-описаний / 580 nameRu.
- **БД:** apps/backend/data/database.sqlite (dev) — 4 демо-юзера user1111–1114 (пароль Demo-2026-pass, 10 экземпляров каждый).
- **Git:** локальный, чистый. Remote нет. **Пуш на GitHub ждёт команды пользователя:**
  `git rm --cached apps/backend/.env apps/frontend/.env e2e/.env && git commit -m "security: env вне git"`
  → создать репо eSCOREd1712/platecoll + добавить ключ ~/.hub/key.pub → сказать «готово».
- **Сервер 157.228.170.91:** provisioned (docker, ufw 22/80/443, fail2ban, key-only SSH, SMTP creds в /opt/platecoll/docker-env). Деплой не выполнен.
- **Соседний агент (окно 2):** работает над задачей 21 (MinIO через GHCR CI). Коммиты bad9959, 53597fd, d2cb43d.

## Незакрытые правки пользователя (выполнены, проверить после reboot)

- Гейтинг ролей: юзер не видит /admin (редирект), «Админ» в шапке только у админа.
- Хочу без фото (want) — мгновенное добавление с витрины.
- Верификация email локально OFF (EMAIL_VERIFICATION_REQUIRED=false в backend env).
- Логотип на странице входа вместо иконки; two-tone бренд; без подписи про админ-панель.
- Главная = поиск + континенты; шапка без «Каталог»; одна иконка темы.
- Сайдбар каталога в кабинете (/me/** включён в isCatalogRoute — проверить после reboot).
- Идентификатор юзера в шапке перед «Кабинет» (Кабинет user1112).
- Ссылка «в общем каталоге» на каждом экземпляре ЛК.
