#!/bin/bash
# Запуск agent_status watch (токен из env или из scripts/.agent-status.env)
cd "$(dirname "$0")/.."
[ -f scripts/.agent-status.env ] && export $(grep -v '^#' scripts/.agent-status.env | xargs)
[ -z "$TELEGRAM_STATUS_BOT_TOKEN" ] && { echo "Нет TELEGRAM_STATUS_BOT_TOKEN (env или scripts/.agent-status.env)"; exit 1; }
nohup env TELEGRAM_STATUS_BOT_TOKEN="$TELEGRAM_STATUS_BOT_TOKEN" TELEGRAM_STATUS_CHAT="${TELEGRAM_STATUS_CHAT:-147844162}" node scripts/agent-status-telegram.mjs --watch >> logs/agent-status.log 2>&1 &
echo $! > logs/agent-status.pid
echo "started PID $(cat logs/agent-status.pid)"
