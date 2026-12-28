#!/usr/bin/env bash
# =============================================================================
# record-revision.sh — фиксация версии на сервере в конце деплоя (задача A5).
#
# Пишет локальный git HEAD (short) + дату UTC в REVISION-файл НА СЕРВЕРЕ через
# ssh; этот файл читает scripts/sync-check.mjs (SYNC/DRIFT/NO-DEPLOY сверка
# локального git и сервера). Вызывается из deploy.sh после успешного ansible-
# прогона (best-effort) и может запускаться вручную.
#
# Настройки через env (дефолты — целевой сервер Platecoll):
#   SYNC_SERVER          — user@host            (дефолт: root@157.228.170.91)
#   SYNC_SSH_KEY         — путь к ключу         (дефолт: ~/.hub/key)
#   SYNC_SSH_PORT        — порт ssh             (дефолт: 22)
#   SYNC_REVISION_PATH   — файл на сервере      (дефолт: /opt/platecoll/REVISION)
#
# Формат REVISION: «<short-hash> <ISO-дата>» одной строкой.
# Запуск:  bash scripts/deploy/record-revision.sh
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

REV="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || true)"
[ -n "$REV" ] || { echo "✗ Не удалось прочитать git HEAD (нет репозитория?)" >&2; exit 1; }

SERVER="${SYNC_SERVER:-root@157.228.170.91}"
KEY="${SYNC_SSH_KEY:-$HOME/.hub/key}"
PORT="${SYNC_SSH_PORT:-22}"
REVISION_FILE="${SYNC_REVISION_PATH:-/opt/platecoll/REVISION}"
DATE="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

echo "→ Запись REVISION: $REV $DATE → $SERVER:$REVISION_FILE"
ssh -i "$KEY" -p "$PORT" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 \
  "$SERVER" "mkdir -p '$(dirname "$REVISION_FILE")' && printf '%s %s\n' '$REV' '$DATE' > '$REVISION_FILE'"
echo "✓ REVISION записан на сервер: $REV ($DATE)"