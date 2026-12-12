#!/usr/bin/env bash
# Roda NO MAC (não no Pi): sincroniza o código pro OrangePi e reinicia o serviço.
# --exclude 'data/' é crítico — nunca sincronizar o banco nessa direção, senão isso
# sobrescreveria o banco de produção do Pi com o banco de dev local. Extrato/ também
# fica de fora: é dado do usuário (extratos bancários), gerenciado por máquina, não
# uma coisa pra ficar espelhada/apagada a cada update (--delete apagaria do lado que
# não tem o arquivo mais novo).
set -euo pipefail

REMOTE="${REMOTE:-root@IP-DO-SERVIDOR}"  # ex.: REMOTE=root@192.168.0.10 ./update.sh
REMOTE_DIR="/opt/controle-financeiro-v3"
LOCAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

rsync -avz --delete \
  --exclude 'data/' \
  --exclude 'Extrato/' \
  --exclude '.git/' \
  --exclude '.DS_Store' \
  "$LOCAL_DIR/" "$REMOTE:$REMOTE_DIR/"

ssh "$REMOTE" "systemctl restart controle-financeiro"
echo "update.sh: sincronizado e serviço reiniciado."
