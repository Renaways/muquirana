#!/usr/bin/env bash
# Atualiza CDI/IPCA do mês CORRENTE via BCB, autenticando com o cron_token guardado no
# próprio banco (mesmo padrão de notificar.sh). Chamado várias vezes ao dia (ver
# controle-financeiro-taxas.timer) porque o CDI acumulado do mês (série 4391 do BCB) vai
# sendo publicado ao longo do dia — normalmente só depois das 10h no horário de Brasília —
# então uma busca só no boot do app deixava o mês corrente parado no valor parcial de
# qualquer hora que o app tivesse sido aberto pela primeira vez.
set -euo pipefail

APP_DIR="/opt/controle-financeiro-v3"
DB_PATH="$APP_DIR/data/financeiro.db"
APP_URL="http://localhost:5002"

token=$(sqlite3 "$DB_PATH" "SELECT valor FROM config WHERE chave='cron_token';")
if [ -z "$token" ]; then
  echo "atualizar_taxas.sh: cron_token vazio — o app já rodou pelo menos uma vez (init_db)?" >&2
  exit 1
fi

curl -sf -X POST "$APP_URL/api/months/atualizar_taxas_mes_corrente?token=$token" \
  -H "Content-Type: application/json" -d '{}'
echo
