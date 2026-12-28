# Чекпоинт 2026-12-28 (перед перезагрузкой компа)

## Что работает
- Локально: backend :3001, frontend :3000, status:watch (PID в logs/status-watch.pid)
- GitHub: eSCOREd1712/platecoll (public), master запушен
- Сервер 157.228.170.91: SSH key ~/.hub/key (root), docker+ufw+fail2ban готовы, SMTP в /opt/platecoll/docker-env

## В работе: задача A3 (деплой) — MinIO из исходников
- Официальная дистрибуция MinIO отключена (dl.min.io=410, Docker Hub repo удалён, quay=401, Bitnami архивирован)
- CI-джоба собирает MinIO из исходников github.com/minio/minio → GHCR
- Последний run на b6c105b: FAILED — проверить шаг «Build MinIO» (вероятно Go 1.24 мало или нужен `make build`/генерация UI-ассетов)
- Обход: убедиться что сервер может docker pull ghcr.io/.../platecoll/minio (packages public) — если нет, изменить visibility пакетов

## После «продолжай1»
1. `cd ~/platecoll && npm run status` — восстановить дашборд
2. Проверить статус CI (см. выше) → если зелёный: деплой по docs/deployment.md
3. Соседний агент: чекпоинт уже сделан, запустится по «продолжай»

## Секреты/доступы
- SMTP: admin@platecoll.ru (в docker-env на сервере)
- GitHub: SSH deploy key добавлен, пуш работает
- Admin UI: admin/admin123 (локально)
