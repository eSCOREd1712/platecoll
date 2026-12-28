#!/usr/bin/env bash
# =============================================================================
# backup.sh — ежедневный бэкап PostgreSQL + MinIO (ponytail-audit 2026-12-28, п.4).
#
# Запускается из cron (/etc/cron.d/platecoll-backup, ставит ansible app-роль,
# ежедневно в 04:00):
#   PROJECT_NAME=platecoll
#   0 4 * * * root /opt/platecoll/scripts/deploy/backup.sh
#
# Что делает:
#   1. pg_dump (custom format -Fc, сжатый) из контейнера postgres
#      → $BACKUP_DIR/pg/platecoll_<stamp>.dump (атомарно: .part → mv);
#   2. зеркало MinIO: mc cp --recursive всего бакета
#      → $BACKUP_DIR/minio/<stamp>/ (образ minio/mc уже подтянут minio-init);
#   3. ротация: хранить 7 дней (RPO 24ч — docs/deployment.md §9).
#
# Переменные (override через env cron-задания/ручного запуска):
#   PROJECT_NAME — имя compose-проекта (default: platecoll);
#   BACKUP_DIR   — каталог бэкапов (default: <project_dir>/backups,
#                  на проде = /opt/platecoll/backups);
#   BACKUP_LOG   — файл лога (default: /var/log/platecoll-backup.log; cron-строку
#                  поэтому НЕ перенаправляем — скрипт пишет лог сам).
# Креды (DB_USERNAME/DB_DATABASE/S3_ACCESS_KEY/S3_SECRET_KEY/S3_BUCKET) читаются
# из отрендеренного ansible docker/env — без source (файл может содержать что угодно).
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
ENV_FILE="$PROJECT_DIR/docker/env"
COMPOSE_FILE="$PROJECT_DIR/docker/docker-compose.prod.yml"
PROJECT_NAME="${PROJECT_NAME:-platecoll}"
BACKUP_DIR="${BACKUP_DIR:-$PROJECT_DIR/backups}"
BACKUP_LOG="${BACKUP_LOG:-/var/log/platecoll-backup.log}"
STAMP="$(date +%F_%H%M)"

# Самологирование: cron-строка короткая, весь вывод (stdout+stderr) — в лог.
mkdir -p "$(dirname "$BACKUP_LOG")" 2>/dev/null || true
exec >>"$BACKUP_LOG" 2>&1

log() { echo "[$(date '+%F %T')] $*"; }

# KEY=value из docker/env (head -n1: первый блоб победил бы при дублях).
env_get() { sed -n "s/^$1=//p" "$ENV_FILE" | head -n1; }

[ -f "$ENV_FILE" ] || { log "ERROR: нет $ENV_FILE (деплой не рендерил env?)"; exit 1; }
[ -f "$COMPOSE_FILE" ] || { log "ERROR: нет $COMPOSE_FILE"; exit 1; }

mkdir -p "$BACKUP_DIR/pg" "$BACKUP_DIR/minio"
log "=== Бэкап старт (project=$PROJECT_NAME, dir=$BACKUP_DIR) ==="

# --- 1. PostgreSQL: дамп из контейнера postgres ------------------------------
DB_USER="$(env_get DB_USERNAME)"
DB_NAME="$(env_get DB_DATABASE)"
[ -n "$DB_USER" ] && [ -n "$DB_NAME" ] || { log "ERROR: DB_USERNAME/DB_DATABASE пусты в docker/env"; exit 1; }
DUMP_TMP="$BACKUP_DIR/pg/platecoll_$STAMP.dump.part"
log "PG dump: $DB_NAME → $DUMP_TMP"
docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc >"$DUMP_TMP"
mv "$DUMP_TMP" "$BACKUP_DIR/pg/platecoll_$STAMP.dump"
log "PG dump готов: $(du -h "$BACKUP_DIR/pg/platecoll_$STAMP.dump" | cut -f1)"

# --- 2. MinIO: зеркало бакета (mc cp --recursive в датированный каталог) -----
S3_AK="$(env_get S3_ACCESS_KEY)"
S3_SK="$(env_get S3_SECRET_KEY)"
S3_BUCKET="$(env_get S3_BUCKET)"
[ -n "$S3_AK" ] && [ -n "$S3_SK" ] && [ -n "$S3_BUCKET" ] || { log "ERROR: S3_* пусты в docker/env"; exit 1; }
MINIO_DEST="$BACKUP_DIR/minio/$STAMP"
mkdir -p "$MINIO_DEST"
log "MinIO mirror: $S3_BUCKET → $MINIO_DEST"
# shortcut: сеть слота blue (MinIO подключён к обеим сетям слотов); если slot_blue
# не существует (нет ни одного слота) — упадём loudly, это конфиг-авария, не тишина.
docker run --rm \
  --network "${PROJECT_NAME}_slot_blue" \
  -e MC_HOST="http://minio:9000" \
  -e MC_ACCESS_KEY="$S3_AK" \
  -e MC_SECRET_KEY="$S3_SK" \
  -e MC_BUCKET="$S3_BUCKET" \
  -v "$MINIO_DEST:/backup" \
  ghcr.io/escored1712/platecoll/mc:latest \
  sh -c 'mc alias set src "$MC_HOST" "$MC_ACCESS_KEY" "$MC_SECRET_KEY" >/dev/null && mc cp --recursive "src/$MC_BUCKET/" /backup/'
log "MinIO mirror готов: $(find "$MINIO_DEST" -type f | wc -l | tr -d ' ') файлов"

# --- 3. Ротация: 7 дней (дамп-файлы и датированные каталоги зеркала) ---------
find "$BACKUP_DIR/pg" -name '*.dump' -mtime +7 -delete
find "$BACKUP_DIR/minio" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +
log "Ротация (>7 дней) выполнена. Итог в $BACKUP_DIR"
log "=== Бэкап финиш ==="