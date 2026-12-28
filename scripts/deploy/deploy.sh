#!/usr/bin/env bash
# =============================================================================
# deploy.sh — локальный деплой Platecoll на сервер (GHCR-поток, задача 14).
#
# Адаптация каркасного legacy/deploy.sh + legacy/deploy_local.sh:
#   • образы берутся из GHCR (ghcr.io/escored1712/platecoll/*) — сервер НЕ
#     собирает образы, только pull (сборка — GitHub Actions, см. ci.yml);
#   • docker login ghcr.io на сервере по GITHUB_TOKEN (PAT read:packages);
#     без токена — предполагается публичный репозиторий / уже выполненный login;
#   • MinIO root-креды генерируются и персистятся в .app.minio (если S3_* не
#     заданы в .env);
#   • деплой без простоя — scripts/deploy/deploy_0downtime.sh (blue-green,
#     веса upstream, миграции отдельным шагом).
#
# Поток:
#   1. Читает .env (SSH + DOMAIN + бренд + admin; секреты генерируются на сервере).
#   2. SSH по ключу через системный ssh-agent (askpass — для_ci/агентов без tty).
#   3. На сервере с нуля ставит ansible (+ python3); Docker ставит ansible (роль deps).
#   4. Локально: docker login ghcr.io (если задан GITHUB_TOKEN) на сервере.
#   5. Собирает tar.gz исходников + deploy-env.sh (переменные из .env),
#      через sftp заливает архив и env-файл на сервер, распаковывает в PROJECT_DIR.
#   6. На сервере: .app.secrets (db_password, jwt_secret) + .app.minio (MinIO
#      root-креды), если нет; собирает ansible/vars.yml (включая GHCR-образы)
#      и запускает ansible-playbook (deps → proxy → deploy → healthcheck).
#
# Требования локально: bash, ssh, sftp, ssh-add, tar.
# Требования в .env: SSH_HOST, SSH_USER, SSH_KEY, DOMAIN, LETSENCRYPT_EMAIL,
#   ADMIN_PASSWORD, PROJECT_NAME. Опционально: SSH_PORT, GITHUB_TOKEN,
#   GITHUB_USER, IMAGE_TAG, DB_NAME, S3_PUBLIC_URL, EXTRA_DEPLOY_ENV_VARS.
#
# Запуск:  bash scripts/deploy/deploy.sh
# =============================================================================
set -euo pipefail

ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/../.." >/dev/null 2>&1 && pwd )"
cd "$ROOT"

# --- Дублируем весь вывод в logs/deploy.log (и в stdout) ---
mkdir -p "$ROOT/logs"
LOG_FILE="$ROOT/logs/deploy.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# --- Маркер окончания деплоя (trap EXIT): агент может ждать строку
# DEPLOY-FINISHED (успех) или DEPLOY-FAILED (ошибка) в stdout или logs/deploy.log ---
SSH_AGENT_LOCAL_PID=""
cleanup_ssh_agent() {
  if [ -n "${SSH_AGENT_LOCAL_PID:-}" ]; then
    kill "$SSH_AGENT_LOCAL_PID" 2>/dev/null || true
    SSH_AGENT_LOCAL_PID=""
  fi
}
deploy_exit_marker() {
  local code=$?
  cleanup_ssh_agent
  if [ "$code" = "0" ]; then
    echo "### DEPLOY-FINISHED: deploy.sh завершился успешно (exit 0) ###"
  else
    echo "### DEPLOY-FAILED: deploy.sh завершился с ошибкой (exit $code) ###"
  fi
}
trap deploy_exit_marker EXIT

echo ""
echo "===== deploy.sh — $(date '+%Y-%m-%d %H:%M:%S') ====="

# --- 1. .env ---
if [ ! -f .env ]; then
  echo "✗ Нет .env в корне. Выполните: cp .env.example .env — и заполните." >&2
  exit 1
fi
set -a; source ./.env; set +a

# Приоритет источников: корневой .env → apps/backend/.env.local (gitignored,
# локальные креды S3/MinIO — переиспользуем для деплоя без дублирования).
if [ -f apps/backend/.env.local ]; then
  echo "→ Подхватываю переопределения из apps/backend/.env.local (S3/MinIO и т.п.)"
  set -a; source apps/backend/.env.local; set +a
fi

: "${SSH_HOST:?✗ SSH_HOST не задан в .env}"
: "${SSH_USER:?✗ SSH_USER не задан в .env}"
: "${DOMAIN:?✗ DOMAIN не задан в .env}"
: "${LETSENCRYPT_EMAIL:?✗ LETSENCRYPT_EMAIL не задан в .env}"
: "${ADMIN_PASSWORD:?✗ ADMIN_PASSWORD не задан в .env}"
: "${SSH_KEY:?✗ deploy.sh работает по ключу — задайте SSH_KEY в .env}"
SSH_PORT="${SSH_PORT:-22}"
ADMIN_LOGIN="${ADMIN_LOGIN:-admin}"
BRAND_TITLE="${BRAND_TITLE:-Platecoll}"
BRAND_FAVICON_URL="${BRAND_FAVICON_URL:-/favicon.svg}"
# PROJECT_NAME — слаг проекта (исходники → /opt/<PROJECT_NAME>, контейнеры/тома
# с префиксом <PROJECT_NAME>). Без дефолта — форки задают свой слаг.
: "${PROJECT_NAME:?✗ PROJECT_NAME не задан в .env — укажите слаг проекта (напр. platecoll)}"
PROJECT_DIR="${PROJECT_DIR:-/opt/$PROJECT_NAME}"
ARCHIVE_PATH="${ARCHIVE_PATH:-/opt/$PROJECT_NAME.tar.gz}"
PROXY_DIR="${PROXY_DIR:-/opt/nginx-proxy}"

# --- GHCR: образы + тег ---
GHCR_REGISTRY="${GHCR_REGISTRY:-ghcr.io}"
GHCR_NS="${GHCR_NS:-escored1712/platecoll}"
# Тег по умолчанию — короткий SHA текущего коммита (схема каркаса IMAGE_SHA).
if [ -z "${IMAGE_TAG:-}" ]; then
  IMAGE_TAG="$(git rev-parse --short=8 HEAD 2>/dev/null || echo latest)"
fi
FRONTEND_IMAGE="$GHCR_REGISTRY/$GHCR_NS/frontend:$IMAGE_TAG"
BACKEND_IMAGE="$GHCR_REGISTRY/$GHCR_NS/backend:$IMAGE_TAG"
GITHUB_USER="${GITHUB_USER:-eSCOREd1712}"
# Имя БД: по умолчанию = PROJECT_NAME (Platecoll: БД platecoll).
DB_NAME="${DB_NAME:-$PROJECT_NAME}"

echo "→ Деплой $DOMAIN на $SSH_USER@$SSH_HOST:$SSH_PORT"
echo "  проект:   $PROJECT_NAME → $PROJECT_DIR"
echo "  образы:   $FRONTEND_IMAGE"
echo "            $BACKEND_IMAGE"

# --- Best-effort проверка DNS: DOMAIN должен указывать на SSH_HOST ---
PY="$(command -v python || command -v python3 || true)"
if [ -n "$PY" ]; then
  RESOLVED="$("$PY" -c "import socket,sys
try:
    print(socket.gethostbyname(sys.argv[1]))
except Exception:
    print('')
" "$DOMAIN" 2>/dev/null || true)"
  if [ -n "$RESOLVED" ] && [ "$RESOLVED" != "$SSH_HOST" ]; then
    echo "⚠  ВНИМАНИЕ: $DOMAIN резолвится в '$RESOLVED', а не в '$SSH_HOST'." >&2
    echo "   Let's Encrypt не выпустит сертификат — поправьте DNS A-запись." >&2
    echo "   Продолжить? (y/N)"; read -r ANS </dev/tty
    [ "$ANS" = "y" ] || { echo "Остановлено."; exit 1; }
  elif [ -n "$RESOLVED" ]; then
    echo "→ DNS OK: $DOMAIN → $RESOLVED"
  fi
fi

# --- 2. SSH-бинари: предпочтение Windows OpenSSH (System32), иначе PATH ---
SSH_BIN="ssh"; SFTP_BIN="sftp"; SSHADD_BIN="ssh-add"
if [ -x /c/Windows/System32/OpenSSH/ssh.exe ]; then
  SSH_BIN=/c/Windows/System32/OpenSSH/ssh.exe
  SFTP_BIN=/c/Windows/System32/OpenSSH/sftp.exe
  SSHADD_BIN=/c/Windows/System32/OpenSSH/ssh-add.exe
fi

# Ключ в агенте? Если нет — добавляем через SSH_ASKPASS (без tty — для CI/агентов)
# либо интерактивно (fallback при наличии tty).
if ! "$SSHADD_BIN" -l >/dev/null 2>&1; then
  if [ -n "${SSH_KEY_PASSPHRASE:-}" ]; then
    echo "→ В ssh-agent нет ключей — поднимаю локальный ssh-agent + SSH_ASKPASS (без tty)..."
    # Локальный ssh-agent (гасится trap'ом на выходе)
    eval "$(ssh-agent -s)" >/dev/null 2>&1
    SSH_AGENT_LOCAL_PID="${SSH_AGENT_PID:-}"
    # Askpass-хелпер: отдаёт passphrase ИЗ ENV при каждом запросе — никогда не
    # попадает ни в argv, ни на диск (quoted heredoc → литерал $SSH_KEY_PASSPHRASE).
    ASKPASS_SCRIPT="$(mktemp)"
    cat > "$ASKPASS_SCRIPT" <<'ASKPASS_EOF'
#!/bin/sh
printf '%s' "$SSH_KEY_PASSPHRASE"
ASKPASS_EOF
    chmod +x "$ASKPASS_SCRIPT"
    SSH_KEY_PASSPHRASE="$SSH_KEY_PASSPHRASE" \
      SSH_ASKPASS="$ASKPASS_SCRIPT" \
      SSH_ASKPASS_REQUIRE=force \
      DISPLAY=":0" \
      "$SSHADD_BIN" "$SSH_KEY" </dev/null >/dev/null || {
      echo "✗ Не удалось загрузить ключ $SSH_KEY через ssh-agent (SSH_ASKPASS)" >&2
      rm -f "$ASKPASS_SCRIPT"
      exit 1
    }
    rm -f "$ASKPASS_SCRIPT"
  elif [ -t 0 ]; then
    echo "→ В ssh-agent нет ключей — добавляю $SSH_KEY (passphrase спросится один раз)..."
    "$SSHADD_BIN" "$SSH_KEY" </dev/tty || { echo "✗ Не удалось загрузить ключ $SSH_KEY" >&2; exit 1; }
  else
    echo "✗ Ключ не в агенте, нет tty и не задан SSH_KEY_PASSPHRASE в .env —" >&2
    echo "  деплой из CI/агента невозможен. Задайте SSH_KEY_PASSPHRASE в .env." >&2
    exit 1
  fi
else
  echo "→ ssh-agent уже содержит ключи — подключение без запроса passphrase."
fi

SSH_BASE=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -p "$SSH_PORT")
SFTP_BASE=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -P "$SSH_PORT")
SSH_CMD=("$SSH_BIN" "${SSH_BASE[@]}" "${SSH_USER}@${SSH_HOST}")

# --- 3. Установка ansible на сервере (с нуля) + GHCR login ---
echo "→ Установка ansible на сервере (если нет) + docker login GHCR..."
"${SSH_CMD[@]}" bash -s <<REMOTE_PREP
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v ansible-playbook >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y ansible python3
fi
ansible-playbook --version | head -1
# GHCR login (приватный образ): токен через stdin — никогда не попадает в argv.
if [ -n "${GITHUB_TOKEN:-}" ]; then
  if printf '%s' "${GITHUB_TOKEN}" | docker login "$GHCR_REGISTRY" -u "${GITHUB_USER}" --password-stdin >/dev/null; then
    echo "OK ghcr login ($GHCR_REGISTRY, user ${GITHUB_USER})"
  else
    echo "✗ docker login ghcr.io провалился" >&2
    exit 1
  fi
else
  echo "⚠  GITHUB_TOKEN не задан — пропускаю docker login ghcr.io"
  echo "   (нужен для приватных образов; либо выполните login на сервере руками)"
fi
echo "OK prep"
REMOTE_PREP

# --- Экранирование значений для двойных кавычек в env-файле ---
eq() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//\$/\\\$}"
  s="${s//\`/\\\`}"
  printf '"%s"' "$s"
}

# --- 4. Сборка архива исходников + deploy-env.sh локально ---
echo "→ Сборка архива исходников (тег образов: $IMAGE_TAG)..."
ARCHIVE_LOCAL="/tmp/${PROJECT_NAME}.tar.gz"
DEPLOY_ENV_LOCAL="/tmp/${PROJECT_NAME}-deploy-env.sh"
rm -f "$ARCHIVE_LOCAL" "$DEPLOY_ENV_LOCAL"
# Якорь './' обязателен: без него GNU tar матчит --exclude по любому пути.
tar --exclude=node_modules \
    --exclude=.git \
    --exclude='*.tsbuildinfo' \
    --exclude='./dist' \
    --exclude='./logs' \
    --exclude='./data' \
    --exclude='./playwright-report' \
    --exclude='./test-results' \
    --exclude='./apps/frontend/.nuxt' \
    --exclude='./apps/frontend/.output' \
    --exclude='./.env' \
    --exclude='./.env.local' \
    --exclude='./.app.secrets' \
    --exclude='./.app.s3' \
    --exclude='./.app.minio' \
    --exclude='./deploy-vars.yml' \
    --exclude='./.envs' \
    --exclude='./scripts/.test-credentials.local.json' \
    --exclude='./.agent-status.env' \
    --exclude='./tmp' \
    --exclude='./legacy' \
    --exclude='./archive' \
    -czf "$ARCHIVE_LOCAL" -C "$ROOT" .
echo "   архив: $(du -h "$ARCHIVE_LOCAL" | cut -f1)"

# SHA + сообщение коммита — для Telegram-уведомлений деплоя и /api/version.
APP_COMMIT_SHA="${APP_COMMIT_SHA:-$IMAGE_TAG}"
if [ -z "${APP_COMMIT_MSG:-}" ]; then
  APP_COMMIT_MSG="$(git show -s --pretty=%s "$IMAGE_TAG^{commit}" 2>/dev/null || echo "")"
fi

# Файл с деплой-переменными (значения из .env). Заливается на сервер и source-ится
# там — кавычки/пробелы не теряются при передаче через ssh.
cat > "$DEPLOY_ENV_LOCAL" <<EOF
export DOMAIN=$(eq "$DOMAIN")
export LETSENCRYPT_EMAIL=$(eq "$LETSENCRYPT_EMAIL")
export BRAND_TITLE=$(eq "$BRAND_TITLE")
export BRAND_FAVICON_URL=$(eq "$BRAND_FAVICON_URL")
export ADMIN_LOGIN=$(eq "$ADMIN_LOGIN")
export ADMIN_PASSWORD=$(eq "$ADMIN_PASSWORD")
export PROJECT_NAME=$(eq "$PROJECT_NAME")
export PROJECT_DIR=$(eq "$PROJECT_DIR")
export ARCHIVE_PATH=$(eq "$ARCHIVE_PATH")
export PROXY_DIR=$(eq "$PROXY_DIR")
export SSH_HOST=$(eq "$SSH_HOST")
export FRONTEND_IMAGE=$(eq "$FRONTEND_IMAGE")
export BACKEND_IMAGE=$(eq "$BACKEND_IMAGE")
export APP_COMMIT_SHA=$(eq "$APP_COMMIT_SHA")
export APP_COMMIT_MSG=$(eq "$APP_COMMIT_MSG")
EOF

# Дополнительно прокидываемые переменные (S3/PUBLIC_BASE_URL и т.п.) — отдельным
# циклом: значения из .env и apps/backend/.env.local. Форк расширяет список через
# EXTRA_DEPLOY_ENV_VARS в .env.
S3_ENV_VARS="S3_ENDPOINT S3_PUBLIC_URL S3_REGION S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY S3_KEY_PREFIX S3_UPLOAD_EXPIRES S3_DOWNLOAD_EXPIRES S3_CROPPED_SUBFOLDER S3_CROPPED_TTL_DAYS S3_IMAGE_MAX_DIM S3_PRESIGN_VARIANT_EXPIRES"
EXTRA_ENV_VARS="PUBLIC_BASE_URL MOCK_TELEGRAM_POST_URL ${EXTRA_DEPLOY_ENV_VARS:-}"
EXTRA_ENV_KEYS=""
for _v in $S3_ENV_VARS $EXTRA_ENV_VARS; do
  # Пустые значения НЕ экспортируем: иначе extra_env затрёт сгенерированные/
  # дефолтные значения в docker/env (env.j2 рендерит extra_env после своих блоков).
  [ -n "${!_v:-}" ] || continue
  case " $EXTRA_ENV_KEYS " in
    *" $_v "*) ;;
    *) EXTRA_ENV_KEYS="$EXTRA_ENV_KEYS $_v" ;;
  esac
  echo "export $_v=$(eq "${!_v:-}")" >> "$DEPLOY_ENV_LOCAL"
done
# SHA/сообщение коммита — всегда в extra_env (для Telegram-уведомлений деплоя).
EXTRA_ENV_KEYS="$EXTRA_ENV_KEYS APP_COMMIT_SHA APP_COMMIT_MSG"
echo "export EXTRA_ENV_KEYS=\"$EXTRA_ENV_KEYS\"" >> "$DEPLOY_ENV_LOCAL"

# Windows sftp.exe не понимает MSYS-пути (/tmp/...) — конвертируем.
ARCHIVE_LOCAL_WIN="$(cygpath -m "$ARCHIVE_LOCAL" 2>/dev/null || echo "$ARCHIVE_LOCAL")"
DEPLOY_ENV_WIN="$(cygpath -m "$DEPLOY_ENV_LOCAL" 2>/dev/null || echo "$DEPLOY_ENV_LOCAL")"

# --- 5. Заливка архива + deploy-env.sh через sftp ---
echo "→ Загрузка архива + env на сервер..."
"$SFTP_BIN" "${SFTP_BASE[@]}" -b - "${SSH_USER}@${SSH_HOST}" <<SFTP_EOF
put "$ARCHIVE_LOCAL_WIN" "$ARCHIVE_PATH"
put "$DEPLOY_ENV_WIN" "/opt/.${PROJECT_NAME}-deploy-env.sh"
SFTP_EOF

# Файл содержит пароли/ключи — только владелец
"${SSH_CMD[@]}" "chmod 600 '/opt/.${PROJECT_NAME}-deploy-env.sh'"

# --- 6. Распаковка + секреты + vars.yml + ansible-playbook ---
echo "→ Распаковка, генерация секретов, запуск ansible-playbook..."
"${SSH_CMD[@]}" env PROJECT_NAME="$PROJECT_NAME" DB_NAME="$DB_NAME" bash -s <<'REMOTE_DEPLOY'
set -euo pipefail
# Деплой-переменные залиты через sftp (source-файл), не через ssh env —
# чтобы кавычки/пробелы в BRAND_TITLE и т.п. не терялись.
# PROJECT_NAME/DB_NAME переданы через ssh env (слаг без пробелов).
# shellcheck disable=SC1091
source "/opt/.${PROJECT_NAME}-deploy-env.sh"

PROJECT_DIR="${PROJECT_DIR:-/opt/${PROJECT_NAME}}"
ARCHIVE_PATH="${ARCHIVE_PATH:-/opt/${PROJECT_NAME}.tar.gz}"
DB_NAME="${DB_NAME:-$PROJECT_NAME}"

mkdir -p "$PROJECT_DIR"
echo "→ Распаковка архива в $PROJECT_DIR..."
tar -xzf "$ARCHIVE_PATH" -C "$PROJECT_DIR"
cd "$PROJECT_DIR"

# --- MinIO root-креды: env → .app.minio (персистентный кеш между деплоями) ---
# Приоритет: S3_ACCESS_KEY/S3_SECRET_KEY из .env → персист .app.minio → генерация.
if [ -n "${S3_ACCESS_KEY:-}" ] && [ -n "${S3_SECRET_KEY:-}" ]; then
  MINIO_AK="$S3_ACCESS_KEY"; MINIO_SK="$S3_SECRET_KEY"
  echo "→ MinIO креды: из .env (S3_ACCESS_KEY/S3_SECRET_KEY)"
elif [ -f .app.minio ]; then
  # shellcheck disable=SC1091
  set -a; source ./.app.minio; set +a
  MINIO_AK="$S3_ACCESS_KEY"; MINIO_SK="$S3_SECRET_KEY"
  echo "→ MinIO креды: кеш .app.minio"
else
  umask 077
  MINIO_AK="$(openssl rand -hex 10)"
  MINIO_SK="$(openssl rand -hex 20)"
  printf 'S3_ACCESS_KEY=%q\nS3_SECRET_KEY=%q\n' "$MINIO_AK" "$MINIO_SK" > .app.minio
  echo "→ MinIO креды: сгенерированы, персист в $PROJECT_DIR/.app.minio"
fi

# --- S3: персистентность между деплоями (.app.s3-кеш) — как в каркасе ---
S3_ENV_VARS="S3_ENDPOINT S3_PUBLIC_URL S3_REGION S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY S3_KEY_PREFIX S3_UPLOAD_EXPIRES S3_DOWNLOAD_EXPIRES S3_CROPPED_SUBFOLDER S3_CROPPED_TTL_DAYS S3_IMAGE_MAX_DIM S3_PRESIGN_VARIANT_EXPIRES"
S3_REQUIRED_VARS="S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY"
S3_COMPLETE=1
for _v in $S3_REQUIRED_VARS; do
  [ -n "${!_v:-}" ] || S3_COMPLETE=0
done
if [ "$S3_COMPLETE" = "1" ]; then
  umask 077
  : > .app.s3
  for _v in $S3_ENV_VARS; do
    printf 'export %s=%q\n' "$_v" "${!_v:-}" >> .app.s3
  done
  echo "→ S3-переменные закешированы в $PROJECT_DIR/.app.s3"
elif [ -f .app.s3 ]; then
  echo "→ S3_* в текущем деплое не заданы — переиспользую кеш .app.s3"
  # shellcheck disable=SC1091
  set -a; source ./.app.s3; set +a
else
  echo "→ S3 не настроен и кеша .app.s3 нет — приложение стартует без S3"
fi

# --- Авто-генерация .app.secrets (db_password, jwt_secret), если нет ---
if [ ! -f .app.secrets ]; then
  DBPW="$(openssl rand -hex 18)"
  JWT="$(openssl rand -hex 32)"
  umask 077
  printf 'db_password: "%s"\njwt_secret: "%s"\n' "$DBPW" "$JWT" > .app.secrets
  echo "→ Сгенерирован $PROJECT_DIR/.app.secrets (db_password, jwt_secret)"
else
  echo "→ .app.secrets уже есть — переиспользуем (секреты не перевыпускаются)"
fi

# --- Сборка ansible/vars.yml ---
umask 077
cat > ansible/vars.yml <<YML
server_ip: "$SSH_HOST"
domain: "$DOMAIN"
letsencrypt_email: "$LETSENCRYPT_EMAIL"
project_name: "$PROJECT_NAME"
project_dir: "$PROJECT_DIR"
archive_path: "$ARCHIVE_PATH"
proxy_dir: "$PROXY_DIR"
brand_title: "$BRAND_TITLE"
brand_favicon_url: "$BRAND_FAVICON_URL"
admin_login: "$ADMIN_LOGIN"
admin_password: "$ADMIN_PASSWORD"
db_username: "$PROJECT_NAME"
db_name: "$DB_NAME"
# GHCR-образы: роль app прокинет их в docker/.env (FRONTEND_IMAGE/BACKEND_IMAGE),
# deploy_0downtime.sh сделает pull (сервер не собирает образы).
frontend_image: "$FRONTEND_IMAGE"
backend_image: "$BACKEND_IMAGE"
# MinIO (бакет platecoll, префиксы public/ private/)
s3_access_key: "$MINIO_AK"
s3_secret_key: "$MINIO_SK"
s3_public_url: "${S3_PUBLIC_URL:-https://s3.$DOMAIN}"
YML
# --- Дополнительно прокидываемые переменные (extra_env) ---
yml_str() {
  local s="$2"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '%s: "%s"\n' "$1" "$s"
}
if [ -n "${EXTRA_ENV_KEYS:-}" ]; then
  cat >> ansible/vars.yml <<YML
extra_env:
YML
  for _v in ${EXTRA_ENV_KEYS:-}; do
    yml_str "$_v" "${!_v:-}" | sed 's/^/  /' >> ansible/vars.yml
  done
else
  printf 'extra_env: {}\n' >> ansible/vars.yml
fi
cat .app.secrets >> ansible/vars.yml
chmod 600 ansible/vars.yml

# --- Запуск ansible (deps: Docker, proxy: nginx-proxy+acme, deploy: app, healthcheck) ---
cd "$PROJECT_DIR/ansible"
echo "→ ansible-playbook playbook.yml -e @vars.yml"
ansible-playbook playbook.yml -e @vars.yml

echo "✅ Деплой завершён."

# Транзитные файлы с секретами удаляем: пересоздаются при каждом деплое.
# Остаются персистентные 0600-кешы .app.secrets/.app.s3/.app.minio.
rm -f "/opt/.${PROJECT_NAME}-deploy-env.sh" "$PROJECT_DIR/ansible/vars.yml"
REMOTE_DEPLOY

# --- 7. Финальная проверка ---
rm -f "$DEPLOY_ENV_LOCAL"
echo
echo "→ Проверка: https://$DOMAIN/api/health"
echo "  (сертификат может выпускаться до ~1 мин после первого запуска)"
HTTP_CODE="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 30 "https://$DOMAIN/api/health" 2>/dev/null || echo "000")"
echo "  HTTP $HTTP_CODE  (ожидается 200)"
echo "→ Логи на сервере: $SSH_BIN -p $SSH_PORT $SSH_USER@$SSH_HOST \"cd $PROJECT_DIR/docker && docker compose -p $PROJECT_NAME -f docker-compose.prod.yml logs -f edge-nginx frontend-blue backend-blue\" (или *-green-сервисы)"

# --- 8. Фиксация версии на сервере (REVISION) — сверка git↔сервер (задача A5) ---
# Best-effort: деплой уже успешен, сбой записи версии не валит деплой.
echo "→ Запись REVISION на сервере..."
if SYNC_SERVER="${SSH_USER}@${SSH_HOST}" SYNC_SSH_KEY="$SSH_KEY" SYNC_SSH_PORT="$SSH_PORT" \
     SYNC_REVISION_PATH="$PROJECT_DIR/REVISION" \
     bash "$ROOT/scripts/deploy/record-revision.sh"; then
  :
else
  echo "⚠  Не удалось записать REVISION — sync-check увидит старую версию на сервере" >&2
fi