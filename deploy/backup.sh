#!/usr/bin/env bash
# Backup local diário do banco — roda via controle-financeiro-backup.timer.
# Copia financeiro.db pra data/backups/ com timestamp, mantém só os KEEP mais
# recentes, e avisa por Telegram (rota /api/notificacoes/telegram/backup_falhou,
# ver app.py) se a cópia falhar — mesmo texto que já existia como exemplo em
# testar_telegram_backup().
set -euo pipefail

APP_DIR="/opt/controle-financeiro-v3"
DB_PATH="$APP_DIR/data/financeiro.db"
BACKUP_DIR="$APP_DIR/data/backups"
KEEP=30
APP_URL="http://localhost:5002"

mkdir -p "$BACKUP_DIR"

TS=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_DIR/financeiro-$TS.db"

avisar_falha() {
  local motivo="$1"
  local token
  token=$(sqlite3 "$DB_PATH" "SELECT valor FROM config WHERE chave='cron_token';" 2>/dev/null || true)
  if [ -n "$token" ]; then
    curl -s -X POST "$APP_URL/api/notificacoes/telegram/backup_falhou?token=$token" \
      -H "Content-Type: application/json" \
      -d "{\"motivo\": \"$motivo\"}" >/dev/null || true
  fi
}

if ! cp "$DB_PATH" "$DEST"; then
  avisar_falha "não foi possível copiar $DB_PATH (disco cheio? permissão?)"
  echo "backup.sh: falha ao copiar o banco" >&2
  exit 1
fi

# rotaciona: mantém só os KEEP mais recentes, apaga o resto
ls -1t "$BACKUP_DIR"/financeiro-*.db 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

echo "backup.sh: ok — $DEST"
