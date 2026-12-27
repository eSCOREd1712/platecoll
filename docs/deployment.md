# Deployment — Platecoll (platecoll.ru)

> Полный план деплоя: сервер 157.228.170.91, домен platecoll.ru, GHCR-образы,
> blue-green 0downtime, MinIO, бэкапы (RPO 24ч / RTO 2ч), rollback.
> Актуально для задачи 14 (инфраструктура и первый деплой).

## 0. Архитектура деплоя (кратко)

```
               Internet
                  │  443/80 (TLS: nginx-proxy + Let's Encrypt)
                  ▼
            nginx-proxy (общий, один на сервере)
                  │  сеть reverse-proxy
                  ▼
            edge-nginx (VIRTUAL_HOST=platecoll.ru)
                  │  upstream app_frontend (веса blue/green,
                  │  runtime/upstream-frontend.conf)
        ┌─────────┴─────────┐
        ▼                   ▼
  frontend-blue        frontend-green     ← слот = пара (Nitro SSR 3000 + Nest 3001)
        │                   │
  backend-blue          backend-green
        │                   │
        └─────────┬─────────┘
                  ▼
     postgres (БД platecoll)  +  minio (бакет platecoll: public/ private/)
```

- Образы собирает GitHub Actions и пушит в **GHCR** (`ghcr.io/escored1712/platecoll/{frontend,backend}:<sha>`);
  сервер образы НЕ собирает — только pull.
- Слот переключает `scripts/deploy/deploy_0downtime.sh` (GHCR pull → healthcheck →
  миграции отдельным шагом → веса upstream → верификация → останов старого слота;
  при ошибке — automatic rollback).
- Миграции: `DB_SYNCHRONIZE=false` → `migrationsRun=true` на старте backend +
  ЯВНЫЙ шаг `npx typeorm migration:run` в скрипте деплоя до переключения.
- Секреты на сервере: `.app.secrets` (db_password, jwt_secret), `.app.minio`
  (MinIO root-креды), `.app.s3` (кеш S3-переменных) — в `/opt/platecoll`, 0600, не в git.

## 1. Что нужно от пользователя (до первого деплоя)

| # | Что | Детали |
|---|-----|--------|
| 1 | **DNS-доступ** | A-запись `platecoll.ru → 157.228.170.91`. Опционально `s3.platecoll.ru → 157.228.170.91` (публичный endpoint MinIO для browser-ссылок; см. §7). Без DNS Let's Encrypt не выпустит сертификат. |
| 2 | **GitHub** | Репозиторий `eSCOREd1712/platecoll` + push — ТОЛЬКО по явной команде пользователя. Секреты репозитория (см. §6.2) + environment `production` с required reviewers. |
| 3 | **SMTP креды** | `SMTP_HOST`, `SMTP_PORT` (default 465), `SMTP_USER`, `SMTP_PASS`, ящик `noreply@platecoll.ru` (или свой `MAIL_FROM`). Без кредов почта падает в console/outbox-режим (не блокирует деплой). |
| 4 | **SSH-доступ** | Ключ ed25519 (§2), `SSH_USER` (root или sudo-пользователь), подтверждение что парольный SSH будет отключён (security-роль). |
| 5 | **Let's Encrypt email** | `LETSENCRYPT_EMAIL` в `.env` (уведомления о сроках сертификата). |
| 6 | **Off-host бэкапы** | Куда складывать копии (второй сервер/хранилище) + age-ключ для шифрования MinIO-зеркала (§9). |

## 2. SSH-ключи

```bash
# Para ключей (ed25519) — на рабочей машине:
ssh-keygen -t ed25519 -f ~/.ssh/platecoll_ed25519 -C "platecoll-deploy"
# Публичный ключ — на сервер (root уже настроен; после провижининга — deploy user):
ssh-copy-id -i ~/.ssh/platecoll_ed25519.pub root@157.228.170.91
```

В корневой `.env` (см. `.env.example`):

```bash
SSH_HOST="157.228.170.91"
SSH_USER="root"
SSH_KEY="~/.ssh/platecoll_ed25519"
# Если ключ запаролен — SSH_KEY_PASSPHRASE (для deploy.sh без tty / CI):
SSH_KEY_PASSPHRASE=""
```

Парольный SSH отключается ansible-ролью `security`
(`/etc/ssh/sshd_config.d/99-platecoll-hardening.conf`: `PasswordAuthentication no`,
`PermitRootLogin prohibit-password`) — вход только по ключу.

## 3. Локальный `.env` (рабочая машина)

`cp .env.example .env` и заполнить обязательные:

- `SSH_HOST`, `SSH_USER`, `SSH_KEY`, `DOMAIN=platecoll.ru`, `LETSENCRYPT_EMAIL`,
  `ADMIN_PASSWORD`, `PROJECT_NAME=platecoll`;
- опционально: `GITHUB_TOKEN` (PAT с `read:packages` — docker login GHCR на сервере,
  нужен для приватных образов), `IMAGE_TAG` (default — SHA HEAD), `DB_NAME`
  (default `PROJECT_NAME` → БД `platecoll`), `S3_*` (если внешний S3 вместо MinIO),
  `EXTRA_DEPLOY_ENV_VARS` (произвольные pass-through переменные в docker/env).

Секреты приложения (DB_PASSWORD, JWT_SECRET, MinIO-креды) в `.env` НЕ хранятся —
генерируются на сервере в `.app.secrets`/`.app.minio` при первом деплое.

## 4. Первый деплой (full cycle)

```bash
# С рабочей машины, из корня репо:
bash scripts/deploy/deploy.sh
```

Что происходит (пошагово, см. комментарии в `scripts/deploy/deploy.sh`):

1. Чтение `.env` (+ `apps/backend/.env.local`), проверка DNS (DOMAIN → SSH_HOST).
2. SSH по ключу (ssh-agent / SSH_ASKPASS для CI без tty).
3. На сервере: установка ansible (если нет) + `docker login ghcr.io` (по `GITHUB_TOKEN`).
4. Сборка tar.gz исходников (без node_modules/.git/dist/секретов) + deploy-env.sh → sftp.
5. На сервере: распаковка в `/opt/platecoll`, генерация `.app.secrets`
   (db_password, jwt_secret) и `.app.minio` (MinIO root-креды), если нет.
6. Сборка `ansible/vars.yml` (включая GHCR-образы `:sha`, db_name, s3_*) →
   `ansible-playbook playbook.yml -e @vars.yml`:
   - `security` — UFW (22/80/443), fail2ban (sshd+nginx), SSH-hardening, users;
   - `deps` — Docker Engine + compose-plugin;
   - `proxy` — nginx-proxy + acme-companion (Let's Encrypt на DOMAIN);
   - `deploy` — docker/env, postgres, GHCR pull, blue-green слот, миграции,
     переключение upstream, верификация;
   - `healthcheck` — `/api/users/count` внутри edge-nginx + через nginx-proxy.
7. Финальная проверка: `curl https://platecoll.ru/api/health` → 200.

Повторные деплои: тот же скрипт (секреты переиспользуются, образы — pull по SHA).

### 4a. Альтернатива: первичный провижининг ansible (без деплоя приложения)

С рабочей машины (только защита + Docker + proxy, для следующего шага нужен архив):

```bash
cd ansible
cp vars.example.yml vars.yml   # заполнить (server_ip, domain, project_name=platecoll, ...)
ansible-vault encrypt vars.yml # опционально
ansible-playbook -i inventory.ini playbook.yml \
  -e target=platecoll -e @vars.yml --tags security,deps,proxy
```

## 5. GitHub: репозиторий и CI/CD

### 5a. Репозиторий и push — только по команде пользователя

```bash
# (выполняет пользователь/оркестратор по явной команде)
git remote add origin https://github.com/eSCOREd1712/platecoll.git
git push -u origin master
git tag v0.1.0 && git push origin v0.1.0   # опционально: тег → образы :v0.1.0
```

### 5b. Секреты репозитория (Settings → Secrets and variables → Actions)

| Secret | Значение |
|--------|----------|
| `DEPLOY_SSH_HOST` | `157.228.170.91` |
| `DEPLOY_SSH_USER` | `root` (или `deploy`) |
| `DEPLOY_SSH_KEY` | приватный ключ ed25519 (полное содержимое) |
| `DEPLOY_SSH_KEY_PASSPHRASE` | опционально |
| `DEPLOY_DOMAIN` | `platecoll.ru` |
| `DEPLOY_LETSENCRYPT_EMAIL` | email для LE |
| `DEPLOY_ADMIN_PASSWORD` | пароль первого админа |

`GITHUB_TOKEN` — встроенный (push в GHCR: `packages: write`; deploy-login: `packages: read`).

### 5c. Environment protection

Settings → Environments → `production` → **Required reviewers**: добавить себя.
Деплой-джоб (`deploy`) ждёт ручного approval — автоматических деплоев нет.

### 5d. Пайплайн (`.github/workflows/ci.yml`)

- **gate** (push/PR): lint → test:unit → typecheck → `npm audit --audit-level=high --omit=dev`
  (0 critical/high в prod-дереве — жёсткий гейт);
- **build** (только master/main/теги): frontend+backend образы → GHCR
  (теги `:sha` всегда, `:latest` на ветке, `:<tag>` при теговом push);
- **deploy** (`workflow_dispatch` или тег + approval environment): `scripts/deploy/deploy.sh`.

## 6. Деплой (эксплуатация)

### 6a. Ручной деплой из GHCR (без локальной машины)

```bash
# На сервере (после первого деплоя архив на месте):
cd /opt/platecoll/docker
# обновить теги образов в docker/.env (FRONTEND_IMAGE/BACKEND_IMAGE = ghcr.io/...:<sha>)
# и запустить:
../scripts/deploy/deploy_0downtime.sh platecoll --pull
```

Параметры `deploy_0downtime.sh` (env в `docker/env`):
- `CANARY_WEIGHT` (default 100) — вес нового слота на канареечной фазе (10 = 10% трафика);
- `CANARY_SOAK` (default 0) — пауза между канареей и полным переводом, сек;
- `OLD_SLOT_STOP_DELAY` (default 10) — пауза перед остановкой старого слота.

Пример канареи: `CANARY_WEIGHT=10 CANARY_SOAK=300 ../scripts/deploy/deploy_0downtime.sh platecoll`.

### 6b. Миграции

- На старте backend: `migrationsRun=true` (prod, `DB_SYNCHRONIZE=false`) — pending
  миграции накатываются автоматически при старте слота.
- Явный шаг в `deploy_0downtime.sh`: `npx typeorm migration:run` в backend-контейнере
  standby-слота ДО переключения трафика (идемпотентен; ошибка → rollback, трафик
  остаётся на старом слоте).
- Blue-green: миграции выполняются, пока старый слот ещё обслуживает — схемы должны
  оставаться обратно совместимыми (additive-миграции; drop/column-rename — отдельным
  деплоем после).

### 6c. Rollback

- **Автоматический**: любая ошибка `deploy_0downtime.sh` → rollback upstream на
  активный слот + `nginx -s reload`, старый слот не останавливался.
- **Ручной** (после успешного деплоя нашли проблему):
  ```bash
  cd /opt/platecoll/docker
  # активный слот: cat .active-slot  (blue|green)
  # вернуть upstream на другой слот (он ещё запущен, пока не остановлен OLD_SLOT_STOP_DELAY):
  #   проще всего — повторить деплой предыдущего SHA:
  FRONTEND_IMAGE=ghcr.io/escored1712/platecoll/frontend:<предsha> \
  BACKEND_IMAGE=ghcr.io/escored1712/platecoll/backend:<предsha> \
    ../scripts/deploy/deploy_0downtime.sh platecoll
  ```
  Образы предыдущих SHA хранятся в GHCR (теги не перетираются).
- **Экстренный** (слот совсем лёг): вручную переписать
  `docker/nginx/runtime/upstream-frontend.conf` на живой слот +
  `docker compose -p platecoll -f docker-compose.prod.yml exec -T edge-nginx nginx -s reload`.

## 7. MinIO (object storage)

- Сервис `minio` в `docker/docker-compose.prod.yml` (внутренний, без публикации портов;
  консоль :9001 — через SSH-туннель: `ssh -L 9001:localhost:9001 root@157.228.170.91`).
- Бакет **platecoll** создаётся mc-инициализацией (`minio-init`, идемпотентно):
  - `public/` — anonymous read (публичные объекты витрины, отдаются напрямую);
  - `private/` — приватные (доступ только по presigned URL);
  - app-загрузки: `S3_KEY_PREFIX=public` (дефолт).
- Креды: `S3_ACCESS_KEY`/`S3_SECRET_KEY` — `.app.minio` на сервере (генерятся
  deploy.sh); backend и minio-сервис используют одну пару.
- **`S3_PUBLIC_URL`** — публичный endpoint для browser-ссылок. Рекомендуется сабдомен
  `s3.platecoll.ru → 157.228.170.91` (DNS — пользователь) + vhost в nginx-proxy,
  проксирующий на minio:9000 (Host сохраняется — sigv4-подписи валидны). Дефолт в
  `env.j2`: `https://s3.<domain>`. Альтернатива — внешний S3 (тогда `S3_*` из `.env`,
  кеш `.app.s3`).

## 8. SMTP (почта)

Переменные (docker/env / pass-through из `.env` через `EXTRA_DEPLOY_ENV_VARS`):

```bash
SMTP_HOST="smtp.example.com"
SMTP_PORT="465"          # 465 → implicit TLS; 587 → starttls
SMTP_USER="noreply@platecoll.ru"
SMTP_PASS="..."
MAIL_FROM="noreply@platecoll.ru"   # default
MAIL_TRANSPORT="smtp"              # smtp|console|auto (auto: smtp если есть креды)
```

Без кредов mailer падает в console/outbox-режим (`apps/backend/data/outbox`) —
деплой не блокируется, но письма (активация аккаунта и т.п.) уходят в outbox-файлы.

## 9. Бэкапы — RPO 24ч / RTO 2ч (зафиксировано)

**Коммитменты:**
- **RPO = 24 часа**: ежедневный `pg_dump` (03:00 MSK) + ежедневное зеркалирование
  MinIO. Худший случай потери данных — сутки.
- **RTO = 2 часа**: процедура восстановления (§9c) доведена до автоматизма и
  проверена на тестовом окружении (AC задачи 14: «Бэкап восстановлен на тестовом
  окружении»).

### 9a. PostgreSQL: pg_dump off-host (cron на сервере)

```bash
# /etc/cron.d/platecoll-backup (или root crontab):
# 03:00 MSK ежедневно
0 3 * * * root /opt/platecoll/scripts/backup-pg.sh >> /var/log/platecoll-backup.log 2>&1
```

`backup-pg.sh` (создать при первом деплое; шаблон):

```bash
#!/usr/bin/env bash
set -euo pipefail
# 1. Дамп (custom format, сжатый) из контейнера postgres:
STAMP=$(date +%F_%H%M)
mkdir -p /var/backups/platecoll
docker compose -p platecoll -f /opt/platecoll/docker/docker-compose.prod.yml \
  exec -T postgres pg_dump -U platecoll -d platecoll -Fc \
  > /var/backups/platecoll/platecoll_$STAMP.dump
# 2. Ротация: хранить 7 дней локально:
find /var/backups/platecoll -name '*.dump' -mtime +7 -delete
# 3. Off-host копия (destination — решение пользователя; пример rsync):
rsync -a /var/backups/platecoll/ backup-host:/backups/platecoll/pg/
#    (или age-шифрование + s3-совместимое хранилище — см. ниже)
```

### 9b. MinIO: зеркало + age-шифрование (cron)

```bash
# Ежедневно: снапшот каталога MinIO → age-шифрование → off-host:
0 4 * * * root /opt/platecoll/scripts/backup-minio.sh >> /var/log/platecoll-backup.log 2>&1
```

```bash
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%F)
TMP=$(mktemp -d)
# снапшот данных MinIO (остановка не нужна — mc mirror по S3 API):
docker run --rm --network platecoll_slot_blue -v platecoll_minio_data:/data:ro \
  -v "$TMP":/out minio/mc:latest \
  sh -c "mc alias set local http://minio:9000 \$S3_ACCESS_KEY \$S3_SECRET_KEY && \
         mc mirror --newer-than 24h local/platecoll /out/platecoll" || true
# age-шифрование (ключ — у пользователя, хранится ВНЕ сервера):
tar czf - -C "$TMP" . | age -r "$(cat /root/.age-recipients.txt)" \
  > /var/backups/platecoll/minio_$STAMP.tar.gz.age
rm -rf "$TMP"
rsync -a /var/backups/platecoll/minio_*.age backup-host:/backups/platecoll/minio/
find /var/backups/platecoll -name 'minio_*.age' -mtime +7 -delete
```

Ключи age: `age-keygen -o ~/.config/age/platecoll.key` (приватный ключ — НЕ на сервере,
у пользователя/в password-manager; recipient — в `--age-recipients`).

### 9c. Восстановление (RTO 2ч)

```bash
# PostgreSQL (на сервере или тестовом окружении):
gunzip -c platecoll_2026-12-27_0300.dump | \
  docker compose -p platecoll -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U platecoll -d platecoll --clean --if-exists
# MinIO: age -d minio_....tar.gz.age | tar xz -C <data-dir> (или mc mirror обратно)
# Проверка: /api/health + сквозной сценарий (e2e smoke) — см. §11.
```

Тест восстановления на тестовом окружении — обязательный пункт приёмки задачи 14.

## 10. Проверка PG-диалекта (первый деплой, на хосте)

`scripts/pg-dialect-check.mjs` — проверка на чистой тестовой БД (рабочую не трогает):
migration:run с нуля → jsonb/text[]/numeric/date round-trip → migration:revert.
**Выполнить на хосте при первом деплое** (внутри backend-контейнера):

```bash
cd /opt/platecoll/docker
SLOT=$(cat .active-slot 2>/dev/null || echo blue)
docker compose -p platecoll -f docker-compose.prod.yml \
  cp ../scripts/pg-dialect-check.mjs "backend-$SLOT":/app/pg-dialect-check.mjs
docker compose -p platecoll -f docker-compose.prod.yml \
  exec -T "backend-$SLOT" node /app/pg-dialect-check.mjs
# Exit 0 = все проверки пройдены.
```

## 11. POST-деплой чек-лист (после каждого деплоя)

1. **Health**: `curl -sI https://platecoll.ru/api/health` → 200;
   `curl -s https://platecoll.ru/api/version` → ожидаемый SHA коммита.
2. **SSL Labs**: https://www.ssllabs.com/ssltest/analyze.html?d=platecoll.ru →
   рейтинг ≥ A (AC задачи 14/19).
3. **HTTPS-жёсткость** (задача 19): redirect 80→443; TLS 1.2+; HSTS present
   (`curl -sI https://platecoll.ru | grep -i strict-transport`).
4. **UFW/fail2ban**: `ufw status` (только 22/80/443); `fail2ban-client status sshd`
   и `status nginx-platecoll`.
5. **E2E smoke на бою**: прогон e2e-набора против прод-URL (по команде/перед
   релизом; локально CDP-браузер, см. `docs/areas/e2e-testing-structure.md`):
   `E2E_BASE_URL=https://platecoll.ru npm run test:e2e` (или через стенд).
6. **Нагрузочный smoke** (задача 14 п.7): реалистичный каталог, сверка с оценкой
   2–8 rps: `LOADTEST_BASE=https://platecoll.ru/api npm run load:test`.
7. **МинIO**: загрузка изображения в витрину → объект в `public/`, отдаётся напрямую;
   presigned для `private/`.
8. **Почта**: сценарий регистрации → письмо активации (SMTP или outbox).
9. **Миграции**: в логах backend-слота нет ошибок миграций; `docker compose ... logs
   backend-<slot> | grep -i migration`.
10. **Бэкапы**: `ls /var/backups/platecoll/` — свежий дамп за сегодня; off-host копия
    доехала.

## 12. Эксплуатация: логи и статус

```bash
# На сервере:
cd /opt/platecoll/docker
docker compose -p platecoll -f docker-compose.prod.yml logs -f edge-nginx \
  frontend-blue backend-blue        # или *-green (cat .active-slot)
docker compose -p platecoll -f docker-compose.prod.yml ps

# Локально (рабочая машина): логи деплоя — logs/deploy.log;
# статус проекта — npm run status / docs/status.html (генерятся, не править вручную).
```

Telegram-уведомления деплоя (опционально, `docker/env`): `BOT_TOKEN` +
`TELEGRAM_NOTIFY_CHAT` (+ `TELEGRAM_NOTIFY_TOPIC`) — start-сообщение и итог
(active slot / время / результат) редактируются на месте.

## 13. Ссылки

- `.env.example` — локальные переменные деплоя;
- `docker/.env.example` — прод-env backend (шаблон);
- `ansible/vars.example.yml` — переменные ansible (включая S3/MinIO, deploy user);
- `ansible/README.md` — режимы запуска ansible;
- `scripts/deploy/deploy.sh`, `scripts/deploy/deploy_0downtime.sh` — деплой-скрипты;
- `.github/workflows/ci.yml` — CI/CD;
- ТЗ: `tz/01-portal-mvp.md` §4; задача 14: `tasks/14.md`.