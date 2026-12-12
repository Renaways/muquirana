"""
Ponte entre o Kotlin e o Flask. É o único arquivo Python que existe só por causa
do Android — todo o resto (app.py, static/, templates/) é espelhado do projeto
pelo Gradle, sem uma linha de diferença.

O contrato com o MainActivity é uma função só: `iniciar(dir_dados)` sobe o
servidor numa thread e devolve a porta que ele pegou.
"""
import os
import threading

_servidor = None
_lock = threading.Lock()


def iniciar(dir_dados):
    """Sobe o Flask em 127.0.0.1 e devolve a porta. Idempotente: chamar de novo
    (rotação de tela recria a Activity) devolve a porta que já está no ar em vez
    de subir um segundo servidor."""
    global _servidor
    with _lock:
        if _servidor is not None:
            return _servidor.port

        # ORDEM IMPORTA, e essa é a única sutileza deste arquivo: app.py calcula
        # DATA_DIR no momento do import, lendo CF_DATA_DIR do ambiente. Importar
        # antes de gravar a variável faria o banco cair na pasta de assets do
        # Chaquopy — que o Android APAGA E REESCREVE a cada atualização do APK.
        # O histórico financeiro sumiria no primeiro update, e o único backup
        # deste app é manual.
        os.environ["CF_DATA_DIR"] = dir_dados

        import app as aplicacao

        # app.py só chama init_db() no bloco __main__, que aqui nunca roda: o
        # módulo é importado, não executado como script.
        aplicacao.init_db()

        # make_server em vez de app.run(): ele já vem com o socket ligado, então
        # `.port` é a porta de verdade e não há corrida entre "descobrir uma porta
        # livre" e "ligar nela". Porta 0 = o sistema escolhe uma livre, o que evita
        # o crash de "porta ocupada" que uma porta fixa traria se outro app do
        # aparelho estivesse usando a mesma.
        from werkzeug.serving import make_server

        _servidor = make_server("127.0.0.1", 0, aplicacao.app, threaded=True)
        threading.Thread(
            target=_servidor.serve_forever, name="flask", daemon=True
        ).start()
        return _servidor.port
