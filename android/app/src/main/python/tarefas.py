"""
As quatro tarefas agendadas, do lado Python. No servidor elas são timers do
systemd chamando `curl` (ver deploy/); aqui quem acorda é o WorkManager, e este
módulo é o que ele executa.

DUAS DECISÕES QUE VÊM DO JEITO QUE O SERVIDOR JÁ FAZ, e mantê-las é o que impede
o Android de virar uma segunda implementação:

1. As três tarefas de aviso **não decidem nada**. Elas disparam todo dia e é a
   ROTA que resolve se há o que mandar — "só nos dias 1 e 15", "só no último dia
   do mês", "só se houver algo vencendo". Está escrito nas descrições dos .timer
   e é deliberado. Reimplementar esse calendário em Kotlin criaria duas regras
   pra manter, e a do Android seria a que ficaria pra trás.

2. Chamadas pela rota HTTP, com o mesmo `cron_token` do `deploy/notificar.sh` —
   e não chamando as funções internas do app.py direto. É o caminho que já roda
   em produção há meses; usar outro seria testar um segundo caminho.

O que muda em relação ao shell: usa `test_client()` do Flask em vez de `curl`.
Não há socket, não há porta, não há servidor no ar — o trabalho de fundo acorda,
faz e morre. É o que se quer num job que dispara às 3 da manhã com o app fechado.
"""
import glob
import json
import os
import sqlite3
from datetime import datetime

# Mesmo número do deploy/backup.sh. 30 cópias diárias de um banco de ~160 KB dão
# menos de 5 MB — barato pro que compram, que é um mês de "voltar pra ontem".
MANTER_BACKUPS = 30


def rodar(tarefa, dir_dados):
    """Ponto de entrada único, chamado pelo TarefaWorker.kt. Devolve uma string de
    status que vai pro log do Android — o worker não interpreta, só registra."""
    os.environ["CF_DATA_DIR"] = dir_dados      # antes do import: ver servidor.py
    import app as aplicacao

    aplicacao.init_db()
    if tarefa == "backup":
        return _backup(aplicacao)
    return _notificar(aplicacao, tarefa)


def notificacao_do_sistema(dir_dados):
    """O que o Android deve pôr na barra de notificações AGORA — JSON com `titulo`
    e `corpo`, ou string vazia quando não há nada a avisar.

    Entrada separada de `rodar()` de propósito: aquela devolve texto de status que o
    worker só registra no log, e misturar um valor que o Kotlin PRECISA interpretar
    na mesma função tornaria a diferença invisível de qualquer um dos dois lados.

    Existe porque a WebView do Android não implementa a Notification API — o
    caminho web (js/notificacoes-sistema.js) simplesmente não roda dentro do APK.
    O que NÃO muda: quem decide se há o que avisar continua sendo a rota (canal
    ligado? algo vencendo? já dispensado no sino?), pela mesma razão das outras
    tarefas — ver o comentário no topo deste arquivo."""
    os.environ["CF_DATA_DIR"] = dir_dados
    import app as aplicacao

    aplicacao.init_db()
    token = _cron_token(aplicacao)
    if not token:
        return ""
    with aplicacao.app.test_client() as cliente:
        resposta = cliente.get(f"/api/notificacoes/sistema/pendentes?token={token}")
    corpo = resposta.get_json(silent=True) or {}
    if not corpo.get("ok") or not corpo.get("itens"):
        return ""
    return json.dumps({"titulo": corpo["titulo"], "corpo": corpo["corpo"]})


def canal_sistema_ligado(dir_dados):
    """Pro MainActivity só pedir a permissão de notificação de quem quer receber.
    A regra de "ausente = ligado" mora em canal_ativo() (app.py) e é lida daqui em
    vez de reescrita em Kotlin."""
    os.environ["CF_DATA_DIR"] = dir_dados
    import app as aplicacao

    aplicacao.init_db()
    con = sqlite3.connect(aplicacao.DB_PATH)
    try:
        con.row_factory = sqlite3.Row
        return bool(aplicacao.canal_ativo(con, "sistema"))
    finally:
        con.close()


def biometria_ligada(dir_dados):
    """Pro MainActivity saber se sobe o véu ANTES do primeiro quadro. A regra
    ("ausente = desligado") mora em biometria_ligada() no app.py e é lida daqui,
    e não reescrita em Kotlin — mesma razão de canal_sistema_ligado acima.

    Ao contrário daquela, esta é chamada de forma SÍNCRONA na abertura: a
    resposta decide o que aparece no primeiro quadro, e ler numa thread traria de
    volta o pisca de mostrar o app e cobri-lo depois. Custa um sqlite aberto e
    fechado, com o `import app` já feito por servidor.iniciar() logo acima."""
    os.environ["CF_DATA_DIR"] = dir_dados
    import app as aplicacao

    aplicacao.init_db()
    con = sqlite3.connect(aplicacao.DB_PATH)
    try:
        con.row_factory = sqlite3.Row
        return bool(aplicacao.biometria_ligada(con))
    finally:
        con.close()


def _cron_token(aplicacao):
    # sqlite direto, e não aplicacao.get_db(): aquele depende do `g` do Flask, que
    # só existe dentro de uma requisição — e aqui ainda não há nenhuma.
    con = sqlite3.connect(aplicacao.DB_PATH)
    try:
        linha = con.execute(
            "SELECT valor FROM config WHERE chave='cron_token'"
        ).fetchone()
        return linha[0] if linha else None
    finally:
        con.close()


def _notificar(aplicacao, rota):
    token = _cron_token(aplicacao)
    if not token:
        return "sem cron_token — o app já abriu alguma vez?"

    with aplicacao.app.test_client() as cliente:
        resposta = cliente.post(
            f"/api/notificacoes/telegram/{rota}?token={token}", json={}
        )
    corpo = resposta.get_json(silent=True) or {}

    # 400 "Telegram não configurado" é resultado NORMAL, não falha: quem pulou a
    # etapa do Telegram no primeiro uso cai aqui todo dia. Devolver erro faria o
    # WorkManager tentar de novo com backoff, gastando bateria pra receber o
    # mesmo 400.
    if resposta.status_code == 400 and "não configurado" in str(corpo.get("error", "")):
        return f"{rota}: Telegram não configurado, nada a fazer"
    if not corpo.get("ok"):
        raise RuntimeError(f"{rota}: HTTP {resposta.status_code} — {corpo.get('error')}")
    return f"{rota}: ok — {corpo}"


def _backup(aplicacao):
    dir_backups = os.path.join(aplicacao.DATA_DIR, "backups")
    os.makedirs(dir_backups, exist_ok=True)
    destino = os.path.join(
        dir_backups, f"financeiro-{datetime.now():%Y%m%d-%H%M%S}.db"
    )

    try:
        # A API de backup do sqlite, e não shutil.copy2 como faz o backup.sh.
        # Copiar o arquivo enquanto o servidor da WebView tem conexão aberta pode
        # pegar o banco no meio de uma transação; esta API copia página a página
        # segurando o lock certo e entrega um arquivo íntegro. No servidor o risco
        # era baixo (o cp roda às 3h, sem ninguém usando); num celular o app pode
        # estar aberto na mão da pessoa quando o job dispara.
        origem = sqlite3.connect(f"file:{aplicacao.DB_PATH}?mode=ro", uri=True)
        try:
            copia = sqlite3.connect(destino)
            try:
                origem.backup(copia)
            finally:
                copia.close()
        finally:
            origem.close()
    except Exception as e:
        _avisar_falha(aplicacao, f"não foi possível copiar o banco ({e})")
        raise

    # Rotação: mantém as MANTER_BACKUPS mais recentes. O nome tem timestamp
    # ordenável, então ordem alfabética reversa já é da mais nova pra mais velha.
    copias = sorted(glob.glob(os.path.join(dir_backups, "financeiro-*.db")), reverse=True)
    apagadas = 0
    for velha in copias[MANTER_BACKUPS:]:
        try:
            os.remove(velha)
            apagadas += 1
        except OSError:
            pass
    return f"backup ok: {os.path.basename(destino)} ({len(copias) - apagadas} cópias guardadas)"


def _avisar_falha(aplicacao, motivo):
    """Mesmo aviso que o deploy/backup.sh manda. Se o Telegram também estiver fora
    do ar, engole: o erro do backup já vai subir pro chamador de qualquer forma, e
    falhar aqui esconderia a causa real atrás de uma falha de rede."""
    token = _cron_token(aplicacao)
    if not token:
        return
    try:
        with aplicacao.app.test_client() as cliente:
            cliente.post(
                f"/api/notificacoes/telegram/backup_falhou?token={token}",
                json={"motivo": motivo},
            )
    except Exception:
        pass
