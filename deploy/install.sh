#!/usr/bin/env bash
# Roda ISSO NO PRÓPRIO ORANGEPI (terminal com root — SSH manual, ou o terminal do
# CasaOS), depois de o projeto inteiro já estar em /opt/controle-financeiro-v3 (não
# só a pasta deploy/ sozinha — precisa de app.py, static/, templates/, requirements.txt
# e, se possível, data/financeiro.db junto).
#
# Uso:
#   cd /opt/controle-financeiro-v3
#   bash deploy/install.sh
#
# Idempotente — pode rodar de novo depois de atualizar os arquivos (reinstala deps
# e reaplica as units systemd sem duplicar nada).
set -euo pipefail

EXPECTED_DIR="/opt/controle-financeiro-v3"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "install.sh: precisa rodar como root (ex: já logado como root via SSH)." >&2
  exit 1
fi

if [ "$PROJECT_ROOT" != "$EXPECTED_DIR" ]; then
  echo "install.sh: este script espera rodar de dentro de $EXPECTED_DIR, mas está em $PROJECT_ROOT." >&2
  echo "  Mova a pasta do projeto pra lá primeiro, ex:" >&2
  echo "    mkdir -p $EXPECTED_DIR && cp -r $PROJECT_ROOT/. $EXPECTED_DIR/ && cd $EXPECTED_DIR && bash deploy/install.sh" >&2
  exit 1
fi

for f in app.py requirements.txt static templates; do
  if [ ! -e "$PROJECT_ROOT/$f" ]; then
    echo "install.sh: faltando '$f' em $PROJECT_ROOT — parece que só a pasta deploy/ foi enviada." >&2
    echo "  Envie o projeto INTEIRO (app.py, static/, templates/, requirements.txt, e de preferência data/financeiro.db) pra $EXPECTED_DIR e rode de novo." >&2
    exit 1
  fi
done

echo "== 1/6: checando python3/pip3/sqlite3 =="
apt-get update -qq
apt-get install -y -qq python3 python3-pip sqlite3 rsync curl >/dev/null
python3 --version

echo "== 2/6: instalando dependências Python =="
pip3 install -r "$PROJECT_ROOT/requirements.txt" --break-system-packages

echo "== 3/6: preparando pasta de dados =="
mkdir -p "$PROJECT_ROOT/data/backups"
if [ ! -f "$PROJECT_ROOT/data/financeiro.db" ]; then
  echo "  aviso: data/financeiro.db não existe ainda — o app cria um banco novo (vazio,"
  echo "  seedado do zero) no primeiro start. Se a intenção era subir com o histórico"
  echo "  já lançado, copie o financeiro.db real pra $PROJECT_ROOT/data/ antes de continuar."
fi
chmod +x "$PROJECT_ROOT"/deploy/*.sh

echo "== 4/6: instalando units systemd =="
cp "$PROJECT_ROOT"/deploy/*.service "$PROJECT_ROOT"/deploy/*.timer /etc/systemd/system/
systemctl daemon-reload

echo "== 5/6: habilitando e iniciando =="
systemctl enable --now controle-financeiro.service
systemctl enable --now controle-financeiro-telegram.timer
systemctl enable --now controle-financeiro-resumo-quinzenal.timer
systemctl enable --now controle-financeiro-resumo-mensal.timer
systemctl enable --now controle-financeiro-backup.timer
systemctl enable --now controle-financeiro-taxas.timer

echo "== 6/6: status =="
sleep 1
systemctl status controle-financeiro.service --no-pager -l | head -8
echo
echo "Timers agendados:"
systemctl list-timers --no-pager | grep controle-financeiro || true

echo
echo "install.sh: pronto. Acesse http://<IP-do-servidor>:5002 de outro dispositivo na rede."
echo "Pra atualizar o código depois, use deploy/update.sh (rodando do Mac)."
