#!/usr/bin/env bash
# Dispara uma das rotas de notificação por Telegram, autenticando com o cron_token
# guardado no próprio banco (mesmo padrão de app.py:exigir_login/ROTAS_VIA_CRON_TOKEN).
# Uso: notificar.sh <vencimentos|resumo_quinzenal|resumo_mensal>
# Reaproveitado pelos três *.service de notificação em vez de repetir o curl+sqlite
# em cada unit file.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "uso: $0 <vencimentos|resumo_quinzenal|resumo_mensal>" >&2
  exit 1
fi

APP_DIR="/opt/controle-financeiro-v3"
DB_PATH="$APP_DIR/data/financeiro.db"
APP_URL="http://localhost:5002"
ROTA="$1"

token=$(sqlite3 "$DB_PATH" "SELECT valor FROM config WHERE chave='cron_token';")
if [ -z "$token" ]; then
  echo "notificar.sh: cron_token vazio — o app já rodou pelo menos uma vez (init_db)?" >&2
  exit 1
fi

curl -sf -X POST "$APP_URL/api/notificacoes/telegram/$ROTA?token=$token" \
  -H "Content-Type: application/json" -d '{}'
echo
