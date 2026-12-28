#!/usr/bin/env bash
# =============================================================================
# deploy_0downtime.sh — деплой без простоя (blue-green, GHCR + веса upstream).
#
# Адаптация каркасного docker/deploy_0downtime.sh под Platecoll (задача 14):
#   • образы только из GHCR (ghcr.io/escored1712/platecoll/*) — pull, сборка
#     на сервере отключена (образы собирает GitHub Actions, см. ci.yml);
#   • blue-green с ВЕСАМИ upstream (nginx upstream weights): канареечный
#     переключ через CANARY_WEIGHT, затем полный перевод на новый слот;
#   • миграции — ОТДЕЛЬНЫЙ шаг деплоя: `npx typeorm migration:run` внутри
#     backend-контейнера standby-слота ДО переключения трафика.
#
# Запускается НА СЕРВЕРЕ (ansible-роль app или вручную):
#   ./scripts/deploy/deploy_0downtime.sh <project_name> [--pull]
#
# Схема (см. docker/docker-compose.prod.yml):
#   nginx-proxy → edge-nginx → frontend-<slot> ← backend-<slot> (слот целиком)
#   postgres / minio — общие для обоих слотов.
#
# Алгоритм (пошагово):
#   1. Определяет активный слот (docker/.active-slot; по умолчанию blue).
#   2. Pull образов standby-слота из GHCR.
#   3. Поднимает postgres + minio + mc-инициализацию (идемпотентно).
#   4. Поднимает standby-слот, ждёт healthcheck backend/frontend.
#   5. Миграции в standby backend (отдельный шаг, до переключения).
#   6. Переключение upstream edge-nginx:
#        CANARY_WEIGHT<100 → веса new=CW / old=100-CW, soak, затем 100/0;
#        CANARY_WEIGHT=100 (default) → мгновенный полный перевод.
#   7. Верифицирует /api/health через edge-nginx (полный путь).
#   8. Останавливает старый слот (с задержкой OLD_SLOT_STOP_DELAY).
#   Любая ошибка → rollback upstream на активный слот + reload, старый жив.
#
# Переменные окружения (опционально, в docker/env):
#   CANARY_WEIGHT     — вес нового слота на канареечной фазе (0-100; default 100
#                       = без канареи, мгновенный полный перевод);
#   CANARY_SOAK       — пауза между канареей и полным переводом, сек (default 0);
#   OLD_SLOT_STOP_DELAY — пауза перед остановкой старого слота, сек (default 10);
#   FRONTEND_IMAGE / BACKEND_IMAGE — теги образов GHCR (рендерит ansible в
#                       docker/.env из vars.yml frontend_image/backend_image).
#
# Telegram-уведомления: если в docker/env заданы BOT_TOKEN и
# TELEGRAM_NOTIFY_CHAT (опционально TELEGRAM_NOTIFY_TOPIC) — присылает
# start-сообщение и редактирует его в итог. Не заданы — молча пропускаются.
# =============================================================================
set -euo pipefail

MODE="pull"
PROJECT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --build) echo "✗ --build отключён: GHCR-поток (образы собирает CI)." >&2; exit 1 ;;
    --pull)  MODE="pull" ;;
    -*) echo "✗ Неизвестный флаг: $1" >&2; exit 1 ;;
    *)  PROJECT="$1" ;;
  esac
  shift
done
[ -n "$PROJECT" ] || { echo "Usage: $0 <project_name> [--pull]" >&2; exit 1; }

# Compose-каталог: скрипт живёт в scripts/deploy/, compose+env+runtime — в docker/.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../../docker"

COMPOSE="docker compose -p $PROJECT -f docker-compose.prod.yml"
STATE_FILE="./.active-slot"
UPSTREAM_FILE="./nginx/runtime/upstream-frontend.conf"
CANARY_WEIGHT="${CANARY_WEIGHT:-100}"
CANARY_SOAK="${CANARY_SOAK:-0}"
OLD_SLOT_STOP_DELAY="${OLD_SLOT_STOP_DELAY:-10}"
HEALTH_RETRIES=60
HEALTH_SLEEP=2

case "$CANARY_WEIGHT" in
  ''|*[!0-9]*) echo "✗ CANARY_WEIGHT должен быть числом 0-100" >&2; exit 1 ;;
esac
[ "$CANARY_WEIGHT" -le 100 ] || { echo "✗ CANARY_WEIGHT > 100" >&2; exit 1; }

# --- Telegram ---
env_val() { grep -m1 -E "^$1=" ./env 2>/dev/null | cut -d= -f2- || true; }
BOT_TOKEN="$(env_val BOT_TOKEN)"
NOTIFY_CHAT="$(env_val TELEGRAM_NOTIFY_CHAT)"
NOTIFY_TOPIC="$(env_val TELEGRAM_NOTIFY_TOPIC)"
CAN_SEND=0
if [ -n "$BOT_TOKEN" ] && [ -n "$NOTIFY_CHAT" ]; then CAN_SEND=1; fi

tg_send() {
  [ "$CAN_SEND" = 1 ] || return 0
  local msg_id
  msg_id=$(curl -s -X POST "https://api.telegram.org/bot${BOT_TOKEN}/sendMessage" \
    -d chat_id="$NOTIFY_CHAT" \
    ${NOTIFY_TOPIC:+-d message_thread_id="$NOTIFY_TOPIC"} \
    -d parse_mode="HTML" \
    -d disable_web_page_preview=true \
    --data-urlencode "text=$1" 2>/dev/null) || return 0
  echo "$msg_id" | grep -o '"message_id":[0-9]*' | cut -d: -f2 || true
}

tg_edit() {
  [ "$CAN_SEND" = 1 ] || return 0
  [ -n "$1" ] || return 0
  curl -s -X POST "https://api.telegram.org/bot${BOT_TOKEN}/editMessageText" \
    -d chat_id="$NOTIFY_CHAT" \
    ${NOTIFY_TOPIC:+-d message_thread_id="$NOTIFY_TOPIC"} \
    -d message_id="$1" \
    -d parse_mode="HTML" \
    -d disable_web_page_preview=true \
    --data-urlencode "text=$2" >/dev/null 2>&1 || true
}

tg_react() {
  [ "$CAN_SEND" = 1 ] || return 0
  curl -s -X POST "https://api.telegram.org/bot${BOT_TOKEN}/setMessageReaction" \
    -H "Content-Type: application/json" \
    -d "{\"chat_id\": \"$NOTIFY_CHAT\", \"message_id\": $1, \"reaction\": [{\"type\":\"emoji\",\"emoji\":\"$2\"}]}" \
    >/dev/null 2>&1 || true
}

START_TS="$(date +%s)"

# Инфо для Telegram: домен, SHA и сообщение коммита (APP_COMMIT_SHA/APP_COMMIT_MSG
# прокидываются CI/deploy.sh в docker/env; SHA — также из тега FRONTEND_IMAGE).
DEPLOY_DOMAIN="$(env_val VIRTUAL_HOST)"
DEPLOY_SHA="$(env_val APP_COMMIT_SHA)"
if [ -z "$DEPLOY_SHA" ]; then
  DEPLOY_SHA="$(env_val FRONTEND_IMAGE | sed 's/.*://')"
fi
DEPLOY_MSG="$(env_val APP_COMMIT_MSG)"
if [ ${#DEPLOY_MSG} -gt 20 ]; then DEPLOY_MSG="${DEPLOY_MSG:0:20}…"; fi
DEPLOY_INFO=""
tg_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
[ -n "$DEPLOY_DOMAIN" ] && DEPLOY_INFO="<b>Домен:</b> $DEPLOY_DOMAIN
"
if [ -n "$DEPLOY_SHA" ]; then
  DEPLOY_INFO="${DEPLOY_INFO}<b>Коммит:</b> $DEPLOY_SHA"
  [ -n "$DEPLOY_MSG" ] && DEPLOY_INFO="${DEPLOY_INFO} ($(tg_escape "$DEPLOY_MSG"))"
  DEPLOY_INFO="${DEPLOY_INFO}
"
fi
TEXT="<b>Deploy $PROJECT</b>
${DEPLOY_INFO}"
TG_MSG_ID="$(tg_send "$TEXT")"

# --- Слоты ---
# write_upstream <new_slot> <old_slot> <new_weight>
# new_weight=100 → один server (полный перевод; weight по умолчанию = 1);
# new_weight<100 → канарея: weights new=CW, old=100-CW (nginx round-robin).
write_upstream() {
  cat > "$UPSTREAM_FILE" <<EOF
# Управляется скриптом деплоя scripts/deploy/deploy_0downtime.sh (blue/green).
# НЕ редактируйте вручную — переключается при каждом деплое.
upstream app_frontend {
EOF
  if [ "$3" = "100" ]; then
    echo "    server frontend-$1:3000;" >> "$UPSTREAM_FILE"
  else
    echo "    server frontend-$1:3000 weight=$3;" >> "$UPSTREAM_FILE"
    echo "    server frontend-$2:3000 weight=$((100 - $3));" >> "$UPSTREAM_FILE"
  fi
  echo "    keepalive 64;" >> "$UPSTREAM_FILE"
  echo "}" >> "$UPSTREAM_FILE"
}

# reload_nginx — nginx -t + reload с ретраями (контейнер может быть в рестарт-лупе).
reload_nginx() {
  local ok=0 i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if $COMPOSE exec -T edge-nginx nginx -t >/dev/null 2>&1; then ok=1; break; fi
    sleep 2
  done
  [ "$ok" = "1" ] || { echo "✗ nginx -t упал" >&2; return 1; }
  ok=0
  for i in 1 2 3 4 5 6; do
    if $COMPOSE exec -T edge-nginx nginx -s reload >/dev/null 2>&1; then ok=1; break; fi
    sleep 5
  done
  [ "$ok" = "1" ] || { echo "✗ nginx -s reload упал" >&2; return 1; }
}

# verify_edge — /api/health через edge-nginx (полный путь edge→frontend→backend).
verify_edge() {
  local i
  for i in $(seq 1 10); do
    if $COMPOSE exec -T edge-nginx wget --no-verbose --tries=1 --spider \
        http://127.0.0.1/api/health >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

ACTIVE_SLOT="blue"
if [ -f "$STATE_FILE" ]; then ACTIVE_SLOT="$(tr -d '[:space:]' < "$STATE_FILE")"; fi
case "$ACTIVE_SLOT" in
  blue)  STANDBY_SLOT="green" ;;
  green) STANDBY_SLOT="blue" ;;
  *) echo "⚠  Некорректное значение $STATE_FILE ('$ACTIVE_SLOT') — считаю активным blue"
     ACTIVE_SLOT="blue"; STANDBY_SLOT="green" ;;
esac
# Первый деплой на пустом сервере: оба слота ещё не поднимались.
BOOTSTRAP=0
[ -f "$STATE_FILE" ] || BOOTSTRAP=1

echo "→ Активный слот: $ACTIVE_SLOT (bootstrap: $BOOTSTRAP)"
echo "→ Новый слот:   $STANDBY_SLOT (режим: $MODE, GHCR pull)"
echo "→ Канарея:      weight=$CANARY_WEIGHT (soak ${CANARY_SOAK}s)"

set +e
fail_deploy() {
  echo "✗ $1" >&2
  # Rollback: upstream на работающий слот. На bootstrap 'активного' слота нет —
  # пишем standby, который реально жив.
  if [ "$BOOTSTRAP" = "1" ]; then ROLLBACK_SLOT="$STANDBY_SLOT"; else ROLLBACK_SLOT="$ACTIVE_SLOT"; fi
  echo "→ Rollback: возвращаю upstream на слот $ROLLBACK_SLOT" >&2
  write_upstream "$ROLLBACK_SLOT" "$ROLLBACK_SLOT" 100
  reload_nginx || true
  DURATION_MIN=$(( ($(date +%s) - START_TS) / 60 ))
  tg_edit "$TG_MSG_ID" "${TEXT}

<b>❌ Деплой FAILED</b>
<code>$1</code>

<i>Через ${DURATION_MIN} мин</i>·Active slot: $ACTIVE_SLOT (не менялся)"
  exit 1
}
set -e

wait_health() {
  # wait_health <service> — docker healthcheck статуса healthy
  local service="$1" i cid status
  for i in $(seq 1 "$HEALTH_RETRIES"); do
    cid="$($COMPOSE ps -q "$service" 2>/dev/null | head -n 1)"
    if [ -n "$cid" ]; then
      status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
      if [ "$status" = "healthy" ]; then
        echo "→ $service: healthy"
        return 0
      fi
    fi
    sleep "$HEALTH_SLEEP"
  done
  echo "✗ $service не стал healthy за $((HEALTH_RETRIES * HEALTH_SLEEP))с (status: ${status:-нет контейнера})" >&2
  return 1
}

# --- 1. Образы standby-слота из GHCR ---
echo "→ Pull образов слота $STANDBY_SLOT из GHCR..."
$COMPOSE pull "frontend-$STANDBY_SLOT" "backend-$STANDBY_SLOT" \
  || fail_deploy "Не удалось pull образов слота $STANDBY_SLOT из GHCR"

# --- 2. Общая инфраструктура: postgres (идемпотентно) ---
echo "→ Postgres (up -d)..."
$COMPOSE up -d postgres || fail_deploy "Не поднялся postgres"
wait_health postgres || fail_deploy "Postgres не стал healthy"

# --- 3. MinIO + mc-инициализация (бакет, префиксы public/ private/) ---
echo "→ MinIO (up -d)..."
$COMPOSE up -d minio || fail_deploy "Не поднялся minio"
echo "→ MinIO init (mc: бакет + префиксы)..."
$COMPOSE rm -f minio-init >/dev/null 2>&1 || true
$COMPOSE up minio-init || fail_deploy "MinIO init (mc) завершился с ошибкой"

# --- 4. Поднимаем standby-слот ---
echo "→ Поднимаю слот $STANDBY_SLOT (backend + frontend)..."
$COMPOSE up -d "backend-$STANDBY_SLOT" "frontend-$STANDBY_SLOT" \
  || fail_deploy "Не поднялись сервисы слота $STANDBY_SLOT"
wait_health "backend-$STANDBY_SLOT" || fail_deploy "backend-$STANDBY_SLOT не прошёл healthcheck"
wait_health "frontend-$STANDBY_SLOT" || fail_deploy "frontend-$STANDBY_SLOT не прошёл healthcheck"

# --- 5. Миграции — отдельный шаг ДО переключения трафика ---
# TypeORM CLI из production-образа (dist/ + node_modules/typeorm). Идемпотентно:
# migrationsRun на старте backend уже накатил pending-миграции — шаг явно
# подтверждает состояние и даёт чёткую точку отказа (ошибка → rollback).
echo "→ Миграции в слоте $STANDBY_SLOT (migration:run)..."
$COMPOSE exec -T "backend-$STANDBY_SLOT" \
  npx typeorm migration:run -d apps/backend/dist/data-source.js \
  || fail_deploy "migration:run провалился в слоте $STANDBY_SLOT"

# --- 6. Переключение upstream ---
if [ "$BOOTSTRAP" = "1" ]; then
  # Bootstrap: edge-nginx не должен стартовать с upstream на ещё не поднятый...
  # слот — пишем полный перевод на standby ДО старта edge.
  echo "→ Bootstrap: upstream → слот $STANDBY_SLOT (до старта edge-nginx)..."
  write_upstream "$STANDBY_SLOT" "$STANDBY_SLOT" 100
  echo "→ Edge-nginx (первый старт, --force-recreate)..."
  $COMPOSE up -d --force-recreate edge-nginx \
    || fail_deploy "Не поднялся edge-nginx (bootstrap)"
else
  echo "→ Edge-nginx (up -d, идемпотентно)..."
  $COMPOSE up -d edge-nginx || fail_deploy "Не поднялся edge-nginx"

  if [ "$CANARY_WEIGHT" != "100" ]; then
    # Канареечная фаза: веса new=CW / old=100-CW. Верификация через edge —
    # best-effort (часть запросов уходит на старый слот); контейнерный
    # healthcheck нового слота уже пройден на шаге 4.
    echo "→ Канарея: upstream new=$STANDBY_SLOT weight=$CANARY_WEIGHT, old=$ACTIVE_SLOT weight=$((100 - CANARY_WEIGHT))..."
    write_upstream "$STANDBY_SLOT" "$ACTIVE_SLOT" "$CANARY_WEIGHT"
    reload_nginx || fail_deploy "nginx reload упал на канареечной фазе"
    verify_edge || fail_deploy "Канареечный слот $STANDBY_SLOT не верифицируется через edge"
    if [ "$CANARY_SOAK" -gt 0 ] 2>/dev/null; then
      echo "→ Soak ${CANARY_SOAK}s (канарея)..."
      sleep "$CANARY_SOAK"
    fi
  fi

  # Полный перевод: один server (weight=100 по умолчанию nginx).
  echo "→ Переключаю upstream edge-nginx на слот $STANDBY_SLOT (100%)..."
  write_upstream "$STANDBY_SLOT" "$ACTIVE_SLOT" 100
  reload_nginx || fail_deploy "nginx reload упал после переключения upstream"
fi

# --- 7. Верификация полного пути edge-nginx → frontend → backend ---
if verify_edge; then
  echo "→ Верификация нового слота: OK (/api/health через edge-nginx)"
else
  fail_deploy "Новый слот $STANDBY_SLOT не прошёл верификацию через edge-nginx"
fi

# --- 8. Фиксируем состояние ---
echo "$STANDBY_SLOT" > "$STATE_FILE"

# --- 9. Останавливаем старый слот ---
if [ "$BOOTSTRAP" = "1" ]; then
  echo "→ Bootstrap: старый слот не останавливаю"
else
  if [ "$OLD_SLOT_STOP_DELAY" -gt 0 ] 2>/dev/null; then
    echo "→ Пауза ${OLD_SLOT_STOP_DELAY}с перед остановкой старого слота $ACTIVE_SLOT..."
    sleep "$OLD_SLOT_STOP_DELAY"
  fi
  echo "→ Останавливаю слот $ACTIVE_SLOT..."
  $COMPOSE stop "backend-$ACTIVE_SLOT" "frontend-$ACTIVE_SLOT" \
    || fail_deploy "Не удалось остановить старый слот $ACTIVE_SLOT"
fi

# --- 10. Легаси-контейнеры миграции на blue-green ---
# Контейнеры frontend/backend старой (до-blue-green) схемы: nginx-proxy может
# продолжать маршрутизировать домен на них (двойной VIRTUAL_HOST). best-effort.
for legacy in frontend backend; do
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
                     --filter "label=com.docker.compose.service=$legacy")"
  if [ -n "$ids" ]; then
    echo "→ Удаляю легаси-контейнер '$legacy' (старая схема, до blue-green)..."
    docker rm -f $ids >/dev/null 2>&1 || true
  fi
done

END_TS=$(date +%s)
DURATION_MIN=$(( (END_TS - START_TS) / 60 ))
FINISH_TIME="$(date +%H:%M:%S)"

tg_react "$TG_MSG_ID" "👍"
tg_edit "$TG_MSG_ID" "${TEXT}

<b>Active slot:</b> ${STANDBY_SLOT}
<b>Stopped slot:</b> ${ACTIVE_SLOT}
<b>Finish:</b> ${FINISH_TIME} (${DURATION_MIN} мин)"

# --- 11. Фиксация версии: REVISION для sync-check (задача A5) ---
# Скрипт исполняется НА СЕРВЕРЕ, локальный git недоступен — берём SHA коммита
# из docker/env (APP_COMMIT_SHA прокинул CI/deploy.sh; fallback — тег образа).
if [ -n "$DEPLOY_SHA" ]; then
  REVISION_FILE="$SCRIPT_DIR/../../REVISION"
  printf '%s %s\n' "$DEPLOY_SHA" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$REVISION_FILE"
  echo "→ REVISION записан: $DEPLOY_SHA → $REVISION_FILE"
else
  echo "⚠  APP_COMMIT_SHA не задан — REVISION не записываю (sync-check увидит старую версию)"
fi

echo "✅ Деплой без простоя завершён. Активный слот: $STANDBY_SLOT"