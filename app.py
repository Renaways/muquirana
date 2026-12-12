"""
Muquirana — app local (Flask + SQLite)
Rodar com: python3 app.py
Acesse: http://localhost:5002 (ou http://<IP-da-máquina>:5002 de outro dispositivo
na mesma rede local — exige login, ver rotas /login em "Autenticação" abaixo)
"""
import os
import re
import secrets
import shutil
import socket
import sqlite3
import sys
import json
import csv
import io
import calendar
import hashlib
import colorsys
import tempfile
import logging
import logging.handlers
import unicodedata
import threading
import time
import urllib.request
import urllib.error
import pdfplumber
from datetime import datetime, date, timedelta
from flask import Flask, g, jsonify, request, render_template, send_file, Response, session, redirect, url_for, make_response, has_request_context, has_app_context
from werkzeug.security import generate_password_hash, check_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Onde o banco e o log MORAM. Separado de BASE_DIR (onde o código mora) por um
# motivo só, mas grande: num APK Android o código fica numa pasta de assets que é
# apagada e reescrita a cada atualização do app. Banco ao lado do app.py ali
# significaria perder o histórico financeiro inteiro a cada update — e o único
# backup deste app é manual (ver Data safety). CF_DATA_DIR deixa o processo
# hospedeiro apontar pro armazenamento privado do app (Context.getFilesDir()),
# que sobrevive a atualização.
#
# Sem a variável nada muda: continua sendo data/ ao lado do app.py, que é como
# roda no Mac e no servidor. Vale pra qualquer hospedeiro, não só Android —
# systemd com StateDirectory, contêiner com volume montado, etc.
DATA_DIR = os.environ.get("CF_DATA_DIR") or os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "financeiro.db")

# Versão do app — fonte ÚNICA: android/app/build.gradle lê esta linha pra montar
# versionName/versionCode do APK, e /api/atualizacao compara com a tag do último
# release no GitHub. Suba aqui antes de gerar um APK novo (ver PUBLICAR.md).
APP_VERSAO = "1.1.0"
REPO_GITHUB = "Renaways/muquirana"
LOG_PATH = os.path.join(DATA_DIR, "app.log")

# Modo demonstração (Configurações → Demonstração): o app inteiro passa a ler e
# escrever num SEGUNDO arquivo, cheio de dados inventados, pra mostrar o app pra
# outra pessoa sem abrir o histórico de verdade.
#
# É TROCA DE ARQUIVO, não restauração — e essa é a decisão que carrega o recurso
# inteiro. Gerar a demo por cima de data/financeiro.db (via /api/restore, que era
# o caminho manual até aqui) significaria apagar o histórico financeiro e depender
# de um .bak pra voltar; aqui o banco de verdade não é aberto nem lido enquanto a
# demo está no ar, e sair é apagar um arquivo de marca. Nada do que acontece na
# demonstração — lançamento criado por engano, ativo excluído pra mostrar a tela —
# chega perto dele.
#
# A marca é um ARQUIVO, e não uma variável do processo: o servidor reinicia (o APK
# é morto pelo Android o tempo todo) e voltar pro banco de verdade no meio de uma
# apresentação, sem ninguém ter pedido, é a pior hora possível pra isso acontecer.
DB_DEMO_PATH = os.path.join(DATA_DIR, "financeiro-demo.db")
DEMO_FLAG_PATH = os.path.join(DATA_DIR, "demo_ativo")

# Contas da empresa (CNPJ): um TERCEIRO arquivo, com o app inteiro igual — cartão
# corporativo, assinaturas, pagamentos, investimentos — sem uma coluna PF/PJ em
# cada consulta. A escolha é da SESSÃO (session["pj"]), e não um arquivo de marca
# como a demo: as rotinas automáticas (alerta das 8h, Telegram, WorkManager) não
# têm sessão e continuam no banco PF, e o celular pode estar no PJ enquanto o
# computador está no PF. Ao contrário da demo, este arquivo NUNCA é apagado.
DB_PJ_PATH = os.path.join(DATA_DIR, "financeiro-pj.db")

MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
          "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"]

# ---------------------------------------------------------------------------
# Log — arquivo rotativo em data/app.log (mesma pasta do banco) + stdout
# (systemd/journalctl e terminal local pegam também) — pra dar pra investigar
# uma falha depois, sem depender do toast (some sozinho em 2s) ou de estar
# olhando o terminal bem na hora que aconteceu. Ver GET /api/logs (Config →
# Logs no front) pra ler as últimas linhas direto no navegador.
# ---------------------------------------------------------------------------
os.makedirs(DATA_DIR, exist_ok=True)
logger = logging.getLogger("controle_financeiro")
logger.setLevel(logging.INFO)
if not logger.handlers:  # evita handler duplicado se o módulo recarregar (ex: testes)
    _log_formato = logging.Formatter("%(asctime)s %(levelname)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    _log_arquivo = logging.handlers.RotatingFileHandler(LOG_PATH, maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    _log_arquivo.setFormatter(_log_formato)
    logger.addHandler(_log_arquivo)
    _log_stdout = logging.StreamHandler()
    _log_stdout.setFormatter(_log_formato)
    logger.addHandler(_log_stdout)

app = Flask(__name__)

# Quanto tempo o login vale antes de a senha ser pedida de novo. É contado do
# LOGIN, não do último acesso: `permanent_session_lifetime` sozinho é uma janela
# DESLIZANTE, porque o Flask reemite o cookie a cada requisição
# (SESSION_REFRESH_EACH_REQUEST, ligado por padrão) — quem abre o app todo dia
# nunca mais veria a tela de senha, que é o oposto do que "expira em 7 dias" quer
# dizer. Quem dá o prazo fixo é o carimbo `login_em` gravado na sessão e conferido
# em exigir_login(); o lifetime abaixo é o teto do cookie, e existe pra que um
# navegador fechado por duas semanas também chegue expirado.
SESSAO_DIAS = 7
app.permanent_session_lifetime = timedelta(days=SESSAO_DIAS)
app.config["MAX_CONTENT_LENGTH"] = 200 * 1024 * 1024  # 200MB — bem acima de qualquer banco real deste app
# O padrão do Flask pra arquivos em static/ é max-age de 12 HORAS. Como este app não
# tem build nem hash no nome dos arquivos, o navegador ficava 12h servindo o CSS/JS
# antigo do cache dele mesmo — sem nem perguntar ao servidor. Efeito prático: mexer
# no código, reiniciar o servidor e não ver mudança nenhuma, em nenhum dispositivo.
# O service worker não salvava: ele é network-first, mas o fetch() dele passa pelo
# mesmo cache HTTP e recebia a cópia velha também.
#
# 0 faz o Flask mandar "Cache-Control: no-cache", que NÃO é "não guarde" — é "guarde,
# mas confirme antes de usar". O navegador continua guardando tudo e revalida com
# If-Modified-Since: 304 vazio quando o arquivo não mudou (barato numa rede local),
# arquivo novo quando mudou. Offline segue funcionando pelo cache do service worker.
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0


# ---------------------------------------------------------------------------
# DB helpers
# ---------------------------------------------------------------------------
# Só durante a GERAÇÃO do banco de demonstração (ver gerar_banco_demo): aponta o
# app pro arquivo temporário que está sendo montado, pra que o gerador escreva
# pelas rotas do próprio app sem que o arquivo meio pronto já esteja em uso. Vale
# pro processo inteiro, então uma request vinda de outra aba durante o segundo em
# que ele está ligado também cairia no temporário — aceitável num app de um
# usuário só, que acabou de tocar no botão, e não numa API concorrida.
_db_override = None


def demo_ligado():
    return os.path.exists(DEMO_FLAG_PATH)


def db_path():
    """O banco que o app está usando AGORA. Todo caminho de leitura/escrita passa
    por aqui; DB_PATH cru ficou só onde a intenção é o banco de VERDADE mesmo com a
    demonstração ligada (backup e credenciais)."""
    if _db_override:
        return _db_override
    if demo_ligado():
        return DB_DEMO_PATH
    return DB_PJ_PATH if pj_ligado() else DB_PATH


def pj_ligado():
    """Esta sessão está olhando as contas da empresa. Fora de request (boot,
    rotinas) é sempre PF; com a demonstração ligada a demo vence."""
    return has_request_context() and bool(session.get("pj")) and not demo_ligado()


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(db_path())
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(exception=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db(caminho=None):
    """Esquema e migrações. `caminho` existe por causa do modo demonstração: o banco
    de demo passa por ESTE init_db (e não por um CREATE TABLE copiado), senão ele
    nasceria numa versão do esquema que o resto do app não entende mais. Sem
    argumento é o banco em uso agora."""
    os.makedirs(DATA_DIR, exist_ok=True)
    alvo = caminho or db_path()
    db = sqlite3.connect(alvo)
    db.row_factory = sqlite3.Row
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS months (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nome TEXT NOT NULL,
            ano INTEGER NOT NULL,
            ordem INTEGER NOT NULL,
            cdi REAL DEFAULT 0,
            ipca REAL DEFAULT 0,
            imposto REAL DEFAULT 0.235,
            UNIQUE(nome, ano)
        );

        CREATE TABLE IF NOT EXISTS lancamentos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
            tipo TEXT NOT NULL CHECK(tipo IN ('entrada','boleto','cartao','assinatura')),
            categoria TEXT,
            descricao TEXT NOT NULL,
            valor REAL NOT NULL DEFAULT 0
        );

        -- Carteira de ativos: cadastro único por investimento (specs fixas)
        CREATE TABLE IF NOT EXISTS ativos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tipo TEXT NOT NULL CHECK(tipo IN ('renda_fixa','fundo','renda_variavel')),
            nome TEXT NOT NULL,
            categoria TEXT,
            indexador TEXT,
            percentual REAL DEFAULT 0,
            ticker TEXT,
            tipo_rv TEXT,
            preco_medio REAL DEFAULT 0,
            data_vencimento TEXT,
            observacoes TEXT,
            status TEXT NOT NULL DEFAULT 'Ativo' CHECK(status IN ('Ativo','Encerrado')),
            ordem INTEGER DEFAULT 0
        );

        -- Snapshot mensal: só o que muda de mês pra mês (saldo, cotação, etc.)
        CREATE TABLE IF NOT EXISTS ativo_mensal (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ativo_id INTEGER NOT NULL REFERENCES ativos(id) ON DELETE CASCADE,
            month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
            valor REAL DEFAULT 0,
            valor_aplicado REAL DEFAULT 0,
            ir_iof REAL DEFAULT 0,
            qtd REAL DEFAULT 0,
            cotacao REAL DEFAULT 0,
            dividendos REAL DEFAULT 0,
            UNIQUE(ativo_id, month_id)
        );

        -- Histórico de vendas de ativos de renda variável (registro/auditoria)
        CREATE TABLE IF NOT EXISTS ativo_vendas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ativo_id INTEGER NOT NULL REFERENCES ativos(id) ON DELETE CASCADE,
            month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
            data_venda TEXT,
            qtd REAL NOT NULL DEFAULT 0,
            preco_venda REAL NOT NULL DEFAULT 0,
            valor_total REAL NOT NULL DEFAULT 0
        );

        -- Histórico de aportes (dinheiro ENTRANDO num ativo já cadastrado) — o inverso de
        -- ativo_vendas. qtd/preco_compra só fazem sentido pra renda_variavel; renda_fixa e
        -- fundo usam só valor_total.
        CREATE TABLE IF NOT EXISTS ativo_aportes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ativo_id INTEGER NOT NULL REFERENCES ativos(id) ON DELETE CASCADE,
            month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
            data_aporte TEXT,
            qtd REAL NOT NULL DEFAULT 0,
            preco_compra REAL NOT NULL DEFAULT 0,
            valor_total REAL NOT NULL DEFAULT 0
        );

        -- Histórico de saques PARCIAIS de renda_fixa/fundo (dinheiro SAINDO, sem fechar a
        -- posição) — o inverso de ativo_aportes. Saque TOTAL não passa por aqui, é Resgatar
        -- (fecha o ativo via encerrado_month_id); renda_variavel usa Vender, não isto.
        CREATE TABLE IF NOT EXISTS ativo_saques (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ativo_id INTEGER NOT NULL REFERENCES ativos(id) ON DELETE CASCADE,
            month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
            data_saque TEXT,
            valor_total REAL NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS compras_vendas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tipo TEXT NOT NULL CHECK(tipo IN ('compra','venda')),
            item TEXT NOT NULL,
            qtd REAL DEFAULT 1,
            valor_unit REAL DEFAULT 0,
            imposto REAL DEFAULT 0,
            prioridade TEXT DEFAULT 'Média',
            status TEXT DEFAULT 'Pendente',
            comprador TEXT,
            obs TEXT
        );

        CREATE TABLE IF NOT EXISTS equipamentos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            categoria TEXT NOT NULL,
            item TEXT NOT NULL,
            qtd REAL DEFAULT 1,
            valor_unit REAL DEFAULT 0,
            obs TEXT
        );

        -- Anexos do Inventário (foto do item, nota fiscal). BLOB DENTRO do banco de
        -- propósito: o único backup deste app é o próprio financeiro.db (ver Data
        -- safety), e uma pasta data/anexos/ ao lado não iria junto — restaurar em
        -- outro aparelho perderia toda foto e toda NF sem avisar. O tamanho é
        -- contido na entrada (foto reduzida no navegador antes de subir, NF com
        -- teto), não aqui. Um item tem no máximo um anexo de cada tipo: subir de
        -- novo substitui, então o id de um anexo nunca muda de conteúdo — é o que
        -- deixa /api/anexos/<id> ser cacheado pra sempre pelo navegador.
        CREATE TABLE IF NOT EXISTS anexos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            equipamento_id INTEGER NOT NULL REFERENCES equipamentos(id) ON DELETE CASCADE,
            tipo TEXT NOT NULL CHECK(tipo IN ('foto','nfe')),
            nome TEXT,
            mime TEXT,
            tamanho INTEGER,
            dados BLOB NOT NULL,
            criado_em TEXT
        );

        -- NF-e emitida, recibo de ferramenta (Claude, Adobe), comprovante: arquivos
        -- presos a um lançamento. Tabela própria porque `anexos` exige equipamento.
        -- Vários por lançamento (a nota E o comprovante de pagamento).
        CREATE TABLE IF NOT EXISTS anexos_lancamento (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lancamento_id INTEGER NOT NULL REFERENCES lancamentos(id) ON DELETE CASCADE,
            nome TEXT,
            mime TEXT,
            tamanho INTEGER,
            dados BLOB NOT NULL,
            criado_em TEXT
        );

        -- Assinaturas inteligentes (ver a seção "REVISÃO DE FATURAS"). Aprendizado:
        -- texto cru normalizado da fatura -> nome que você deu, e se é assinatura.
        CREATE TABLE IF NOT EXISTS estabelecimento_alias (
            padrao TEXT PRIMARY KEY,
            nome TEXT NOT NULL,
            assinatura INTEGER NOT NULL DEFAULT 0,
            criado_em TEXT
        );
        -- Decisão tomada numa sugestão da central (confirmar/ignorar), pela chave
        -- estável da sugestão: a mesma sugestão não volta depois de respondida.
        CREATE TABLE IF NOT EXISTS revisao_decisoes (
            chave TEXT PRIMARY KEY,
            decisao TEXT NOT NULL,
            em TEXT
        );
        -- Estado de uma série de assinatura, pela chave da série (descrição em
        -- minúsculas, a mesma de _chave_recorrente). Ausente = ativa.
        CREATE TABLE IF NOT EXISTS assinatura_estado (
            chave TEXT PRIMARY KEY,
            estado TEXT NOT NULL CHECK(estado IN ('pausada','cancelada')),
            cancelado_em TEXT,
            uso_ate TEXT,
            ultima_cobranca_month_id INTEGER,
            observacao TEXT,
            atualizado_em TEXT
        );
        -- Faturas importadas: o histórico da tela e a trava contra importar a mesma
        -- fatura duas vezes. Guarda o hash do arquivo, NUNCA o arquivo.
        CREATE TABLE IF NOT EXISTS faturas_importadas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            hash TEXT UNIQUE,
            banco TEXT,
            vencimento TEXT,
            transacoes INTEGER,
            total REAL,
            importados INTEGER,
            conciliados INTEGER,
            nome_arquivo TEXT,
            importado_em TEXT
        );

        -- Contas da empresa (só fazem sentido no banco PJ, mas existem em todos:
        -- o esquema é um só). Notas EMITIDAS — cada uma gera a entrada de
        -- faturamento do mês (lancamento_id). As recebidas/recibos são os
        -- anexos_lancamento, não uma tabela própria.
        CREATE TABLE IF NOT EXISTS notas_fiscais (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            numero TEXT,
            data TEXT NOT NULL,
            cliente TEXT,
            documento TEXT,
            descricao TEXT,
            valor REAL NOT NULL DEFAULT 0,
            lancamento_id INTEGER,
            arquivo_nome TEXT, arquivo_mime TEXT, arquivo BLOB,
            criado_em TEXT
        );

        -- DAS do MEI, um por competência ('AAAA-MM'). Pago = data_pagamento
        -- preenchida, e aí existe um boleto pago em Pagamentos (lancamento_id).
        CREATE TABLE IF NOT EXISTS das_mei (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            competencia TEXT NOT NULL UNIQUE,
            valor REAL,
            data_pagamento TEXT,
            lancamento_id INTEGER,
            arquivo_nome TEXT, arquivo_mime TEXT, arquivo BLOB
        );

        -- DASN-SIMEI (declaração anual do MEI), uma por ano-calendário.
        CREATE TABLE IF NOT EXISTS dasn_simei (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ano INTEGER NOT NULL UNIQUE,
            data_entrega TEXT,
            faturamento_declarado REAL,
            arquivo_nome TEXT, arquivo_mime TEXT, arquivo BLOB
        );

        CREATE TABLE IF NOT EXISTS cambio (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sigla TEXT UNIQUE NOT NULL,
            nome TEXT NOT NULL,
            valor_brl REAL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS config (
            chave TEXT PRIMARY KEY,
            valor TEXT
        );

        -- % alvo por grupo de ativo (mesmos grupos de grupo_do_ativo()) pra rebalanceamento.
        CREATE TABLE IF NOT EXISTS metas_alocacao (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            grupo TEXT UNIQUE NOT NULL,
            percentual_meta REAL NOT NULL DEFAULT 0
        );

        -- Notificações de vencimento já vistas (o "arrastar pra dispensar" do sino).
        -- Guardar no banco, e não no navegador, é de propósito: o app é acessado do
        -- computador E do celular na mesma rede, e dispensar num aparelho tem que
        -- valer no outro. A `chave` embute o mês/ano da ocorrência (ver
        -- chave_notificacao), então dispensar a conta de agosto não silencia a de
        -- setembro — cada ciclo reaparece sozinho.
        CREATE TABLE IF NOT EXISTS notificacoes_lidas (
            chave TEXT PRIMARY KEY,
            lida_em TEXT NOT NULL
        );
        """
    )
    db.commit()

    # Chave de assinatura de sessão do Flask (login) — gerada uma vez e guardada no
    # banco, não a cada boot, senão todo restart do servidor invalidava a sessão de
    # todo mundo (o login "por até 7 dias" viraria "até o próximo restart").
    row = db.execute("SELECT valor FROM config WHERE chave='secret_key'").fetchone()
    chave = row["valor"] if row and row["valor"] else None
    if not chave:
        chave = secrets.token_hex(32)
        db.execute("INSERT INTO config (chave, valor) VALUES ('secret_key', ?)", (chave,))
        db.commit()
    # O arquivo temporário do gerador da demonstração é a única exceção: ele nasce
    # com uma chave nova em folha, e adotá-la aqui invalidaria o cookie de quem
    # está logado no meio da geração — a pessoa cairia na tela de senha por ter
    # pedido a demo. O banco de demo recebe a chave do banco de VERDADE logo
    # depois (ver gerar_banco_demo), e é por isso que entrar e sair da demo não
    # desloga ninguém.
    if alvo != _db_override:
        app.secret_key = chave

    # Token pro timer systemd chamar /api/notificacoes/telegram/vencimentos sem
    # sessão de login (é um curl rodando sozinho de madrugada, não um navegador) —
    # gerado uma vez, mesmo padrão do secret_key acima.
    row = db.execute("SELECT valor FROM config WHERE chave='cron_token'").fetchone()
    if not row or not row["valor"]:
        db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES ('cron_token', ?)", (secrets.token_hex(24),))
        db.commit()

    # CREATE TABLE IF NOT EXISTS acima não altera uma tabela já existente — as migrações
    # abaixo só adicionam colunas que ainda não existem (idempotente, roda toda vez que o
    # app sobe). ADD_COLUMN_MIGRATIONS é a lista central; pra adicionar uma coluna nova em
    # qualquer tabela existente, adicione uma linha aqui em vez de escrever outro bloco solto.
    ADD_COLUMN_MIGRATIONS = [
        ("lancamentos", "periodicidade", "TEXT DEFAULT 'mensal'"),
        ("lancamentos", "parcelamento", "INTEGER NOT NULL DEFAULT 0"),
        # dia_vencimento (dia do mês, 1-31) tinha sido abandonado em favor de
        # data_vencimento (data completa) — um dia sozinho não representa vencimento em
        # mês diferente do lançamento. Reativado pra Gastos Fixos (boleto e assinatura
        # mensal): cada lançamento já pertence a um mês fixo, então essa limitação não
        # se aplica — o vencimento é sempre dentro do próprio mês do lançamento.
        ("lancamentos", "dia_vencimento", "INTEGER"),
        ("lancamentos", "data_vencimento", "TEXT"),
        # Boleto/assinatura "oculto" só NESTE mês: conta como R$0 nos totais (Dashboard,
        # Saídas, Gastos Fixos), mas não apaga a linha nem afeta outros meses — pra isso
        # (parar de gerar dali em diante) é o encerrado_apos, ver abaixo.
        ("lancamentos", "cancelado", "INTEGER NOT NULL DEFAULT 0"),
        # Assinatura anual: mês do vencimento (1-12), usado junto com dia_vencimento —
        # nunca pede ano (repete todo ano no mesmo dia/mês). Substitui data_vencimento
        # (data completa) pra esse caso; a coluna antiga fica só de legado.
        ("lancamentos", "mes_vencimento", "INTEGER"),
        # Assinatura bienal (cobrada a cada 2 anos, ex: hospedagem Wix): diferente da
        # anual, aqui o ano da PRÓXIMA cobrança é guardado explícito (junto com
        # dia_vencimento/mes_vencimento) em vez de "adivinhado" — não tem como inferir
        # "a cada 2 anos" só de dia+mês sem saber em qual ano a contagem começou.
        ("lancamentos", "ano_vencimento", "INTEGER"),
        # Marca a ÚLTIMA ocorrência real de um gasto fixo antes de ser "excluído a partir
        # daqui" (ver deletar_fixo_geral): gerar_fixos_do_mes para de encadear pra frente
        # a partir deste ponto, sem precisar apagar nem alterar totais de meses passados.
        ("lancamentos", "encerrado_apos", "INTEGER NOT NULL DEFAULT 0"),
        # Se ESTE boleto/assinatura deste mês específico já foi pago — independente de
        # 'cancelado' (que é "não conta nos totais"). Cada mês gerado nasce com pago=0,
        # mesmo que o mês anterior tenha sido marcado. Só usado em Gastos Fixos
        # (status Pago/Pendente/Atrasado no front); não entra em nenhum total.
        ("lancamentos", "pago", "INTEGER NOT NULL DEFAULT 0"),
        # Forma de pagamento de um boleto/pagamento fixo (aba "Pagamentos" no front,
        # tipo='boleto' continua o mesmo internamente) — aditiva/nullable, front trata
        # NULL como "boleto" (valor padrão histórico, antes desta coluna existir).
        ("lancamentos", "forma_pagamento", "TEXT"),
        # Etiqueta visual "Pontual" vs "Recorrente" num Pagamento (aba Pagamentos) —
        # setada uma única vez na criação, nunca tocada pelo carry-forward de
        # gerar_fixos_do_mes (que não inclui esta coluna no INSERT), então uma linha
        # copiada automaticamente pra um mês seguinte sempre nasce com pontual=0,
        # corretamente (é por definição uma série recorrente nesse ponto). Quem
        # efetivamente impede a repetição automática é 'encerrado_apos' (acima) —
        # setado junto na criação de um Pontual, não só na exclusão "a partir daqui".
        ("lancamentos", "pontual", "INTEGER NOT NULL DEFAULT 0"),
        # Texto EXATO como veio na fatura, guardado no import e nunca editado pela UI —
        # é a chave que identifica "este lançamento já foi importado" ao reimportar o
        # mesmo PDF (ver inserir_lancamentos_importados). Sem isso a deduplicação
        # comparava a `descricao`, que o usuário pode renomear ("MLP *KaBuM-KaBuM" ->
        # "Macbook Pro M4 1tb"), e aí a fatura do mês seguinte não reconhecia mais o
        # item e criava uma cópia com o nome original ao lado do renomeado.
        # NULL = linha manual (nunca veio de fatura); a dedup cai pra `descricao` nesse
        # caso, que é o comportamento correto pra linha digitada à mão.
        ("lancamentos", "descricao_original", "TEXT"),
        # Valor que a série de assinatura leva pros meses seguintes quando difere do
        # cobrado nesta linha (preço novo ainda não aprovado, ou cobrança atípica
        # ignorada). NULL = o próprio `valor`, como sempre foi.
        ("lancamentos", "valor_recorrente", "REAL"),
        # Mesma ideia pra compra parcelada (compras_vendas.item é renomeável).
        ("compras_vendas", "item_original", "TEXT"),
        # Cadastro de ativos: instituição, data de aplicação e specs por categoria —
        # todos aditivos/nullable, não afetam ativos já cadastrados.
        ("ativos", "instituicao", "TEXT"),
        ("ativos", "data_aplicacao", "TEXT"),
        ("ativos", "liquidez_diaria", "INTEGER DEFAULT 0"),
        ("ativos", "data_carencia", "TEXT"),
        ("ativos", "valor_cota_compra", "REAL"),
        ("ativos", "prazo_cotizacao", "INTEGER"),
        ("ativos", "prazo_liquidacao", "INTEGER"),
        ("ativos", "tipo_fundo", "TEXT"),
        ("ativos", "custos_operacionais", "REAL"),
        # Mês a partir do qual o ativo não tem mais posição — resgate/venda total.
        # É o que faz um ativo SUMIR das telas mensais, e substitui a heurística
        # antiga de "saldo zero = acabou", que confundia dois casos opostos: mês
        # ainda não fechado (você não digitou o saldo) e resgate de verdade. NULL =
        # posição aberta. `status='Encerrado'` continua existindo e anda junto, mas
        # sozinho não serve: ele não sabe QUANDO, e filtrar por ele apagaria o ativo
        # também dos meses passados, quando ele ainda tinha saldo.
        ("ativos", "encerrado_month_id", "INTEGER"),
        # Lançamento (a saída em Boletos/Investimento) que o aporte criou junto. Guardar
        # o vínculo é o que deixa "excluir aporte" desfazer as DUAS coisas: sem ele o
        # dinheiro voltava pro ativo e continuava saindo da conta corrente. NULL nos
        # aportes gravados antes desta coluna — lá a exclusão casa por
        # mês+categoria+descrição+valor e só apaga se houver um candidato único.
        ("ativo_aportes", "lancamento_id", "INTEGER"),
        # Corretagem/emolumentos da compra (renda variável): entram no preço médio
        # (PM = (Σ qtd×preço + custos) / Σ qtd) e precisam ficar gravados pra
        # excluir_aporte conseguir inverter a média exatamente. NULL = compra antiga, 0.
        ("ativo_aportes", "custos", "REAL"),
        # Preço médio NO MOMENTO da venda: compras posteriores mudam ativos.preco_medio,
        # e sem este carimbo o lucro de uma venda antiga seria recalculado contra um PM
        # que não existia na época. NULL = venda anterior à coluna; cai no PM atual.
        ("ativo_vendas", "preco_medio", "REAL"),
        # Corretagem/emolumentos da venda: saem do lucro (e do IR) e do dinheiro que
        # entra na conta. NULL = venda antiga, 0.
        ("ativo_vendas", "custos", "REAL"),
        # Snapshot mensal: nota do mês, valor início manual, cotas de fundo.
        ("ativo_mensal", "descricao", "TEXT"),
        ("ativo_mensal", "valor_inicio_manual", "REAL"),
        ("ativo_mensal", "qtd_cotas", "REAL"),
        ("ativo_mensal", "valor_cota", "REAL"),
        # Categoria da compra de cartão (item por item, ver "Compras no Cartão" no
        # front) — aditiva/nullable, compras antigas sem categoria continuam válidas.
        ("compras_vendas", "categoria", "TEXT"),
        # Banco/emissor do cartão de uma compra tipo='cartao' (ex: "Inter", "Nubank") —
        # preenchido automaticamente pelo import de fatura PDF (parse_fatura_pdf_transacoes
        # já detecta o emissor pelo layout/texto); aditiva/nullable, lançamentos antigos
        # ou lançados à mão continuam com banco=NULL.
        ("lancamentos", "banco", "TEXT"),
        # Data em que a COMPRA foi feita, como veio na fatura (ISO "YYYY-MM-DD") —
        # aditiva/nullable. Até aqui o import jogava fora a data e guardava só o mês
        # (month_id), então a fatura do Inter, que cobre parte de dois meses, virava
        # uma lista sem ordem cronológica nenhuma dentro do mês. NULL = lançamento
        # digitado à mão ou importado antes desta coluna existir; a tela simplesmente
        # não mostra data nesse caso, em vez de inventar o dia 1º.
        #
        # NÃO entra na chave de deduplicação de inserir_lancamentos_importados: duas
        # compras iguais no mesmo mês continuam sendo distinguidas por contagem, e
        # incluir a data aqui faria uma fatura reemitida com a data corrigida
        # reimportar tudo de novo. O que a reimportação faz é o contrário — PREENCHER
        # a data das linhas que já existem com ela em NULL (backfill), que é o único
        # caminho pra este recurso valer pro histórico já importado.
        ("lancamentos", "data_compra", "TEXT"),
        # Mesma coisa pra compra parcelada: a data da compra ORIGINAL (a fatura repete
        # a mesma data em toda parcela — ver inserir_compras_parceladas_importadas),
        # que é justamente a informação que o número da parcela sozinho não dá.
        ("compras_vendas", "data_compra", "TEXT"),
        # Últimos 4 dígitos do cartão usado, como a fatura imprime. Fora da chave de
        # deduplicação pelo mesmo motivo da data, e com o mesmo backfill ao reimportar.
        ("lancamentos", "final_cartao", "TEXT"),
        ("compras_vendas", "final_cartao", "TEXT"),
        # Inventário (tela que substituiu "Patrimônio"): a tabela continua sendo
        # `equipamentos` e a rota /api/equipamentos, pelo mesmo motivo de
        # /api/ativos/<id>/investir — renomear quebraria o APK instalado. Tudo
        # abaixo é opcional (NULL = não informado), então o cadastro antigo
        # continua válido sem preencher nada.
        ("equipamentos", "descricao", "TEXT"),
        ("equipamentos", "marca", "TEXT"),
        ("equipamentos", "modelo", "TEXT"),
        ("equipamentos", "numero_serie", "TEXT"),
        # Total pago na compra. `valor_unit` segue sendo o valor ATUAL por unidade
        # (é o que a soma do inventário usa quando preenchido — ver
        # valor_item_inventario); os dois são coisas diferentes de propósito.
        ("equipamentos", "valor_compra", "REAL"),
        ("equipamentos", "data_compra", "TEXT"),
        # 'presencial' | 'online'. Online é o que abre os 7 dias de arrependimento
        # (CDC art. 49) e faz garantia e arrependimento contarem da ENTREGA.
        ("equipamentos", "modalidade", "TEXT"),
        ("equipamentos", "data_entrega", "TEXT"),
        # Garantia: legal (NULL = 90 dias, bem durável, CDC art. 26) + fabricante +
        # estendida comprada, em meses. As três são cumulativas (STJ), então a data
        # final é uma só — ver garantia_do_item.
        ("equipamentos", "garantia_legal_dias", "INTEGER"),
        ("equipamentos", "garantia_fabricante_meses", "INTEGER"),
        ("equipamentos", "garantia_estendida_meses", "INTEGER"),
        # Vínculo com a compra que pagou o item: compra parcelada (compras_vendas,
        # onde "quanto falta pagar" existe) OU lançamento do cartão à vista. Só um
        # dos dois é preenchido; sem FK de propósito, porque apagar a compra não
        # deve apagar o item de casa.
        ("equipamentos", "compra_id", "INTEGER"),
        ("equipamentos", "lancamento_id", "INTEGER"),
        ("equipamentos", "foto_url", "TEXT"),
        ("equipamentos", "nfe_chave", "TEXT"),
        ("equipamentos", "loja", "TEXT"),
        ("equipamentos", "condicao", "TEXT"),
        # NULL = em_uso. Vendido/descartado ficam no histórico mas fora da soma.
        ("equipamentos", "situacao", "TEXT"),
        ("equipamentos", "emprestado_para", "TEXT"),
        ("equipamentos", "local", "TEXT"),
        ("equipamentos", "data_venda", "TEXT"),
        ("equipamentos", "valor_venda", "REAL"),
        ("equipamentos", "link_url", "TEXT"),
        # Seguro do item (seguradora/apólice, validade, quanto custa). A validade
        # entra no sino como a garantia (ver seguro_do_item).
        ("equipamentos", "seguro_nome", "TEXT"),
        ("equipamentos", "seguro_apolice", "TEXT"),
        ("equipamentos", "seguro_ate", "TEXT"),
        ("equipamentos", "seguro_valor", "REAL"),
        # 'nacional' | 'internacional'; e 'dinheiro' | 'pix' | 'cartao' | 'boleto'.
        # O vínculo "Pago com (compra do cartão)" só faz sentido em 'cartao'.
        ("equipamentos", "origem", "TEXT"),
        ("equipamentos", "forma_pagamento", "TEXT"),
        # Mês do SERVIÇO que a nota cobra ('AAAA-MM'). A nota sai no começo do mês
        # seguinte (ou no último dia do próprio mês), então pela data de emissão dois
        # serviços caíam no mesmo mês. NULL = o mês da emissão, como era antes.
        ("notas_fiscais", "competencia", "TEXT"),
        # Apelido curto do cliente ("Acme"), pra agrupar notas e valores por cliente.
        # NULL = o agrupamento usa o nome do tomador.
        ("notas_fiscais", "tag", "TEXT"),
        # Dia em que o dinheiro da nota CAIU na conta ('AAAA-MM-DD'). É ele que decide
        # o mês da entrada (caixa); a competência continua decidindo Faturamento/DASN.
        # NULL = não informado, e a entrada fica na competência, como era antes.
        ("notas_fiscais", "data_recebimento", "TEXT"),
        # compras_vendas: month_id e parcelas têm backfill próprio logo abaixo,
        # que depende de saber se a coluna acabou de ser criada — por isso ficam
        # de fora desta lista genérica.
    ]
    cols_por_tabela = {}
    for tabela, coluna, decl in ADD_COLUMN_MIGRATIONS:
        if tabela not in cols_por_tabela:
            cols_por_tabela[tabela] = {r["name"] for r in db.execute(f"PRAGMA table_info({tabela})").fetchall()}
        if coluna not in cols_por_tabela[tabela]:
            db.execute(f"ALTER TABLE {tabela} ADD COLUMN {coluna} {decl}")
            cols_por_tabela[tabela].add(coluna)
    db.commit()

    # `ativo_mensal.valor` guarda duas coisas que até aqui eram indistinguíveis: o
    # saldo de fechamento que VOCÊ informou, e o saldo que Investir/Sacar escrevem
    # sozinhos (saldo anterior ± o movimento). A diferença importa porque o app lê
    # "tem valor" como "o mês foi fechado" (lancou_final, em compute_ativo_mensal):
    # um aporte de R$ 2.000,00 num mês ainda aberto fazia o rendimento medido dar
    # exatamente zero — (final - início) - aporte = 0 —, apagava o rendimento
    # projetado do mês e tirava a etiqueta "início do mês" só daquele ativo, como se
    # ele já estivesse conferido. 0 = derivado de aporte/saque, 1/NULL = informado.
    # NULL é o legado inteiro, e por isso significa "informado": era o que ele
    # queria dizer antes desta coluna existir.
    cols = [r["name"] for r in db.execute("PRAGMA table_info(ativo_mensal)").fetchall()]
    if "valor_confirmado" not in cols:
        db.execute("ALTER TABLE ativo_mensal ADD COLUMN valor_confirmado INTEGER")
        # Backfill: um mês que teve aporte/saque e cujo saldo bate CENTAVO A CENTAVO
        # com "abertura ± movimentos" é, com certeza prática, o que a rota escreveu —
        # ninguém digita esse número à mão. Se alguém digitou, o único efeito de
        # marcá-lo como derivado é o mês voltar a projetar rendimento em vez de
        # reportar zero, que é o certo pra um mês em aberto de qualquer forma.
        movs = db.execute(
            """SELECT ativo_id, month_id, SUM(v) tot FROM (
                   SELECT ativo_id, month_id, valor_total v FROM ativo_aportes
                   UNION ALL
                   SELECT ativo_id, month_id, -valor_total FROM ativo_saques
               ) GROUP BY ativo_id, month_id"""
        ).fetchall()
        for mv in movs:
            am = db.execute(
                "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?",
                (mv["ativo_id"], mv["month_id"]),
            ).fetchone()
            if not am or not (am["valor"] or 0):
                continue
            abertura = am["valor_inicio_manual"] or get_valor_anterior(db, mv["ativo_id"], mv["month_id"]) or 0
            if abs((am["valor"] or 0) - (abertura + (mv["tot"] or 0))) < 0.01:
                db.execute("UPDATE ativo_mensal SET valor_confirmado=0 WHERE id=?", (am["id"],))
        db.commit()

    cur = db.execute("SELECT COUNT(*) c FROM months")
    if cur.fetchone()["c"] == 0:
        year = datetime.now().year
        for i, nome in enumerate(MESES, start=1):
            db.execute("INSERT INTO months (nome, ano, ordem) VALUES (?,?,?)", (nome, year, i))
        db.commit()

    cols = [r["name"] for r in db.execute("PRAGMA table_info(compras_vendas)").fetchall()]
    if "month_id" not in cols:
        db.execute("ALTER TABLE compras_vendas ADD COLUMN month_id INTEGER REFERENCES months(id) ON DELETE CASCADE")
        db.commit()
    if "parcelas" not in cols:
        db.execute("ALTER TABLE compras_vendas ADD COLUMN parcelas INTEGER NOT NULL DEFAULT 1")
        db.commit()
        # Vendas antigas sem mês definido: assume o mês corrente pra não sumirem da lista.
        now = datetime.now()
        mes_atual = db.execute(
            "SELECT id FROM months WHERE ano=? AND ordem=?", (now.year, now.month)
        ).fetchone()
        if mes_atual:
            db.execute(
                "UPDATE compras_vendas SET month_id=? WHERE tipo='venda' AND month_id IS NULL",
                (mes_atual["id"],),
            )
            db.commit()

    # Compras antigas sem mês (a aba de Compras não filtrava por mês até esta versão):
    # assume o mês corrente pra elas não sumirem da lista quando o filtro entrar em vigor.
    # Roda toda vez (idempotente — só afeta linhas ainda sem month_id).
    tem_compra_sem_mes = db.execute(
        "SELECT COUNT(*) c FROM compras_vendas WHERE tipo='compra' AND month_id IS NULL"
    ).fetchone()["c"]
    if tem_compra_sem_mes:
        now = datetime.now()
        mes_atual = db.execute(
            "SELECT id FROM months WHERE ano=? AND ordem=?", (now.year, now.month)
        ).fetchone()
        if mes_atual:
            db.execute(
                "UPDATE compras_vendas SET month_id=? WHERE tipo='compra' AND month_id IS NULL",
                (mes_atual["id"],),
            )
            db.commit()

    # Backfill de encerrado_month_id pros ativos que já estavam 'Encerrado' antes da
    # coluna existir: o mês de corte é o primeiro a partir do qual TODO snapshot é
    # vazio — exatamente o ponto onde a heurística antiga ("some quando zera") os
    # escondia. Sem isso um ativo resgatado voltaria a aparecer, agora que saldo zero
    # não esconde mais nada. Idempotente: só toca em linhas ainda com NULL.
    encerrados_sem_mes = db.execute(
        "SELECT id FROM ativos WHERE status='Encerrado' AND encerrado_month_id IS NULL"
    ).fetchall()
    for a in encerrados_sem_mes:
        snaps = db.execute(
            """SELECT am.month_id, am.valor, am.qtd, am.dividendos, am.valor_inicio_manual
               FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
               WHERE am.ativo_id=? ORDER BY mo.ano, mo.ordem""",
            (a["id"],),
        ).fetchall()
        corte = None
        for snap in snaps:
            vazio = not any((snap["valor"] or 0, snap["qtd"] or 0,
                             snap["dividendos"] or 0, snap["valor_inicio_manual"] or 0))
            if vazio:
                if corte is None:
                    corte = snap["month_id"]
            else:
                corte = None  # voltou a ter posição: o zero de antes não era o fim
        if corte:
            db.execute("UPDATE ativos SET encerrado_month_id=? WHERE id=?", (corte, a["id"]))
    if encerrados_sem_mes:
        db.commit()

    # Backfill de dia_vencimento a partir de data_vencimento pra boleto/assinatura-mensal
    # já existentes (Gastos Fixos passa a usar só o dia, não a data completa, pra esses
    # dois casos). Roda toda vez, idempotente — só afeta linhas ainda sem dia_vencimento.
    # Não apaga data_vencimento (fica só sem uso pra essas linhas, nada é perdido).
    db.execute(
        """UPDATE lancamentos
           SET dia_vencimento = CAST(strftime('%d', data_vencimento) AS INTEGER)
           WHERE dia_vencimento IS NULL
             AND data_vencimento IS NOT NULL AND data_vencimento != ''
             AND (tipo='boleto' OR (tipo='assinatura' AND (periodicidade='mensal' OR periodicidade IS NULL)))"""
    )
    # Mesma ideia pra assinatura anual: dia_vencimento + mes_vencimento a partir da
    # data_vencimento completa (o ano é descartado de propósito — repete todo ano).
    db.execute(
        """UPDATE lancamentos
           SET dia_vencimento = CAST(strftime('%d', data_vencimento) AS INTEGER),
               mes_vencimento = CAST(strftime('%m', data_vencimento) AS INTEGER)
           WHERE mes_vencimento IS NULL
             AND data_vencimento IS NOT NULL AND data_vencimento != ''
             AND tipo='assinatura' AND periodicidade='anual'"""
    )
    db.commit()

    cur = db.execute("SELECT COUNT(*) c FROM cambio")
    if cur.fetchone()["c"] == 0:
        default_currencies = [
            ("USD", "Dólar Americano", 5.08),
            ("EUR", "Euro", 5.87),
            ("GBP", "Libra Esterlina", 7.30),
            ("ARS", "Peso Argentino", 0.006),
            ("PYG", "Guarani Paraguaio", 0.0008),
        ]
        db.executemany("INSERT INTO cambio (sigla, nome, valor_brl) VALUES (?,?,?)", default_currencies)
        db.commit()

    # Instalação que JÁ EXISTE não é primeiro uso. Sem esta migração a tela de
    # boas-vindas (ver ONBOARDING_CONCLUIDO) apareceria pra quem usa o app há
    # meses — e com "Restaurar um backup" como primeira coisa na frente de um
    # histórico inteiro, que é a pior primeira impressão possível. A pergunta que
    # a marca responde é "esta conta já passou pela tela de boas-vindas?", e uma
    # conta que existia antes da tela existir passou por definição: não havia por
    # onde passar.
    #
    # A condição é ter usuário gravado, e é ela que separa os três casos:
    # instalação nova (init_db() roda antes de qualquer conta, nada é marcado, e o
    # onboarding aparece depois do "criar conta" — que é o que se quer);
    # instalação antiga (marca e abre direto no Dashboard); e restauração de
    # backup (init_db() roda no fim de /api/restore com o auth_usuario DESTA
    # instalação já preservado, então também abre o app em vez de repetir a
    # configuração de quem gerou o arquivo).
    #
    # DO NOTHING e não DO UPDATE: quem já tem a marca pode tê-la por ter pulado
    # tudo de propósito, e sobrescrever seria decidir de novo por essa pessoa.
    ja_tem_conta = db.execute(
        "SELECT 1 FROM config WHERE chave='auth_usuario' AND valor IS NOT NULL AND valor != ''"
    ).fetchone()
    if ja_tem_conta:
        db.execute(
            "INSERT INTO config (chave, valor) VALUES (?, '1') ON CONFLICT(chave) DO NOTHING",
            (ONBOARDING_CONCLUIDO,),
        )
        db.commit()

    db.close()


def hash_senha(senha):
    # Força pbkdf2:sha256 em vez do "scrypt" default do Werkzeug recente — scrypt
    # depende de hashlib compilado com suporte a OpenSSL scrypt, que nem toda
    # instalação de Python tem (falha em runtime com AttributeError). pbkdf2 é
    # puro-stdlib, sempre disponível, e continua sendo um hash forte pra senha.
    return generate_password_hash(senha, method="pbkdf2:sha256")


# ---------------------------------------------------------------------------
# Autenticação (usuário/senha únicos, guardados em config) — protege TODA a app
# (menos /login e os arquivos estáticos, senão a própria tela de login não carrega
# CSS/JS). app.testing pula o guard: os testes automatizados (tests/) simulam
# requests direto nas rotas de negócio, sem passar por login — ver tests/test_auth.py
# pros testes específicos desse fluxo.
# ---------------------------------------------------------------------------
def sessao_expirada():
    """True quando passaram mais de SESSAO_DIAS DO LOGIN — não do último acesso.

    Uma sessão que já existia antes deste carimbo existir não tem `login_em`;
    nesse caso o carimbo nasce agora, em vez de deslogar todo mundo de uma vez na
    atualização do app. O pior caso é uma sessão antiga durar 7 dias a mais, uma
    única vez."""
    inicio = session.get("login_em")
    if not inicio:
        session["login_em"] = datetime.now().timestamp()
        return False
    return (datetime.now().timestamp() - inicio) > SESSAO_DIAS * 86400


# Rotas chamadas por processo próprio (curl do timer systemd, o tarefas.py do
# WorkManager no APK, ou o telegram_bot.py de long-polling), sem navegador/sessão —
# autenticadas por cron_token em vez de login nesses casos. Uma sessão de
# navegador logada TAMBÉM pode chamar qualquer uma (ex: "Testar alertas" em
# Configurações, que roda a checagem de vencimento sob demanda pra teste).
#
# No módulo, e não dentro de exigir_login(), porque exigir_pin() precisa da MESMA
# lista: são as rotas que rodam com ninguém na tela, e uma tranca de abertura que
# as barrasse silenciaria o alerta das 8h justamente enquanto o app está fechado.
ROTAS_VIA_CRON_TOKEN = (
    "notificacoes_sistema_pendentes",
    "notificar_telegram_vencimentos",
    "notificar_telegram_backup_falhou",
    "notificar_telegram_resumo_quinzenal",
    "notificar_telegram_resumo_mensal",
    "executar_assistente",
    "atualizar_taxas_mes_corrente",
)


@app.before_request
def exigir_login():
    if app.testing:
        return None
    if request.endpoint in ("login", "static", "privacidade"):
        return None
    if request.endpoint in ROTAS_VIA_CRON_TOKEN:
        token_esperado = get_db().execute("SELECT valor FROM config WHERE chave='cron_token'").fetchone()
        if token_esperado and request.args.get("token") == token_esperado["valor"]:
            return None
        if session.get("logged_in") and not sessao_expirada():
            return None
        return jsonify({"ok": False, "error": "token inválido"}), 403
    if not session.get("logged_in"):
        return redirect(url_for("login"))
    if sessao_expirada():
        session.clear()
        return redirect(url_for("login"))
    return None


def entrar_na_sessao():
    """Abre a sessão logada. O carimbo `login_em` é o que faz o prazo de
    SESSAO_DIAS ser absoluto — ver sessao_expirada()."""
    session.permanent = True
    session["logged_in"] = True
    session["login_em"] = datetime.now().timestamp()


def markdown_simples(texto):
    """O subconjunto que PRIVACIDADE.md usa: títulos, parágrafos, listas, tabelas,
    **negrito** e *itálico*. Um arquivo só serve o GitHub e a tela do app — duas
    cópias da política divergiriam na primeira correção."""
    import html as _html

    def inline(s):
        s = _html.escape(s)
        s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
        return re.sub(r"\*(.+?)\*", r"<i>\1</i>", s)

    saida, lista, tabela = [], False, []

    def fechar():
        nonlocal lista, tabela
        if lista:
            saida.append("</ul>")
            lista = False
        if tabela:
            cab, *linhas = [[inline(c.strip()) for c in l.strip("|").split("|")] for l in tabela
                            if not re.fullmatch(r"\|[\s|:-]+\|", l)]
            saida.append("<table><tr>" + "".join(f"<th>{c}</th>" for c in cab) + "</tr>"
                         + "".join("<tr>" + "".join(f"<td>{c}</td>" for c in l) + "</tr>" for l in linhas)
                         + "</table>")
            tabela = []

    for linha in texto.splitlines():
        l = linha.strip()
        if l.startswith("|"):
            tabela.append(l)
            continue
        if not l.startswith("- "):
            fechar()
        if not l:
            continue
        if m := re.match(r"(#{1,3}) (.*)", l):
            n = len(m.group(1))
            saida.append(f"<h{n}>{inline(m.group(2))}</h{n}>")
        elif l.startswith("- "):
            if not lista:
                saida.append("<ul>")
                lista = True
            saida.append(f"<li>{inline(l[2:])}</li>")
        else:
            saida.append(f"<p>{inline(l)}</p>")
    fechar()
    return "\n".join(saida)


@app.route("/privacidade")
def privacidade():
    """Pública (ver exigir_login): a política precisa poder ser lida ANTES de criar a conta."""
    with open(os.path.join(BASE_DIR, "PRIVACIDADE.md"), encoding="utf-8") as f:
        corpo = markdown_simples(f.read())
    return (f'<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>Política de Privacidade</title><style>'
            f'body{{font:15px/1.55 system-ui,sans-serif;background:#0b0c0e;color:#e8e6e1;max-width:760px;margin:0 auto;padding:20px 18px 60px}}'
            f'h1{{font-size:24px}}h2{{font-size:17px;margin-top:28px;color:#d4af6a}}'
            f'table{{border-collapse:collapse;font-size:13px;display:block;overflow-x:auto}}'
            f'td,th{{border:1px solid #2a2c30;padding:6px 8px;text-align:left;vertical-align:top}}'
            f'a{{color:#d4af6a}}</style></head><body>'
            f'<p><a href="javascript:history.back()">← Voltar</a></p>{corpo}</body></html>')


@app.route("/login", methods=["GET", "POST"])
def login():
    db = get_db()
    cred_usuario = db.execute("SELECT valor FROM config WHERE chave='auth_usuario'").fetchone()
    cred_senha = db.execute("SELECT valor FROM config WHERE chave='auth_senha_hash'").fetchone()
    tem_credenciais = bool(cred_usuario and cred_usuario["valor"] and cred_senha and cred_senha["valor"])

    erro = None
    if request.method == "POST":
        usuario = (request.form.get("usuario") or "").strip()
        senha = request.form.get("senha") or ""

        if not tem_credenciais:
            # Primeiro acesso: essa submissão CRIA o usuário/senha, não verifica.
            confirmar = request.form.get("confirmar_senha") or ""
            if not usuario or not senha:
                erro = "Preencha usuário e senha."
            elif senha != confirmar:
                erro = "As senhas não coincidem."
            elif len(senha) < 4:
                erro = "Senha muito curta (mínimo 4 caracteres)."
            else:
                db.execute(
                    "INSERT INTO config (chave, valor) VALUES ('auth_usuario', ?) "
                    "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", (usuario,),
                )
                db.execute(
                    "INSERT INTO config (chave, valor) VALUES ('auth_senha_hash', ?) "
                    "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", (hash_senha(senha),),
                )
                db.commit()
                entrar_na_sessao()
                return redirect(url_for("index"))
        else:
            senha_ok = check_password_hash(cred_senha["valor"], senha)
            if usuario == cred_usuario["valor"] and senha_ok:
                entrar_na_sessao()
                return redirect(url_for("index"))
            erro = "Usuário ou senha incorretos."

    tema_ui = tema_ui_atual(db)
    return render_template("login.html", tem_credenciais=tem_credenciais, erro=erro, tema_ui=tema_ui,
                           tema_modo=tema_modo_atual(db) if tema_ui == "aurora" else "escuro")


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------------------
# Trava biométrica — só existe dentro do APK
# ---------------------------------------------------------------------------
# Não substitui o login: quem autentica contra o servidor continua sendo
# usuário/senha, e a sessão continua durando SESSAO_DIAS. Isto é uma tranca por
# CIMA da tela, no Kotlin (ver Biometria.kt) — fecha o buraco de "quem pega o
# celular destravado abre o app e lê o extrato", que é o que a senha de 7 dias
# não cobre justamente por durar 7 dias.
#
# AUSENTE = DESLIGADO, o oposto de canal_ativo(). Um canal de aviso que já
# chegava tem que continuar chegando; uma tranca que ninguém pediu, num aparelho
# que talvez nem tenha digital cadastrada, não pode nascer ligada.
#
# E por isso NÃO há rota própria aqui, ao contrário de /api/notificacoes/canais:
# o que forçou aquela a existir foi o default invertido, que obrigaria a tela a
# reinventar a regra ao ver `null`. Aqui ausente já é o falso natural, então a
# /api/config/<chave> genérica serve os dois leitores (a tela e o
# tarefas.biometria_ligada do APK) sem uma regra pra manter em dois lugares.
BIOMETRIA_LIGADA = "biometria_ligada"


def biometria_ligada(db):
    row = db.execute("SELECT valor FROM config WHERE chave=?", (BIOMETRIA_LIGADA,)).fetchone()
    return bool(row and row["valor"] == "1")


# Movimento extra (Configurações → Aparência): a camada css/motion.css +
# js/motion.js — onda de toque, números que contam, fundo que acompanha a
# rolagem. Ausente = LIGADO, como os canais de aviso e ao contrário da
# biometria: quem pediu a camada é quem a recebe, e o interruptor só nasce
# quando alguém a desliga. Chega no <body data-movimento="0"> pelo mesmo motivo
# do tema e da cor: junto com o HTML, sem o quadro em que a tela abre animada e
# depois para.
MOVIMENTO_EXTRA = "movimento_extra"


def movimento_extra_ligado(db):
    row = db.execute("SELECT valor FROM config WHERE chave=?", (MOVIMENTO_EXTRA,)).fetchone()
    return not (row and row["valor"] == "0")


# Claro ou escuro (Configurações → Aparência → Modo), só no tema padrão. Chega no
# <html data-tema> pelo mesmo motivo do tema e da cor: junto com o HTML, sem o
# quadro escuro que depois clareia. "sistema" é resolvido no navegador (o servidor
# não sabe a preferência do aparelho). Ausente = escuro, o visual de sempre.
TEMA_MODO = "tema_modo"
TEMA_MODOS = ("escuro", "claro", "sistema")


def tema_modo_atual(db):
    row = db.execute("SELECT valor FROM config WHERE chave=?", (TEMA_MODO,)).fetchone()
    return row["valor"] if row and row["valor"] in TEMA_MODOS else "escuro"


# ---------------------------------------------------------------------------
# PIN de abertura (Configurações → Conta → "Pedir PIN ao abrir")
# ---------------------------------------------------------------------------
# A tranca gêmea da biometria, pra onde a biometria não chega: navegador, PWA e
# desktop. Mesmo buraco — a sessão de 7 dias abre o app sem pedir nada a quem
# pega o aparelho destravado — e mesma natureza: NÃO é um segundo login, não
# mexe na sessão nem sabe a senha. Também não cifra nada: o banco continua sendo
# o arquivo de sempre. Uma criptografia "destrancada pelo PIN" foi considerada e
# descartada por três motivos — o banco é lido com ninguém na tela (WorkManager e
# timers às 03:00/08:00/20:00, o assistente do Telegram a qualquer hora, e o
# Android mata o processo, então nenhuma chave "em memória" sobrevive até as 8h);
# 4 a 8 dígitos são forçáveis offline em segundos, então como CHAVE protegeriam
# quase nada contra roubo do arquivo; e PIN esquecido seria histórico perdido.
#
# A tranca vale no SERVIDOR, não só na tela: exigir_pin() recusa /api/* com 423
# enquanto a sessão não tiver `pin_ok`. "Abrir o app" = carregar a casca DEPOIS de
# PIN_TOLERANCIA_S sem nenhuma chamada: index() só apaga o flag nesse caso. Apagar
# a cada carregamento pedia o PIN em todo F5, troca de tema, auto-atualização,
# PF/PJ, segunda aba e até no precache de "/" do service worker. Um véu só de JS seria
# removível pelo inspetor; aqui, sem o PIN, nenhum número sai do banco. O que
# NÃO passa pela tranca: a casca (é ela que carrega o véu), /login e /logout (a
# saída de quem esqueceu o PIN é entrar de novo com a senha), os estáticos, as
# rotas do próprio PIN, o registro de erro do cliente (o véu também pode
# quebrar) e ROTAS_VIA_CRON_TOKEN — o alerta das 8h roda com o app fechado, e
# "fechado" é exatamente quando a tranca está de pé.
#
# O PIN é guardado como hash (pbkdf2, o mesmo hash_senha da senha), nunca em
# claro, e a rota genérica /api/config/<chave> não o lê nem o escreve: com o
# hash na mão, 10^4 tentativas offline levam segundos. Pelo mesmo motivo
# /api/pin/verificar tem freio: a partir de PIN_TENTATIVAS_LIVRES erros seguidos
# cada erro custa uma espera que dobra. O contador vive no processo (um usuário
# só) e zera no acerto.
#
# Ausente = DESLIGADO, como a biometria e ao contrário dos canais: tranca que
# ninguém pediu não pode nascer ligada. Definir o PIN pede a SENHA da conta;
# trocar ou remover pede o PIN atual OU a senha — a senha é a recuperação de
# quem esqueceu o PIN, e é por isso que "esqueci" não perde nada: /logout →
# /login com a senha → Configurações → remover ou trocar.
#
# O PIN é do ARQUIVO, não da instalação — como o master password de um .kdbx do
# KeePass. Por isso ele NÃO está em CHAVES_DA_INSTALACAO: restaurar um backup
# traz o PIN daquele backup (o do banco atual vai embora junto com o resto), e
# o banco de demonstração nasce sem PIN, porque copiar_credenciais() não o leva.
# Como exigir_pin() lê pin_ligado(get_db()) e get_db() segue db_path(), a tranca
# acompanha o banco ativo sem nenhuma regra extra. A senha, essa sim, é da
# instalação — e é exatamente por isso que ela serve de recuperação pra um
# backup cujo PIN ninguém lembra.
PIN_HASH = "pin_hash"
PIN_RE = re.compile(r"\d{4,8}")
PIN_TENTATIVAS_LIVRES = 5
PIN_ESPERA_BASE_S = 30
# Gêmeo de PIN_TOLERANCIA_MS (pin.js).
PIN_TOLERANCIA_S = 15 * 60

# O que é DESTA instalação e não do arquivo: /api/restore preserva estas chaves
# do banco atual, copiar_credenciais() as leva pro banco de demonstração, e
# set_config() se recusa a escrevê-las.
CHAVES_DA_INSTALACAO = ("auth_usuario", "auth_senha_hash", "secret_key")

# Endpoints que a tranca deixa passar (ver o comentário da seção).
PIN_ENDPOINTS_LIVRES = {
    "index", "login", "logout", "static",
    "pin_estado", "pin_verificar", "pin_trancar",
    "log_do_cliente",
}

_pin_falhas = {"seguidas": 0, "bloqueado_ate": 0.0}


def pin_hash_atual(db):
    row = db.execute("SELECT valor FROM config WHERE chave=?", (PIN_HASH,)).fetchone()
    return row["valor"] if row and row["valor"] else None


def pin_ligado(db):
    return pin_hash_atual(db) is not None


def _pin_destrancar():
    session["pin_ok"] = True
    session["pin_visto"] = time.time()


def _pin_recente():
    return session.get("pin_ok") and time.time() - session.get("pin_visto", 0) < PIN_TOLERANCIA_S


def _pin_zerar_falhas():
    _pin_falhas["seguidas"] = 0
    _pin_falhas["bloqueado_ate"] = 0.0


@app.before_request
def exigir_pin():
    """Registrado DEPOIS de exigir_login, então só roda pra quem já está logado
    (ou veio por cron_token, que é isento aqui também). Só vale pra /api/*: as
    páginas continuam sendo servidas, porque é a casca que traz o véu."""
    if not request.path.startswith("/api/"):
        return None
    if request.endpoint in PIN_ENDPOINTS_LIVRES or request.endpoint in ROTAS_VIA_CRON_TOKEN:
        return None
    if session.get("pin_ok"):
        session["pin_visto"] = time.time()
        return None
    if not pin_ligado(get_db()):
        return None
    return jsonify({"ok": False, "error": "PIN necessário", "trancado": True}), 423


def _autorizar_mudanca_pin(db, data):
    """PIN atual OU senha da conta. Sem PIN definido, só a senha serve. Devolve
    None quando autorizado, senão (mensagem, status)."""
    hash_pin = pin_hash_atual(db)
    senha = data.get("senha") or ""
    pin_atual = str(data.get("pin_atual") or "")
    if senha:
        row = db.execute("SELECT valor FROM config WHERE chave='auth_senha_hash'").fetchone()
        if row and check_password_hash(row["valor"], senha):
            return None
        return "senha incorreta", 403
    if hash_pin and pin_atual:
        if check_password_hash(hash_pin, pin_atual):
            return None
        return "PIN atual incorreto", 403
    if hash_pin:
        return "informe o PIN atual ou a senha da conta", 400
    return "informe a senha da conta", 400


@app.route("/api/pin", methods=["GET"])
def pin_estado():
    return jsonify({"ligado": pin_ligado(get_db())})


@app.route("/api/pin", methods=["PUT"])
def pin_definir():
    data = request.get_json(force=True)
    pin = str(data.get("pin") or "")
    if not PIN_RE.fullmatch(pin):
        return jsonify({"ok": False, "error": "o PIN tem de 4 a 8 dígitos"}), 400
    db = get_db()
    erro = _autorizar_mudanca_pin(db, data)
    if erro:
        return jsonify({"ok": False, "error": erro[0]}), erro[1]
    db.execute(
        "INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
        (PIN_HASH, hash_senha(pin)),
    )
    db.commit()
    # Quem acabou de definir o PIN já provou que o sabe: não faz sentido o véu
    # cair em cima da tela de Configurações no clique seguinte.
    _pin_destrancar()
    _pin_zerar_falhas()
    return jsonify({"ok": True})


@app.route("/api/pin", methods=["DELETE"])
def pin_remover():
    data = request.get_json(force=True, silent=True) or {}
    db = get_db()
    if not pin_ligado(db):
        return jsonify({"ok": True})
    erro = _autorizar_mudanca_pin(db, data)
    if erro:
        return jsonify({"ok": False, "error": erro[0]}), erro[1]
    db.execute("DELETE FROM config WHERE chave=?", (PIN_HASH,))
    db.commit()
    session.pop("pin_ok", None)
    _pin_zerar_falhas()
    return jsonify({"ok": True})


@app.route("/api/pin/verificar", methods=["POST"])
def pin_verificar():
    db = get_db()
    hash_pin = pin_hash_atual(db)
    if not hash_pin:
        _pin_destrancar()
        return jsonify({"ok": True})
    agora = time.time()
    restante = _pin_falhas["bloqueado_ate"] - agora
    if restante > 0:
        espera = int(restante) + 1
        return jsonify({"ok": False, "error": f"aguarde {espera} s", "espera": espera}), 429
    data = request.get_json(force=True, silent=True) or {}
    pin = str(data.get("pin") or "")
    if check_password_hash(hash_pin, pin):
        _pin_zerar_falhas()
        _pin_destrancar()
        return jsonify({"ok": True})
    _pin_falhas["seguidas"] += 1
    excedente = _pin_falhas["seguidas"] - PIN_TENTATIVAS_LIVRES
    if excedente >= 0:
        espera = PIN_ESPERA_BASE_S * (2 ** min(excedente, 6))   # 30s … 32min
        _pin_falhas["bloqueado_ate"] = agora + espera
        return jsonify({"ok": False, "error": f"aguarde {espera} s", "espera": espera}), 429
    restantes = PIN_TENTATIVAS_LIVRES - _pin_falhas["seguidas"]
    return jsonify({"ok": False, "error": "PIN incorreto", "restantes": restantes}), 403


@app.route("/api/pin/trancar", methods=["POST"])
def pin_trancar():
    """Chamado pela tela ao voltar de um tempo escondida (PWA "abre" sem
    recarregar a casca). Idempotente e sem PIN definido não faz nada."""
    session.pop("pin_ok", None)
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Page
# ---------------------------------------------------------------------------
@app.route("/")
def index():
    versao, arquivos = assets_versao_e_lista()
    db = get_db()
    # Qual PELE carregar (ver TEMAS_UI). É decidido aqui, no servidor, e não por
    # JS depois: os dois pares de CSS são <link> no <head>, então trocar de tela
    # sem recarregar exigiria injetar/remover folhas em tempo de execução e
    # conviver com um quadro pintado pelo tema errado.
    tema_ui = tema_ui_atual(db)
    # Boletos e assinaturas mensais seguem pro mês corrente ao abrir o app. Antes só
    # o resumo mensal do Telegram fazia isso, e ele roda no PF: no PJ as assinaturas
    # ficavam presas no mês em que foram lançadas. O miolo não gera duas vezes.
    _gerar_fixos_mes_corrente(db)
    # Só emite override quando o usuário ESCOLHEU uma cor NESTE tema. Sem escolha,
    # nenhum <style> extra sai e o CSS fica exatamente como está nos arquivos —
    # quem nunca abriu essa configuração não vê um pixel de diferença.
    # O tema padrão (redesenho de dez/2026) não tem cor de destaque: a ação é a tinta
    # do texto, como no protótipo aprovado. A cor gravada fica guardada e volta a
    # valer se o tema voltar a ter acento; o Vidro continua usando a dele.
    cor = cor_destaque_atual(db, tema_ui) if tema_ui != "aurora" else None
    # Primeiro uso: decidido aqui, no servidor, pelo mesmo motivo do tema — chega
    # junto com o HTML, então não existe o quadro em que o Dashboard aparece e some.
    # Perguntar depois, por /api/config, custaria uma ida ao servidor com a tela já
    # montada, e é justamente o pisca que o resto desta função evita.
    concluido = db.execute("SELECT valor FROM config WHERE chave=?", (ONBOARDING_CONCLUIDO,)).fetchone()
    # PIN de abertura: carregar a casca depois da tolerância É "abrir o app", então é
    # aqui que a tranca volta a cair — e o véu já vem no HTML, pelo mesmo motivo de
    # tudo acima: decidido por JS depois, existiria o quadro em que o Dashboard
    # aparece antes do véu. Sem PIN definido a sessão não é tocada (ver exigir_pin).
    pin_definido = pin_ligado(db)
    if pin_definido and not _pin_recente():
        session.pop("pin_ok", None)
    pin_pendente = pin_definido and not session.get("pin_ok")
    resp = make_response(render_template(
        "index.html", assets_versao=versao, assets_arquivos=arquivos,
        tema_ui=tema_ui, tema_vars=vars_do_tema(cor) if cor else None,
        onboarding_pendente=not (concluido and concluido["valor"]),
        pin_definido=pin_definido, pin_pendente=pin_pendente,
        movimento_extra=movimento_extra_ligado(db),
        tema_modo=tema_modo_atual(db) if tema_ui == "aurora" else "escuro",
        # Mesma razão do tema e do primeiro uso: chega junto com o HTML, então a
        # etiqueta "DEMO" do cabeçalho já nasce na tela em vez de aparecer um
        # instante depois — e nenhuma tela precisa perguntar ao servidor em que
        # banco ela está.
        demo=demo_ligado(), pj=pj_ligado(), cnpj=pj_habilitado() and not demo_ligado()))
    # A casca carrega o carimbo de versão dos estáticos, então ELA nunca pode vir do
    # cache — se vier, o carimbo vem velho junto e a auto-atualização não dispara
    # nunca. Sem Cache-Control explícito o navegador aplica heurística própria e
    # guarda o HTML assim mesmo (medido: o navegador continuou servindo um carimbo
    # de 34 segundos antes). "no-cache" ainda deixaria margem, porque uma resposta
    # dinâmica não tem Last-Modified/ETag pra revalidar contra; "no-store" não tem
    # ambiguidade nenhuma, e são 5KB por navegação. O modo offline não depende
    # disto: quem guarda a casca pra isso é o service worker, no Cache Storage,
    # que é independente do cache HTTP.
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ---------------------------------------------------------------------------
# Cor de destaque do tema (Configurações → Aparência)
# ---------------------------------------------------------------------------
# O tema Liquid Glass tem TRÊS acentos com papéis diferentes: o principal (laranja,
# `--color-accent`), o azul de patrimônio (`--color-accent-2`) e o verde de valores
# positivos (`--color-accent-3`). Só o principal é configurável — os outros dois
# carregam significado (verde = entrou dinheiro) e trocá-los não seria "mudar a cor
# do app", seria mentir sobre o número. Vermelho de perigo (.btn-danger,
# .ajuste-perigo) também fica fora pelo mesmo motivo.
# As peles do app. Cada uma é um par de CSS que ocupa a mesma posição na
# pilha (ver o <link> condicional em index.html e o cabeçalho de
# css/oneui-tokens.css) — é troca, não empilhamento: quem está num tema não
# carrega uma linha do CSS dos outros.
#
# `cor_padrao` é o acento que o ARQUIVO CSS do tema já traz. Não é a cor aplicada:
# sem escolha do usuário nenhum override é emitido e valem os valores do arquivo.
# Serve pra tela mostrar o nome e a bolinha certos enquanto ninguém escolheu nada.
# A ORDEM aqui é a ordem da folha de escolha (ver /api/tema → `uis`), então a
# padrão vem primeiro. As CHAVES não mudam nunca: "oneui" é o que está gravado em
# `config.tema_ui` de quem já escolheu e é por ela que o <head> do index.html
# decide qual par de CSS carregar — renomear a chave junto com o rótulo deixaria
# essas instalações apontando pra um tema que não existe mais (cairiam na padrão
# em silêncio, via tema_ui_atual). O rótulo é só o que a tela mostra.
TEMAS_UI = {
    # "oneui" (Padrão) e "onix" saíram em dez/2026: quatro forks de CSS faziam toda
    # mudança de layout custar quatro vezes. Os arquivos estão em
    # arquivo/temas-removidos/. Quem tinha um deles gravado cai no padrão
    # via tema_ui_atual().
    "aurora": {
        # Rótulo "Cofre" desde o redesenho de dez/2026; a CHAVE continua "aurora".
        "nome": "Cofre",
        "descricao": "Grafite, linhas finas, acento latão e números em destaque.",
        "cor_padrao": "#d4af6a",
        "cor_padrao_nome": "Latão",
    },
    "glass": {
        "nome": "Vidro",
        "descricao": "Material translúcido, cantos suaves e barra flutuante.",
        "cor_padrao": "#ff5f45",
        "cor_padrao_nome": "Coral",
    },
}
TEMA_UI_PADRAO = "aurora"

COR_DESTAQUE_PADRAO = "#ff5f45"

# Primeiro uso. Enquanto esta chave não existir, o app abre na tela de
# boas-vindas (ver #view-onboarding em index.html e views/onboarding.js) em vez
# do Dashboard. Guardada em `config` — e não em localStorage — porque é estado da
# INSTALAÇÃO, não do navegador: com a marca no aparelho, abrir o app de um
# segundo dispositivo repetia a configuração inicial de uma conta já configurada.
#
# Vale "1" tanto pra quem configurou tudo quanto pra quem pulou tudo: a pergunta
# que ela responde é "esta conta já passou pela tela de boas-vindas?", não "está
# tudo preenchido?". Nada aqui é obrigatório — o que ficou pra trás continua
# disponível em Configurações, e é isso que a última etapa diz.
ONBOARDING_CONCLUIDO = "onboarding_concluido"

# Luminosidade de cada degrau, medida na escala que já existia (ver tokens.css e
# glass-tokens.css). São ABSOLUTAS, não relativas ao tom base: 100/200 são tintas
# quase brancas e 800/900 são sombras profundas em qualquer cor — se dependessem da
# base, escolher um azul (que entra mais escuro que o coral) devolvia um "quase
# branco" que na verdade era azul médio. Só o 500 é a cor escolhida em si, e o 600
# acompanha ela um degrau abaixo pra não colar no 700.
_LUM_ACCENT = {"100": 0.97, "200": 0.93, "300": 0.84, "400": 0.75,
               "700": 0.36, "800": 0.26, "900": 0.18}

CORES_DESTAQUE = [
    {"nome": "Coral", "cor": COR_DESTAQUE_PADRAO},
    {"nome": "Laranja", "cor": "#ff9f0a"},
    {"nome": "Âmbar", "cor": "#ffd60a"},
    {"nome": "Verde", "cor": "#30d158"},
    {"nome": "Turquesa", "cor": "#32d8d8"},
    {"nome": "Azul", "cor": "#0a84ff"},
    {"nome": "Roxo", "cor": "#bf5af3"},
    {"nome": "Rosa", "cor": "#ff375f"},
]

_RE_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def _hex_para_hls(cor):
    r, g, b = (int(cor[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return colorsys.rgb_to_hls(r, g, b)


def _hls_para_hex(h, l, s):
    r, g, b = colorsys.hls_to_rgb(h, max(0.0, min(1.0, l)), max(0.0, min(1.0, s)))
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))


def escala_accent(cor):
    """Gera a escala 100–900 do acento principal a partir de UMA cor.

    Mantém o matiz exatamente como escolhido e mexe só em luminosidade, seguindo os
    mesmos degraus da escala que já existia. Duas travas existem porque o app é
    escuro e o acento aparece sobre vidro translúcido, onde a cor perde saturação
    aparente: a luminosidade da base entra numa faixa legível e a saturação tem
    piso. Sem elas, escolher um azul-marinho deixava botão e texto de acento
    ilegíveis sobre o fundo quase preto, e um tom lavado virava cinza.

    Devolve um dict pronto pra virar custom properties — é a ÚNICA implementação
    dessa conta: a tela recebe o resultado do servidor em vez de recalcular em JS,
    senão as duas contas divergiriam com o tempo."""
    if not _RE_HEX.match(cor or ""):
        cor = COR_DESTAQUE_PADRAO
    h, l, s = _hex_para_hls(cor)
    l = max(0.52, min(0.74, l))
    # Piso de saturação só pra cor que JÁ é colorida. Um cinza tem matiz
    # indefinido (o colorsys devolve 0 = vermelho), então forçar saturação nele
    # transformava "Grafite" num vermelho tijolo — escolher cinza tem que dar cinza.
    if s >= 0.12:
        s = max(0.45, min(1.0, s))
    vars_ = {f"--color-accent-{passo}": _hls_para_hex(h, lum, s)
             for passo, lum in _LUM_ACCENT.items()}
    vars_["--color-accent-500"] = _hls_para_hex(h, l, s)
    vars_["--color-accent-600"] = _hls_para_hex(h, max(0.42, l - 0.10), s)
    # `--color-accent` sozinho é o tom base: é o que a maior parte do CSS usa.
    vars_["--color-accent"] = _hls_para_hex(h, l, s)
    return vars_


# Verde de "entrou" e vermelho de "saiu". São os MESMOS valores que já estavam em
# glass-tokens.css, então sem escolha de cor nada muda de aparência.
POSITIVO_PADRAO = "#5ed77c"
NEGATIVO_PADRAO = "#ff8f7d"

# Faixa de matiz em que cada um continua querendo dizer o que quer dizer. Verde vai
# do lima ao esmeralda; vermelho vai do carmim ao vermelho-alaranjado — passar
# disso vira outra coisa (amarelo é "atenção", rosa é decoração) e o número perde o
# significado, que é justamente o que se está protegendo.
_FAIXA_POSITIVO = (110, 158)
_FAIXA_NEGATIVO = (350, 18)     # cruza o zero; sair daqui deixa de ser vermelho
# Abaixo desta distância angular do acento, os dois se confundem numa tela só.
_SEPARACAO_MIN = 35


def _dist_matiz(a, b):
    """Distância entre dois matizes, em graus, pelo caminho mais curto do círculo."""
    d = abs(a - b) % 360
    return min(d, 360 - d)


def _matiz_afastado(base, acento, faixa):
    """Matiz mais PRÓXIMO do original que fique longe o suficiente do acento.

    Mais próximo, e não mais distante, de propósito: o objetivo é continuar sendo
    verde/vermelho, então só se anda o necessário.

    Se a faixa inteira estiver perto demais do acento (acontece quando se escolhe
    justamente um vermelho, para o negativo), devolve o matiz ORIGINAL e avisa que
    não separou. Andar até a ponta da faixa nesse caso era pior que não andar: com
    acento vermelho, o negativo ia parar em 25° e virava laranja — deixava de dizer
    "negativo" pra dizer "atenção". Quem separa nesse caso é a luminosidade."""
    if _dist_matiz(base, acento) >= _SEPARACAO_MIN:
        return base, True
    ini, fim = faixa
    largura = (fim - ini) % 360 or 360
    candidatos = [(ini + i) % 360 for i in range(0, int(largura) + 1)]
    bons = [h for h in candidatos if _dist_matiz(h, acento) >= _SEPARACAO_MIN]
    if bons:
        return min(bons, key=lambda h: _dist_matiz(h, base)), True
    return base, False


def _afastar(cor_base, acento_hex, faixa):
    """Devolve (tom, tom_forte) da cor semântica, afastada do acento."""
    hb, lb, sb = _hex_para_hls(cor_base)
    ha, la, sa = _hex_para_hls(acento_hex)

    # Acento sem cor (cinza/grafite) não colide com matiz nenhum — o matiz dele nem
    # existe, o colorsys só devolve 0 porque precisa devolver alguma coisa. Tratar
    # isso como "vermelho" empurrava o negativo pra laranja sem nenhum motivo.
    if sa < 0.15:
        return _hls_para_hex(hb, lb, sb), _hls_para_hex(hb, max(0.30, lb - 0.11), min(1.0, sb + 0.05))

    novo_h, separou = _matiz_afastado(hb * 360, ha * 360, faixa)
    l, s_ = lb, sb
    if not separou:
        # A faixa inteira é perto demais do acento — acontece quando se escolhe
        # justamente um vermelho (pro negativo) ou um verde (pro positivo). Aqui NÃO
        # se troca de família: um "negativo" laranja diria outra coisa. Quem separa
        # passa a ser o peso: mesma cor, luminosidade afastada e mais saturação.
        # Clareia por padrão, porque sobre fundo quase preto clarear sempre é
        # legível e escurecer nem sempre; só escurece quando o acento já é claro
        # demais pra caber um degrau acima dele.
        l = max(0.46, la - 0.16) if la > 0.66 else min(0.84, la + 0.16)
        s_ = max(0.72, sb)
    # O degrau "forte" pinta TEXTO sobre fundo escuro (.btn-danger, .ajuste-perigo),
    # e não só barra de gráfico: escurecer sem piso deixava "Sair da conta" num
    # vermelho quase invisível quando o acento empurrava o negativo pra baixo.
    l_forte = min(0.72, max(0.55, l - 0.06))
    return (_hls_para_hex(novo_h / 360, l, s_),
            _hls_para_hex(novo_h / 360, l_forte, min(1.0, s_ + 0.08)))


def cores_semanticas(acento_hex):
    """Verde de positivo e vermelho de negativo, garantidamente distinguíveis do
    acento escolhido. Verde continua verde e vermelho continua vermelho: o que muda
    é o quanto dentro da própria família, nunca a família."""
    pos, pos_forte = _afastar(POSITIVO_PADRAO, acento_hex, _FAIXA_POSITIVO)
    neg, neg_forte = _afastar(NEGATIVO_PADRAO, acento_hex, _FAIXA_NEGATIVO)
    return {
        "--color-positivo": pos, "--color-positivo-forte": pos_forte,
        "--color-negativo": neg, "--color-negativo-forte": neg_forte,
    }


def tema_ui_atual(db):
    """Pele escolhida, ou a padrão. Um valor desconhecido no banco cai na padrão em
    vez de estourar: é o que impede um `tema_ui` digitado errado (ou sobrado de uma
    versão futura, num backup restaurado) de deixar a página sem folha de tema
    nenhuma."""
    row = db.execute("SELECT valor FROM config WHERE chave='tema_ui'").fetchone()
    valor = (row["valor"] or "").strip() if row else ""
    return valor if valor in TEMAS_UI else TEMA_UI_PADRAO


def _chave_cor(tema_ui):
    """A cor de destaque é gravada POR TEMA, e não uma só pro app.

    Os dois temas nascem de acentos diferentes (coral no vidro, azul de sistema no
    One UI) e uma cor só significaria que experimentar o outro tema apaga a
    escolha feita no primeiro — ou pior: leva o coral pra dentro de uma interface
    que só faz sentido em azul, que foi exatamente o que aconteceu quando o One UI
    ainda era uma rota de teste. A chave do vidro continua sendo a antiga, sem
    prefixo, pra não precisar migrar a escolha que já está gravada."""
    return "tema_cor_destaque" if tema_ui == "glass" else f"tema_cor_destaque_{tema_ui}"


def cor_destaque_atual(db, tema_ui=None):
    """Cor gravada PARA ESTE TEMA, ou None se o usuário nunca escolheu. None é
    diferente de 'a padrão': sem escolha o servidor não emite override nenhum e o
    CSS fica exatamente como está nos arquivos — nada muda pra quem não mexeu."""
    row = db.execute("SELECT valor FROM config WHERE chave=?",
                     (_chave_cor(tema_ui or tema_ui_atual(db)),)).fetchone()
    valor = (row["valor"] or "").strip() if row else ""
    return valor if _RE_HEX.match(valor) else None


def presets_do_tema(tema_ui):
    """A paleta de bolinhas, com o acento do PRÓPRIO tema garantido na lista.

    Sem isto, quem nunca escolheu cor no One UI via o nome da cor em vigor como
    "#3F8CFF" — nomeDaCor() (configuracoes.js) procura o hex entre os presets e cai
    no hex cru quando não acha. O coral já está na lista, então só o azul entra."""
    base = list(CORES_DESTAQUE)
    padrao = TEMAS_UI[tema_ui]["cor_padrao"]
    if not any(p["cor"].lower() == padrao.lower() for p in base):
        base.insert(0, {"nome": TEMAS_UI[tema_ui]["cor_padrao_nome"], "cor": padrao})
    return base


@app.route("/api/tema")
def get_tema():
    db = get_db()
    tema_ui = tema_ui_atual(db)
    cor = cor_destaque_atual(db, tema_ui)
    padrao = TEMAS_UI[tema_ui]["cor_padrao"]

    # `cor_efetiva` de cada pele é o que a bolinha da folha de escolha mostra: a cor
    # gravada PARA ELA (normalizada, porque é a normalizada que vai aparecer na
    # tela) ou, sem escolha, o acento que o arquivo CSS do tema já traz. Assim o
    # cartãozinho de cada opção prevê o que se vai ver ao trocar.
    uis = []
    for chave, meta in TEMAS_UI.items():
        propria = cor_destaque_atual(db, chave)
        uis.append({
            "id": chave,
            "nome": meta["nome"],
            "descricao": meta["descricao"],
            "cor_efetiva": escala_accent(propria)["--color-accent"] if propria else meta["cor_padrao"],
        })

    return jsonify({
        "cor": cor,
        "padrao": padrao,
        "presets": [{**p, "vars": vars_do_tema(p["cor"])} for p in presets_do_tema(tema_ui)],
        "vars": vars_do_tema(cor or padrao),
        "ui": tema_ui,
        "uis": uis,
    })


@app.route("/api/tema", methods=["PUT"])
def set_tema():
    """Grava a cor DO TEMA EM VIGOR e devolve a escala derivada, pra tela aplicar na
    hora sem recarregar (e sem refazer a conta do lado dela)."""
    data = request.get_json(force=True)
    cor = (data.get("cor") or "").strip()
    if cor and not _RE_HEX.match(cor):
        return jsonify({"ok": False, "error": "cor inválida (use #rrggbb)"}), 400
    db = get_db()
    tema_ui = tema_ui_atual(db)
    db.execute(
        "INSERT INTO config (chave, valor) VALUES (?, ?) "
        "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
        (_chave_cor(tema_ui), cor),
    )
    db.commit()
    padrao = TEMAS_UI[tema_ui]["cor_padrao"]
    return jsonify({"ok": True, "cor": cor or None, "vars": vars_do_tema(cor or padrao)})


@app.route("/api/tema/ui", methods=["PUT"])
def set_tema_ui():
    """Troca a pele. A tela recarrega depois disto: os dois pares de CSS são <link>
    no <head> renderizado pelo servidor, então não há como trocar sem recarregar —
    e recarregar é honesto, porque é uma escolha que se faz uma vez."""
    data = request.get_json(force=True)
    tema = (data.get("tema") or "").strip()
    if tema not in TEMAS_UI:
        return jsonify({"ok": False, "error": "tema desconhecido"}), 400
    db = get_db()
    db.execute(
        "INSERT INTO config (chave, valor) VALUES ('tema_ui', ?) "
        "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
        (tema,),
    )
    db.commit()
    return jsonify({"ok": True, "ui": tema})


def vars_do_tema(cor):
    """Tudo que o tema precisa emitir junto: a escala do acento MAIS o verde e o
    vermelho semânticos, que dependem do acento pra saber de quem se afastar.

    O afastamento é medido contra o acento JÁ NORMALIZADO, não contra o hex cru: a
    luminosidade da cor escolhida é presa numa faixa legível (ver escala_accent), e
    comparar com o valor original media distância de uma cor que nunca vai aparecer
    na tela. Um verde-escuro escolhido pelo usuário virava #41c84b no app, mas o
    positivo se afastava do #1b5e20 original e acabava mais escuro que o acento —
    exatamente ao contrário do pretendido."""
    escala = escala_accent(cor)
    return {**escala, **cores_semanticas(escala["--color-accent"])}


def assets_versao_e_lista():
    """Versão dos estáticos (maior mtime entre os .js/.css) + a lista deles.

    Serve pro index.html detectar sozinho que o app mudou e forçar a revalidação do
    cache do navegador — ver o <script> no topo do template. Sem isso, um aparelho
    que já tinha o app aberto continuava rodando o JS antigo mesmo com o servidor
    novo: os arquivos não têm hash no nome, então a URL é sempre a mesma e o
    navegador reusa o que guardou. O index.html não é estático (passa por
    render_template), então ele SEMPRE chega novo e pode carregar esse carimbo.

    É lido a cada request de propósito: o app é de um usuário só numa rede local, e
    ler o mtime de ~40 arquivos custa menos que o incômodo de ter que reiniciar o
    servidor pra que uma edição de CSS apareça."""
    raiz = os.path.join(BASE_DIR, "static")
    maior, arquivos = 0.0, []
    for sub in ("js", "css"):
        base = os.path.join(raiz, sub)
        for pasta, _dirs, nomes in os.walk(base):
            for nome in sorted(nomes):
                if not nome.endswith((".js", ".css")):
                    continue
                caminho = os.path.join(pasta, nome)
                try:
                    maior = max(maior, os.path.getmtime(caminho))
                except OSError:
                    continue
                rel = os.path.relpath(caminho, raiz).replace(os.sep, "/")
                arquivos.append(f"/static/{rel}")
    return str(int(maior)), arquivos


# ---------------------------------------------------------------------------
# Months
# ---------------------------------------------------------------------------
@app.route("/api/months")
def api_months():
    db = get_db()
    rows = db.execute("SELECT * FROM months ORDER BY ano, ordem").fetchall()
    return jsonify([dict(r) for r in rows])


def _garantir_ano_seedado(db, year):
    """Cria as 12 linhas de `months` do ano informado se ainda não existirem — extraído
    de api_months_create() pra ser reaproveitado por montar_resumo_mensal() (que
    precisa garantir que o mês SEGUINTE já existe, inclusive na virada dez/jan, antes
    de listar 'contas que vêm')."""
    existing = db.execute("SELECT COUNT(*) c FROM months WHERE ano=?", (year,)).fetchone()["c"]
    if existing == 0:
        for i, nome in enumerate(MESES, start=1):
            db.execute("INSERT INTO months (nome, ano, ordem) VALUES (?,?,?)", (nome, year, i))
        db.commit()


@app.route("/api/months", methods=["POST"])
def api_months_create():
    data = request.get_json(force=True)
    year = int(data.get("ano"))
    db = get_db()
    _garantir_ano_seedado(db, year)
    return jsonify({"ok": True})


@app.route("/api/months/<int:month_id>", methods=["PUT"])
def api_months_update(month_id):
    data = request.get_json(force=True)
    db = get_db()
    existing = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not existing:
        return jsonify({"ok": False, "erro": "mês não encontrado"}), 404
    # Preserva o valor atual pra campos não enviados (ex: salvar só CDI/IPCA não deve zerar imposto).
    db.execute(
        "UPDATE months SET cdi=?, ipca=?, imposto=? WHERE id=?",
        (data.get("cdi", existing["cdi"]), data.get("ipca", existing["ipca"]),
         data.get("imposto", existing["imposto"]), month_id),
    )
    db.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Generic CRUD factory for simple tables (lançamentos, compras/vendas, equip., câmbio)
# ---------------------------------------------------------------------------
def crud_routes(table, fields, month_scoped=True, listar=None):
    """IMPORTANTE: `table` e os nomes de coluna em `fields` vão direto em f-string na SQL
    (não dá pra parametrizar nome de tabela/coluna com '?' no sqlite3). Isso só é seguro
    porque toda chamada abaixo usa um `table`/`fields` fixo, escrito no próprio código —
    nunca passe um valor vindo de request.* aqui.

    `listar(db)`: substitui o GET da lista quando a tela precisa de mais do que
    SELECT * (o Inventário devolve cada item com anexos, garantia e parcelas já
    calculados). POST/PUT/DELETE continuam os genéricos."""
    @app.route(f"/api/{table}", methods=["GET"], endpoint=f"list_{table}")
    def list_items():
        db = get_db()
        if listar is not None:
            return jsonify(listar(db))
        if month_scoped:
            month_id = request.args.get("month_id")
            if month_id:
                rows = db.execute(f"SELECT * FROM {table} WHERE month_id=? ORDER BY id", (month_id,)).fetchall()
            else:
                rows = db.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()
        else:
            rows = db.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()
        return jsonify([dict(r) for r in rows])

    @app.route(f"/api/{table}", methods=["POST"], endpoint=f"create_{table}")
    def create_item():
        data = request.get_json(force=True)
        cols = [f for f in fields if f in data]
        placeholders = ",".join("?" for _ in cols)
        values = [data.get(c) for c in cols]
        db = get_db()
        cur = db.execute(f"INSERT INTO {table} ({','.join(cols)}) VALUES ({placeholders})", values)
        db.commit()
        return jsonify({"id": cur.lastrowid, "ok": True})

    @app.route(f"/api/{table}/<int:item_id>", methods=["PUT"], endpoint=f"update_{table}")
    def update_item(item_id):
        data = request.get_json(force=True)
        all_fields = fields + (["month_id"] if month_scoped else [])
        cols = [f for f in all_fields if f in data]
        if not cols:
            return jsonify({"ok": True})
        set_clause = ",".join(f"{c}=?" for c in cols)
        values = [data.get(c) for c in cols] + [item_id]
        db = get_db()
        db.execute(f"UPDATE {table} SET {set_clause} WHERE id=?", values)
        db.commit()
        return jsonify({"ok": True})

    @app.route(f"/api/{table}/<int:item_id>", methods=["DELETE"], endpoint=f"delete_{table}")
    def delete_item(item_id):
        db = get_db()
        db.execute(f"DELETE FROM {table} WHERE id=?", (item_id,))
        db.commit()
        return jsonify({"ok": True})


crud_routes("lancamentos", ["month_id", "tipo", "categoria", "descricao", "valor", "periodicidade", "data_vencimento", "dia_vencimento", "mes_vencimento", "ano_vencimento", "cancelado", "pago", "forma_pagamento", "pontual", "encerrado_apos", "banco", "data_compra"])
crud_routes(
    "compras_vendas",
    ["tipo", "item", "categoria", "qtd", "valor_unit", "imposto", "prioridade", "status", "comprador", "obs", "month_id", "parcelas", "data_compra"],
    month_scoped=True,
)
CAMPOS_EQUIPAMENTO = [
    "categoria", "item", "qtd", "valor_unit", "obs",
    "descricao", "marca", "modelo", "numero_serie", "valor_compra", "data_compra",
    "modalidade", "data_entrega", "garantia_legal_dias", "garantia_fabricante_meses",
    "garantia_estendida_meses", "compra_id", "lancamento_id", "foto_url", "nfe_chave",
    "loja", "condicao", "situacao", "emprestado_para", "local", "data_venda",
    "valor_venda", "link_url", "seguro_nome", "seguro_apolice", "seguro_ate", "seguro_valor",
    "origem", "forma_pagamento",
]
crud_routes("equipamentos", CAMPOS_EQUIPAMENTO, month_scoped=False, listar=lambda db: listar_inventario(db))
crud_routes("cambio", ["sigla", "nome", "valor_brl"], month_scoped=False)
# metas_alocacao (rebalanceamento de carteira) removida a pedido do usuário — tabela fica órfã no
# banco (sem DROP TABLE, mais seguro/reversível) mas não é mais exposta via API nem usada no front.


# ---------------------------------------------------------------------------
# Inventário (tela que substituiu "Patrimônio": os itens de casa)
# ---------------------------------------------------------------------------
# A tabela e a rota continuam `equipamentos` (ver ADD_COLUMN_MIGRATIONS). O que
# vive aqui é o que a lista devolve ALÉM das colunas: valor pra soma, garantia,
# arrependimento, vínculo com a compra do cartão e a lista de anexos — tudo
# calculado no servidor porque a Busca e o sino leem as mesmas regras, e uma
# conta feita só no JS divergiria delas na primeira correção.

GARANTIA_LEGAL_PADRAO_DIAS = 90   # CDC art. 26, II — bem durável
ARREPENDIMENTO_DIAS = 7           # CDC art. 49 — compra fora do estabelecimento
SITUACOES_FORA_DE_CASA = ("vendido", "descartado")
ANEXO_MAX_BYTES = {"foto": 4 * 1024 * 1024, "nfe": 10 * 1024 * 1024}
# Fim de garantia entra no sino com mais antecedência que um boleto: acionar a
# garantia é abrir chamado, mandar pra assistência, esperar laudo — uma semana
# não dá. Arrependimento usa a janela normal (são 7 dias no total).
NOTIF_GARANTIA_DIAS = 30


def _data_iso(valor):
    try:
        return datetime.strptime(valor, "%Y-%m-%d").date() if valor else None
    except (ValueError, TypeError):
        return None


def _somar_meses(d, meses):
    if not meses:
        return d
    total = d.year * 12 + (d.month - 1) + int(meses)
    ano, mes = divmod(total, 12)
    mes += 1
    return date(ano, mes, min(d.day, calendar.monthrange(ano, mes)[1]))


def valor_item_inventario(e):
    """Quanto o item vale HOJE pra soma do inventário. `valor_unit` (valor atual por
    unidade) manda quando preenchido; sem ele cai no total de compra — zero é "não
    preenchi", como no resto do app. É a mesma conta de SQL_VALOR_EQUIP (Busca)."""
    unit = e.get("valor_unit") or 0
    if unit > 0:
        return (e.get("qtd") if e.get("qtd") is not None else 1) * unit
    return e.get("valor_compra") or 0


# Gêmeo em SQL de valor_item_inventario, pra ORDER BY/faixa de valor da Busca.
SQL_VALOR_EQUIP = ("CASE WHEN IFNULL(e.valor_unit,0) > 0 THEN IFNULL(e.qtd,1)*e.valor_unit "
                   "ELSE IFNULL(e.valor_compra,0) END")


def inicio_da_garantia(e):
    """Compra online conta da ENTREGA (é quando o consumidor recebe o bem); presencial
    conta da compra. Sem data de entrega numa compra online, cai na compra — um
    piso, e a tela avisa que falta a entrega."""
    if e.get("modalidade") == "online" and e.get("data_entrega"):
        return _data_iso(e["data_entrega"])
    return _data_iso(e.get("data_compra"))


def garantia_do_item(e, hoje=None):
    """A garantia do fabricante JÁ CONTÉM a legal: "12 meses" no varejo é "3 legal
    + 9 contratual", então o prazo é o MAIOR dos dois, não a soma (somar dava 15
    meses pra um produto de 12). A estendida é outra coisa — comprada à parte,
    começa quando a do fabricante acaba — e essa sim soma no fim. `legal` NULL =
    90 dias. Devolve None sem data de início — e também quando NÃO HÁ garantia
    nenhuma (legal 0, sem fabricante nem estendida: o caso da compra numa loja do
    Paraguai, que não dá a garantia do CDC). Sem esse corte o item nascia "com
    garantia acabando hoje" e o sino avisava no mesmo dia do cadastro."""
    inicio = inicio_da_garantia(e)
    if not inicio:
        return None
    hoje = hoje or date.today()
    legal = e.get("garantia_legal_dias")
    legal = GARANTIA_LEGAL_PADRAO_DIAS if legal is None else int(legal)
    fabricante = int(e.get("garantia_fabricante_meses") or 0)
    estendida = int(e.get("garantia_estendida_meses") or 0)
    if legal <= 0 and fabricante <= 0 and estendida <= 0:
        return None
    fim_legal = inicio + timedelta(days=legal)
    fim_fabricante = max(fim_legal, _somar_meses(inicio, fabricante))
    fim = _somar_meses(fim_fabricante, estendida)
    dias = (fim - hoje).days
    return {
        "inicio": inicio.isoformat(), "fim_legal": fim_legal.isoformat(),
        "fim_fabricante": fim_fabricante.isoformat(), "fim": fim.isoformat(),
        "legal_dias": legal, "fabricante_meses": fabricante, "estendida_meses": estendida,
        "dias_restantes": dias, "ativa": dias >= 0,
        "estimada": e.get("modalidade") == "online" and not e.get("data_entrega"),
    }


def arrependimento_do_item(e, hoje=None):
    """7 dias a partir do recebimento, só em compra online. None fora disso."""
    if e.get("modalidade") != "online":
        return None
    base = _data_iso(e.get("data_entrega")) or _data_iso(e.get("data_compra"))
    if not base:
        return None
    hoje = hoje or date.today()
    ate = base + timedelta(days=ARREPENDIMENTO_DIAS)
    dias = (ate - hoje).days
    return {"ate": ate.isoformat(), "dias_restantes": dias, "dentro": dias >= 0,
            "estimado": not e.get("data_entrega")}


def seguro_do_item(e, hoje=None):
    """Só existe com seguradora OU validade preenchida. `ativo` = ainda dentro da
    validade; sem data de validade, `ativo` é None (não se sabe)."""
    if not (e.get("seguro_nome") or e.get("seguro_ate") or e.get("seguro_apolice")):
        return None
    hoje = hoje or date.today()
    ate = _data_iso(e.get("seguro_ate"))
    dias = (ate - hoje).days if ate else None
    return {"nome": e.get("seguro_nome"), "apolice": e.get("seguro_apolice"), "valor": e.get("seguro_valor"),
            "ate": ate.isoformat() if ate else None, "dias_restantes": dias,
            "ativo": (dias >= 0) if dias is not None else None}


def _rotulo_mes(m):
    return f"{m['nome'][:3]}/{m['ano']}" if m else ""


def vinculo_compra(db, e, hoje=None, cache=None):
    """O que pagou este item. Compra parcelada traz o saldo devedor: parcelas dos
    meses ANTERIORES ao corrente contam como pagas (a fatura deste mês pode ainda
    não ter sido paga — contar a de agora seria otimismo). Lançamento à vista só
    traz o que é: valor, mês, banco."""
    hoje = hoje or date.today()
    if e.get("compra_id"):
        c = (cache or {}).get(("compra", e["compra_id"]))
        if c is None:
            c = db.execute(
                """SELECT cv.*, m.nome mes_nome, m.ano mes_ano, m.ordem mes_ordem
                   FROM compras_vendas cv LEFT JOIN months m ON m.id = cv.month_id WHERE cv.id=?""",
                (e["compra_id"],),
            ).fetchone()
            c = dict(c) if c else False
            if cache is not None:
                cache[("compra", e["compra_id"])] = c
        if not c:
            return {"tipo": "compra", "id": e["compra_id"], "orfao": True}
        total = (c.get("valor_unit") or 0) * (c.get("qtd") if c.get("qtd") is not None else 1)
        parcelas = int(c.get("parcelas") or 1)
        out = {"tipo": "compra", "id": c["id"], "item": c["item"], "valor_total": total,
               "parcelas": parcelas, "mes": _rotulo_mes({"nome": c["mes_nome"], "ano": c["mes_ano"]}) if c.get("mes_nome") else ""}
        if parcelas > 1 and c.get("mes_ano"):
            inicio_idx = c["mes_ano"] * 12 + c["mes_ordem"]
            hoje_idx = hoje.year * 12 + hoje.month
            pagas = max(0, min(parcelas, hoje_idx - inicio_idx))
            valor_parcela = total / parcelas
            out.update({"pagas": pagas, "faltam": parcelas - pagas,
                        "valor_parcela": valor_parcela, "restante": (parcelas - pagas) * valor_parcela})
        return out
    if e.get("lancamento_id"):
        l = (cache or {}).get(("lanc", e["lancamento_id"]))
        if l is None:
            l = db.execute(
                """SELECT l.*, m.nome mes_nome, m.ano mes_ano FROM lancamentos l
                   LEFT JOIN months m ON m.id = l.month_id WHERE l.id=?""",
                (e["lancamento_id"],),
            ).fetchone()
            l = dict(l) if l else False
            if cache is not None:
                cache[("lanc", e["lancamento_id"])] = l
        if not l:
            return {"tipo": "lancamento", "id": e["lancamento_id"], "orfao": True}
        return {"tipo": "lancamento", "id": l["id"], "item": l["descricao"], "valor_total": l["valor"] or 0,
                "banco": l.get("banco"), "subtipo": l.get("tipo"),
                "mes": _rotulo_mes({"nome": l["mes_nome"], "ano": l["mes_ano"]}) if l.get("mes_nome") else ""}
    return None


def enriquecer_item_inventario(db, e, hoje=None, anexos=None, cache=None):
    """`e` é um dict da tabela; devolve o mesmo dict com os derivados. `anexos` é a
    lista já buscada deste item (a lista inteira busca tudo de uma vez)."""
    hoje = hoje or date.today()
    if anexos is None:
        anexos = [dict(r) for r in db.execute(
            "SELECT id, tipo, nome, mime, tamanho FROM anexos WHERE equipamento_id=?", (e["id"],)).fetchall()]
    e["anexos"] = anexos
    e["valor"] = valor_item_inventario(e)
    e["fora_de_casa"] = (e.get("situacao") or "em_uso") in SITUACOES_FORA_DE_CASA
    e["garantia"] = garantia_do_item(e, hoje)
    e["arrependimento"] = arrependimento_do_item(e, hoje)
    e["seguro"] = seguro_do_item(e, hoje)
    e["compra"] = vinculo_compra(db, e, hoje, cache)
    return e


def listar_inventario(db):
    hoje = date.today()
    itens = [dict(r) for r in db.execute("SELECT * FROM equipamentos ORDER BY id").fetchall()]
    por_item = {}
    for a in db.execute("SELECT id, equipamento_id, tipo, nome, mime, tamanho FROM anexos ORDER BY id").fetchall():
        por_item.setdefault(a["equipamento_id"], []).append(
            {"id": a["id"], "tipo": a["tipo"], "nome": a["nome"], "mime": a["mime"], "tamanho": a["tamanho"]})
    cache = {}
    return [enriquecer_item_inventario(db, e, hoje, por_item.get(e["id"], []), cache) for e in itens]


# ---------------------------------------------------------------------------
# Leitura da nota fiscal (Inventário → "Anexar nota" preenche o cadastro)
# ---------------------------------------------------------------------------
# Dois formatos: o XML da NF-e (o documento de verdade, estruturado — a leitura
# é exata) e o DANFE em PDF (a impressão, que é o que loja manda por e-mail — a
# leitura é por texto, com o cuidado de que o pdfplumber INTERCALA colunas
# vizinhas: a chave de acesso sai misturada com o endereço do emitente, por
# isso ela é achada no fluxo de dígitos da página inteira e validada pelo DV,
# e não por um regex de "11 grupos de 4"). Foto de nota não é lida (sem OCR).
#
# O que sai daqui é SUGESTÃO pro formulário: o front só preenche campo vazio.

# 2 casas no DANFE ("5.149,20"), 3 na impressão do Portal da NF-e ("3.799,000") —
# e formato americano ("6,649.30") no DANFE que o SAP da Samsung emite.
# O americano vem primeiro e os dois têm lookahead: sem isso "6,649.30" casava
# como o brasileiro "6,649" e virava R$ 6,65.
RE_DINHEIRO = re.compile(r"\d{1,3}(?:,\d{3})*\.\d{2}(?!\d)|\d{1,3}(?:\.\d{3})*,\d{2,3}(?![\d.])")


def _num_br(txt):
    """Número em BR ("5.149,20") ou US ("6,649.30"): quem decide é o ÚLTIMO
    separador. Só ponto com 2 casas ("5782.00") é decimal americano; só ponto com
    3 ("1.000") é milhar brasileiro."""
    try:
        t = txt.strip()
        if "," in t and "." in t:
            if t.rfind(",") > t.rfind("."):
                t = t.replace(".", "").replace(",", ".")
            else:
                t = t.replace(",", "")
        elif "," in t:
            t = t.replace(",", ".")
        elif "." in t and len(t.rsplit(".", 1)[1]) == 3:
            t = t.replace(".", "")
        return float(t)
    except (ValueError, AttributeError):
        return None


def chave_nfe_valida(chave):
    """44 dígitos, modelo 55 (NF-e) ou 65 (NFC-e) e dígito verificador mod 11."""
    if not re.fullmatch(r"\d{44}", chave or "") or chave[20:22] not in ("55", "65"):
        return False
    soma, peso = 0, 2
    for d in reversed(chave[:43]):
        soma += int(d) * peso
        peso = 2 if peso == 9 else peso + 1
    resto = soma % 11
    dv = 0 if resto < 2 else 11 - resto
    return dv == int(chave[43])


def _achar_chave_nfe(texto):
    m = re.search(r"NFe(\d{44})", texto)
    if m and chave_nfe_valida(m.group(1)):
        return m.group(1)
    digitos = re.sub(r"\D", "", texto)
    for i in range(0, max(0, len(digitos) - 43)):
        cand = digitos[i:i + 44]
        if chave_nfe_valida(cand):
            return cand
    return None


PALAVRAS_MINUSCULAS = {"de", "da", "do", "das", "dos", "e", "com", "para", "em", "a", "o", "sem"}


def _titulo(txt):
    """'KABUM S.A.' -> 'Kabum S.A.'; siglas curtas ficam como estão; preposição
    fica minúscula ('PLACA DE VIDEO' -> 'Placa de Video')."""
    if not txt:
        return txt
    out = []
    for w in txt.split():
        if w.lower() in PALAVRAS_MINUSCULAS:
            out.append(w.lower())
        # Sigla curta, abreviação com ponto e código com dígito ("7950X3D") ficam.
        elif (len(w) <= 3 and w.isupper()) or "." in w or re.search(r"\d", w):
            out.append(w)
        else:
            out.append(w.capitalize())
    return " ".join(out)


def _garantia_e_serie(texto):
    """'GARANTIA 12 MESES - N.SERIE OU IMEI 9MH7350U40168' (padrão da Kabum e de
    boa parte do varejo) — as duas informações que mais faltam na hora de acionar."""
    out = {}
    m = re.search(r"GARANTIA\s*(?:DE\s*)?(\d{1,3})\s*MES", texto, re.IGNORECASE)
    if m:
        out["garantia_fabricante_meses"] = int(m.group(1))
    m = re.search(r"GARANTIA\s*(?:DE\s*)?(\d{1,2})\s*ANO", texto, re.IGNORECASE)
    if m and "garantia_fabricante_meses" not in out:
        out["garantia_fabricante_meses"] = int(m.group(1)) * 12
    # "N.SERIE OU IMEI 9MH…" (Kabum), "IMEI/SERIAL: 3501… , 3502…" (Samsung, dual SIM).
    # O número tem que ter DÍGITO: "IMEI/SERIAL: 3501…" casava "IMEI" + "/" + "SERIAL".
    m = re.search(r"(?:N[.º°]?\s*S[EÉ]RIE|SERIAL|IMEI)[^A-Z0-9]{0,20}(?:OU\s+IMEI\s+)?((?=[A-Z0-9-]{5,})[A-Z0-9-]*\d[A-Z0-9-]*)(?:\s*,\s*((?=[A-Z0-9-]{5,})[A-Z0-9-]*\d[A-Z0-9-]*))?", texto, re.IGNORECASE)
    if m:
        out["numero_serie"] = " / ".join(g.upper() for g in m.groups() if g)
    m = re.search(r"\bModelo:\s*([A-Z0-9][A-Z0-9/.-]{2,})", texto, re.IGNORECASE)
    if m:
        out["modelo"] = m.group(1)
    return out


def _nome_e_modelo(descricao):
    """Nome = até a primeira vírgula (o resto é ficha técnica); modelo = o código
    depois do último ' - ' quando parece part number (letras E dígitos, até duas
    palavras: 'NED3080019IA-132AA V1'); marca = o segundo campo da vírgula quando
    é UMA palavra só ('PLACA DE VIDEO, PALIT, GEFORCE…' — o jeito da Amazon)."""
    desc = re.sub(r"\s+", " ", descricao).strip(" -,")
    campos = [c.strip() for c in desc.split(",")]
    nome = _titulo(campos[0])
    marca = None
    if len(campos) > 1 and re.fullmatch(r"[A-Za-z][A-Za-z-]{1,20}", campos[1] or ""):
        marca = _titulo(campos[1])
    modelo = None
    if " - " in desc:
        cauda = desc.rsplit(" - ", 1)[1].strip()
        if len(cauda.split()) <= 2 and re.search(r"\d", cauda) and re.search(r"[A-Za-z]", cauda) and len(cauda) <= 30:
            modelo = cauda
    return nome, modelo, marca


def ler_nfe_xml(dados):
    import xml.etree.ElementTree as ET
    raiz = ET.fromstring(dados)

    def achar(el, caminho):
        # NF-e tem namespace; procurar pelo nome local evita amarrar na versão.
        partes = caminho.split("/")
        atual = [el]
        for parte in partes:
            prox = []
            for a in atual:
                prox += [c for c in a.iter() if c.tag.split("}")[-1] == parte]
            atual = prox
            if not atual:
                return None
        return atual[0]

    def txt(el, caminho):
        f = achar(el, caminho) if el is not None else None
        return (f.text or "").strip() if f is not None and f.text else None

    inf = achar(raiz, "infNFe")
    if inf is None:
        raise ValueError("não é um XML de NF-e")
    chave = re.sub(r"\D", "", inf.get("Id") or "")
    dados_out = {
        "chave": chave if chave_nfe_valida(chave) else None,
        "loja": _titulo(txt(inf, "emit/xNome")),
        "valor_total": _num_br((txt(inf, "total/ICMSTot/vNF") or "").replace(".", ",")) if txt(inf, "total/ICMSTot/vNF") else None,
        "data": (txt(inf, "ide/dhEmi") or txt(inf, "ide/dEmi") or "")[:10] or None,
        "produtos": [],
    }
    for det in [c for c in inf.iter() if c.tag.split("}")[-1] == "det"]:
        desc = txt(det, "prod/xProd") or ""
        nome, modelo, marca = _nome_e_modelo(desc)
        prod = {"descricao": desc, "nome": nome, "modelo": modelo,
                "qtd": float(txt(det, "prod/qCom") or 1), "valor_unit": float(txt(det, "prod/vUnCom") or 0),
                "valor_total": float(txt(det, "prod/vProd") or 0), "marca": txt(det, "prod/marca") or marca}
        prod.update(_garantia_e_serie(txt(det, "infAdProd") or ""))
        dados_out["produtos"].append(prod)
    if not dados_out["valor_total"] and dados_out["produtos"]:
        dados_out["valor_total"] = sum(pr["valor_total"] for pr in dados_out["produtos"])
    dados_out["online"] = bool(achar(inf, "transp/transporta")) or _num_br((txt(inf, "total/ICMSTot/vFrete") or "0").replace(".", ",")) > 0
    return dados_out


# Linha do produto no DANFE: código (pode ser alfanumérico, ASIN da Amazon),
# descrição OPCIONAL (a Amazon imprime a descrição em linhas separadas, ANTES
# da linha do código), NCM (8 dígitos), CST, CFOP, unidade, qtd, v.unit, v.total.
# A cauda (depois da unidade) é lida à parte: normalmente "qtd v.unit v.total …",
# mas o DANFE da Samsung quebra a linha antes da quantidade e ali sobram só as
# alíquotas — nesse caso qtd=1 e o valor vem do total da nota.
RE_LINHA_PRODUTO = re.compile(r"^(\S+)(?:\s+(.+?))?\s+(\d{8})\s+\d{2,4}\s+\d{4}\s*([A-Z]{1,3})\b(.*)$")
RE_DATA = re.compile(r"\b(\d{2}[/.]\d{2}[/.]\d{4})\b")


def _linha_parece_descricao(ln):
    """Descrição de produto no DANFE é CAIXA ALTA; o que vem em caixa mista no
    mesmo bloco é observação fiscal ("Cobranca do ICMS Destino…", "Processo n…")."""
    letras = [c for c in ln if c.isalpha()]
    if len(letras) < 3:
        return False
    maiusc = sum(1 for c in letras if c.isupper())
    return maiusc / len(letras) >= 0.75


def ler_danfe_texto(texto):
    # O DANFE da Samsung imprime a borda esquerda como um "I " no começo de cada
    # linha; sai antes de qualquer regex ancorada no início.
    linhas = [re.sub(r"^I\s+", "", ln.strip()) for ln in texto.splitlines()]
    texto = "\n".join(linhas)
    out = {"chave": _achar_chave_nfe(texto), "loja": None, "valor_total": None, "data": None, "produtos": []}

    m = re.search(r"RECEBEMOS DE\s+(.+?)\s+OS PRODUTOS", texto, re.IGNORECASE | re.DOTALL)
    if m:
        out["loja"] = _titulo(re.sub(r"\s+", " ", m.group(1)))
    else:
        for i, ln in enumerate(linhas):
            if "IDENTIFICAÇÃO DO EMITENTE" in ln.upper() and i + 1 < len(linhas):
                out["loja"] = _titulo(re.sub(r"\s*DANFE.*$", "", linhas[i + 1]))
                break
    if not out["loja"]:
        # Sem canhoto nem rótulo: a razão social é a primeira linha do topo que
        # termina em LTDA/S.A./EIRELI (o resto da linha é o título do documento).
        for ln in linhas[:15]:
            m = re.match(r"^\W*(.+?\b(?:LTDA|S\.?A\.?|S/A|EIRELI)\b\.?)", ln, re.IGNORECASE)
            if m and len(m.group(1)) > 6:
                out["loja"] = _titulo(m.group(1))
                break

    # "DATA DA EMISSÃO 09/12/2024" (Kabum, mesma linha) ou "DATA EMISSÃO" com a
    # data na linha de baixo, junto do nome do destinatário (Amazon).
    for i, ln in enumerate(linhas):
        if re.search(r"DATA\s+(?:D[AE]\s+)?EMISS[ÃA]O", ln, re.IGNORECASE):
            trecho = " ".join(linhas[i:i + 3])
            m = RE_DATA.search(trecho[trecho.upper().find("EMISS"):])
            if m:
                d, mo, a = re.split(r"[/.]", m.group(1))
                out["data"] = f"{a}-{mo}-{d}"
                break

    # "VALOR TOTAL DA NOTA" é o último rótulo da fileira; o valor é o último
    # número de dinheiro da linha seguinte.
    for i, ln in enumerate(linhas):
        if "VALOR TOTAL DA NOTA" in ln.upper() and i + 1 < len(linhas):
            vals = RE_DINHEIRO.findall(linhas[i + 1])
            if vals:
                out["valor_total"] = _num_br(vals[-1])
            break
    if out["valor_total"] is None:
        m = re.search(r"VLR\.? TOTAL (?:DA )?NOTA.*?\n.*?(\d{1,3}(?:\.\d{3})*,\d{2})", texto, re.IGNORECASE)
        if m:
            out["valor_total"] = _num_br(m.group(1))

    # Produtos: da linha "DADOS DO(S) PRODUTO(S)" até "DADOS ADICIONAIS"/"CÁLCULO
    # DO ISSQN". Uma linha que casa RE_LINHA_PRODUTO é um produto; linha de texto
    # em caixa alta é descrição — do produto anterior (Kabum quebra a descrição
    # DEPOIS da linha do código) ou do próximo (Amazon imprime ANTES), decidido
    # por quem chegar: sem produto aberto, fica pendente pro próximo.
    ini = next((i for i, ln in enumerate(linhas) if re.search(r"DADOS DOS? PRODUTOS?", ln, re.IGNORECASE)), None)
    fim = next((i for i, ln in enumerate(linhas) if i > (ini or 0) and re.search(r"DADOS ADICIONAIS|C[ÁA]LCULO DO ISSQN", ln, re.IGNORECASE)), len(linhas))
    if ini is not None:
        atual, pendentes = None, []
        for ln in linhas[ini + 1:fim]:
            m = RE_LINHA_PRODUTO.match(ln)
            if m:
                nums = re.findall(r"\d[\d.,]*", m.group(5))
                atual = {"descricao": " ".join(pendentes + ([m.group(2)] if m.group(2) else [])),
                         "qtd": (_num_br(nums[0]) if len(nums) >= 3 else None) or 1,
                         "valor_unit": _num_br(nums[1]) if len(nums) >= 3 else None,
                         "valor_total": _num_br(nums[2]) if len(nums) >= 3 else None, "_extra": []}
                pendentes = []
                out["produtos"].append(atual)
            elif ln and not re.match(r"^(CÓD|COD|ALIQ)", ln, re.IGNORECASE) and _linha_parece_descricao(ln):
                if atual is not None and not atual.get("_fechou"):
                    atual["descricao"] += " " + ln
                else:
                    pendentes.append(ln)
            elif atual is not None:
                # Linha de observação fiscal no meio: o que vier em caixa alta
                # depois dela já não é continuação da descrição. Mas ela pode
                # trazer "Modelo: …" (Samsung), então fica guardada pra ficha.
                atual["_fechou"] = True
                atual["_extra"].append(ln)
        for pr in out["produtos"]:
            pr.pop("_fechou", None)
            # Série/IMEI e modelo podem estar fora do bloco de produtos ("DADOS
            # ADICIONAIS" da Samsung: "IMEI/SERIAL: …"); com um produto só, vale.
            fonte = pr["descricao"] + "\n" + "\n".join(pr.pop("_extra"))
            if len(out["produtos"]) == 1:
                fonte += "\n" + texto
            info = _garantia_e_serie(fonte)
            # A ficha de garantia/série vem colada na descrição no DANFE; sai do
            # nome, senão vira "…GARANTIA 12 MESES - N.SERIE…" no cadastro.
            desc_limpa = re.split(r"\bGARANTIA\b", pr["descricao"], flags=re.IGNORECASE)[0]
            pr["nome"], pr["modelo"], pr["marca"] = _nome_e_modelo(desc_limpa)
            pr["descricao"] = re.sub(r"\s+", " ", desc_limpa).strip(" -,")
            pr.update({k: v for k, v in info.items() if v})
            if pr["valor_total"] is None and len(out["produtos"]) == 1:
                pr["valor_total"] = out["valor_total"]
                pr["valor_unit"] = out["valor_total"]

    # Online = tem frete. "FRETE POR CONTA" traz a modalidade: 0–4 alguém paga o
    # transporte (entrega), 9 = sem frete (retirou na loja).
    m = re.search(r"\b([0-9])\s*-\s*(?:EMITENTE|CONTRAT|REMETENTE|DESTINAT|TERCEIRO|SEM FRETE|PR[OÓ]PRIO)", texto, re.IGNORECASE)
    if m:
        out["online"] = m.group(1) != "9"
    else:
        out["online"] = bool(re.search(r"\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}", texto.split("TRANSPORTADOR", 1)[-1][:400])) if "TRANSPORTADOR" in texto.upper() else False
    return out


# Impressão da consulta no Portal da NF-e (nfe.fazenda.gov.br → "Imprimir"): o
# terceiro formato que aparece por aqui — é o que se guarda quando a loja não
# manda o DANFE (a Vivo, por exemplo). Layout de ficha, um rótulo por linha e o
# valor na linha de baixo; a linha do produto tem qtd com 4 casas e valor com 3
# ("1 UP2 CONSOLE PS5 825GB DIGITAL BR 1,0000 UNI 3.999,000"), que é o que a
# distingue de qualquer outra linha.
RE_PRODUTO_PORTAL = re.compile(r"^\d{1,3}\s+(.+?)\s+(\d+,\d{4})\s+([A-Z]{2,4})\s+(\d{1,3}(?:\.\d{3})*,\d{3})$")


def ler_portal_nfe_texto(texto):
    linhas = [ln.strip() for ln in texto.splitlines()]
    out = {"chave": _achar_chave_nfe(texto), "loja": None, "valor_total": None, "data": None, "produtos": []}

    # Emitente: a primeira linha "CNPJ  NOME  IE  UF" (o destinatário é CPF).
    for ln in linhas:
        m = re.match(r"^\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}\s+(.+?)(?:\s+\d{5,})?\s+[A-Z]{2}$", ln)
        if m:
            out["loja"] = _titulo(m.group(1))
            break

    for i, ln in enumerate(linhas):
        if "DATA DE EMISS" in ln.upper():
            m = RE_DATA.search(" ".join(linhas[i:i + 3]))
            if m:
                d, mo, a = m.group(1).split("/")
                out["data"] = f"{a}-{mo}-{d}"
            break

    for i, ln in enumerate(linhas):
        if "VALOR TOTAL DA NOTA" in ln.upper() and i + 1 < len(linhas):
            vals = RE_DINHEIRO.findall(linhas[i + 1])
            if vals:
                out["valor_total"] = _num_br(vals[-1])
            break

    for ln in linhas:
        m = RE_PRODUTO_PORTAL.match(ln)
        if m:
            desc = m.group(1)
            nome, modelo, marca = _nome_e_modelo(desc)
            pr = {"descricao": desc, "nome": nome, "modelo": modelo, "marca": marca,
                  "qtd": _num_br(m.group(2)) or 1, "valor_total": _num_br(m.group(4))}
            pr["valor_unit"] = pr["valor_total"] / pr["qtd"] if pr["qtd"] else pr["valor_total"]
            pr.update(_garantia_e_serie(texto))
            out["produtos"].append(pr)

    # "Presença do Comprador": 1 = presencial; 2, 3, 4 e 9 = não presencial.
    m = re.search(r"(\d)\s*-\s*Opera[çc][ãa]o\s+(?:n[ãa]o\s+)?presencial", texto, re.IGNORECASE)
    out["online"] = (m.group(1) != "1") if m else False
    return out


def ler_danfe_pdf(dados):
    with pdfplumber.open(io.BytesIO(dados)) as pdf:
        texto = "\n".join((pg.extract_text() or "") for pg in pdf.pages)
    if not texto.strip():
        raise ValueError("o PDF não tem texto (é uma imagem? aí precisa digitar)")
    if "PORTAL DA NOTA FISCAL" in texto[:400].upper():
        return ler_portal_nfe_texto(texto)
    return ler_danfe_texto(texto)


@app.route("/api/inventario/ler_nfe", methods=["POST"])
def inventario_ler_nfe():
    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    dados = arquivo.read()
    nome = arquivo.filename.lower()
    try:
        if nome.endswith(".xml") or dados.lstrip()[:5] == b"<?xml" or b"<NFe" in dados[:2000] or b"<nfeProc" in dados[:2000]:
            lido = ler_nfe_xml(dados)
        elif nome.endswith(".pdf") or dados[:5] == b"%PDF-":
            lido = ler_danfe_pdf(dados)
        else:
            return jsonify({"ok": False, "error": "só leio nota em PDF (DANFE) ou XML — foto da nota fica só anexada"}), 400
    except Exception as e:  # noqa: BLE001 — qualquer falha de leitura vira "não consegui ler", nunca 500
        app.logger.warning("ler_nfe falhou: %s", e)
        return jsonify({"ok": False, "error": f"não consegui ler a nota ({e})"}), 400
    achou = any([lido.get("chave"), lido.get("loja"), lido.get("valor_total"), lido.get("produtos")])
    if not achou:
        return jsonify({"ok": False, "error": "não reconheci uma nota fiscal nesse arquivo"}), 400
    return jsonify({"ok": True, **lido})


@app.route("/api/inventario/compras")
def inventario_compras_candidatas():
    """Candidatos pro vínculo "pago com": compras parceladas e lançamentos do cartão,
    do mais recente pro mais antigo, filtrados por `q`. Uma lista só, com `tipo`
    dizendo de onde veio — a tela mostra os dois juntos porque quem escolhe não
    sabe (nem precisa saber) em qual tabela a compra foi parar."""
    q = (request.args.get("q") or "").strip()
    db = get_db()
    like = f"%{q}%"
    out = []
    for c in db.execute(
        """SELECT cv.id, cv.item, cv.qtd, cv.valor_unit, cv.parcelas, cv.data_compra, m.nome mes_nome, m.ano mes_ano
           FROM compras_vendas cv LEFT JOIN months m ON m.id = cv.month_id
           WHERE cv.tipo='compra' AND (? = '' OR cv.item LIKE ?)
           ORDER BY m.ano DESC, m.ordem DESC, cv.id DESC LIMIT 40""", (q, like),
    ).fetchall():
        total = (c["valor_unit"] or 0) * (c["qtd"] if c["qtd"] is not None else 1)
        out.append({"tipo": "compra", "id": c["id"], "item": c["item"], "valor_total": total,
                    "parcelas": c["parcelas"] or 1, "data_compra": c["data_compra"],
                    "mes": _rotulo_mes({"nome": c["mes_nome"], "ano": c["mes_ano"]}) if c["mes_nome"] else ""})
    for l in db.execute(
        """SELECT l.id, l.descricao, l.valor, l.banco, l.data_compra, m.nome mes_nome, m.ano mes_ano
           FROM lancamentos l LEFT JOIN months m ON m.id = l.month_id
           WHERE l.tipo='cartao' AND l.cancelado=0 AND (? = '' OR l.descricao LIKE ?)
           ORDER BY m.ano DESC, m.ordem DESC, l.id DESC LIMIT 40""", (q, like),
    ).fetchall():
        out.append({"tipo": "lancamento", "id": l["id"], "item": l["descricao"], "valor_total": l["valor"] or 0,
                    "parcelas": 1, "banco": l["banco"], "data_compra": l["data_compra"],
                    "mes": _rotulo_mes({"nome": l["mes_nome"], "ano": l["mes_ano"]}) if l["mes_nome"] else ""})
    return jsonify(out)


@app.route("/api/equipamentos/<int:item_id>/anexos", methods=["POST"])
def subir_anexo_equipamento(item_id):
    """multipart: `file` + `tipo` (foto|nfe). Um por tipo: subir de novo substitui o
    anterior — e como o id novo é outro, o cache do navegador nunca serve a foto
    velha no lugar da nova."""
    db = get_db()
    if not db.execute("SELECT 1 FROM equipamentos WHERE id=?", (item_id,)).fetchone():
        return jsonify({"ok": False, "error": "item não encontrado"}), 404
    tipo = (request.form.get("tipo") or "").strip()
    if tipo not in ANEXO_MAX_BYTES:
        return jsonify({"ok": False, "error": "tipo inválido"}), 400
    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    dados = arquivo.read()
    if len(dados) > ANEXO_MAX_BYTES[tipo]:
        mb = ANEXO_MAX_BYTES[tipo] // (1024 * 1024)
        return jsonify({"ok": False, "error": f"arquivo maior que {mb} MB"}), 413
    mime = arquivo.mimetype or "application/octet-stream"
    if tipo == "foto" and not mime.startswith("image/"):
        return jsonify({"ok": False, "error": "a foto precisa ser uma imagem"}), 400
    db.execute("DELETE FROM anexos WHERE equipamento_id=? AND tipo=?", (item_id, tipo))
    cur = db.execute(
        "INSERT INTO anexos (equipamento_id, tipo, nome, mime, tamanho, dados, criado_em) VALUES (?,?,?,?,?,?,?)",
        (item_id, tipo, arquivo.filename[:200], mime, len(dados), dados,
         datetime.now().isoformat(timespec="seconds")),
    )
    db.commit()
    return jsonify({"ok": True, "id": cur.lastrowid, "tipo": tipo, "nome": arquivo.filename[:200],
                    "mime": mime, "tamanho": len(dados)})


@app.route("/api/anexos/<int:anexo_id>")
def baixar_anexo(anexo_id):
    """Imagem vai inline (é o <img> da tela); `?download=1` manda como anexo, que é
    o caminho que o DownloadListener do APK entende (mesmo do backup e do CSV)."""
    db = get_db()
    a = db.execute("SELECT * FROM anexos WHERE id=?", (anexo_id,)).fetchone()
    if not a:
        return jsonify({"ok": False, "error": "anexo não encontrado"}), 404
    nome = a["nome"] or f"anexo-{anexo_id}"
    resp = send_file(io.BytesIO(a["dados"]), mimetype=a["mime"] or "application/octet-stream",
                     as_attachment=bool(request.args.get("download")), download_name=nome)
    # O conteúdo de um id nunca muda (substituir cria outro id), então pode ficar.
    resp.headers["Cache-Control"] = "private, max-age=31536000, immutable"
    return resp


@app.route("/api/anexos/<int:anexo_id>", methods=["DELETE"])
def excluir_anexo(anexo_id):
    db = get_db()
    db.execute("DELETE FROM anexos WHERE id=?", (anexo_id,))
    db.commit()
    return jsonify({"ok": True})


@app.route("/api/lancamentos/<int:lanc_id>/anexos")
def listar_anexos_lancamento(lanc_id):
    rows = get_db().execute(
        "SELECT id, nome, mime, tamanho, criado_em FROM anexos_lancamento WHERE lancamento_id=? ORDER BY id",
        (lanc_id,)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route("/api/lancamentos/<int:lanc_id>/anexos", methods=["POST"])
def subir_anexo_lancamento(lanc_id):
    """multipart `file`. Mesmo teto da NF-e do Inventário."""
    db = get_db()
    if not db.execute("SELECT 1 FROM lancamentos WHERE id=?", (lanc_id,)).fetchone():
        return jsonify({"ok": False, "error": "lançamento não encontrado"}), 404
    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    dados = arquivo.read()
    if len(dados) > ANEXO_MAX_BYTES["nfe"]:
        return jsonify({"ok": False, "error": "arquivo maior que 10 MB"}), 413
    mime = arquivo.mimetype or "application/octet-stream"
    cur = db.execute(
        "INSERT INTO anexos_lancamento (lancamento_id, nome, mime, tamanho, dados, criado_em) VALUES (?,?,?,?,?,?)",
        (lanc_id, arquivo.filename[:200], mime, len(dados), dados, datetime.now().isoformat(timespec="seconds")))
    db.commit()
    return jsonify({"ok": True, "id": cur.lastrowid, "nome": arquivo.filename[:200], "mime": mime, "tamanho": len(dados)})


@app.route("/api/anexos_lancamento/<int:anexo_id>")
def baixar_anexo_lancamento(anexo_id):
    a = get_db().execute("SELECT * FROM anexos_lancamento WHERE id=?", (anexo_id,)).fetchone()
    if not a:
        return jsonify({"ok": False, "error": "anexo não encontrado"}), 404
    return send_file(io.BytesIO(a["dados"]), mimetype=a["mime"] or "application/octet-stream",
                     as_attachment=bool(request.args.get("download")), download_name=a["nome"] or f"anexo-{anexo_id}")


@app.route("/api/anexos_lancamento/<int:anexo_id>", methods=["DELETE"])
def excluir_anexo_lancamento(anexo_id):
    db = get_db()
    db.execute("DELETE FROM anexos_lancamento WHERE id=?", (anexo_id,))
    db.commit()
    return jsonify({"ok": True})


def notificacoes_inventario(db, lidas, hoje=None):
    """Itens do sino vindos do Inventário: garantia e seguro acabando (janela
    maior, ver NOTIF_GARANTIA_DIAS) e prazo de arrependimento acabando. Só o que ainda vale —
    garantia vencida não é acionável, e por isso não tem o "30 dias pra trás" dos
    boletos. Item vendido/descartado não avisa nada."""
    hoje = hoje or date.today()
    itens = []
    for r in db.execute("SELECT * FROM equipamentos").fetchall():
        e = dict(r)
        if (e.get("situacao") or "em_uso") in SITUACOES_FORA_DE_CASA:
            continue
        g = garantia_do_item(e, hoje)
        if g and 0 <= g["dias_restantes"] <= NOTIF_GARANTIA_DIAS:
            chave = chave_notificacao("garantia", e["id"], g["fim"])
            if chave not in lidas:
                itens.append({"chave": chave, "tipo": "inventario", "subtipo": "garantia",
                              "titulo": f"Garantia: {e['item']}", "valor": None,
                              "dias": g["dias_restantes"], "data": g["fim"], "item_id": e["id"]})
        sg = seguro_do_item(e, hoje)
        if sg and sg["dias_restantes"] is not None and 0 <= sg["dias_restantes"] <= NOTIF_GARANTIA_DIAS:
            chave = chave_notificacao("seguro", e["id"], sg["ate"])
            if chave not in lidas:
                itens.append({"chave": chave, "tipo": "inventario", "subtipo": "seguro",
                              "titulo": f"Seguro: {e['item']}", "valor": None,
                              "dias": sg["dias_restantes"], "data": sg["ate"], "item_id": e["id"]})
        ar = arrependimento_do_item(e, hoje)
        if ar and 0 <= ar["dias_restantes"] <= NOTIF_DIAS_FUTURO:
            chave = chave_notificacao("arrependimento", e["id"], ar["ate"])
            if chave not in lidas:
                itens.append({"chave": chave, "tipo": "inventario", "subtipo": "arrependimento",
                              "titulo": f"Arrependimento: {e['item']}", "valor": None,
                              "dias": ar["dias_restantes"], "data": ar["ate"], "item_id": e["id"]})
    return itens


@app.route("/api/compras_vendas/<int:item_id>/confirmar", methods=["POST"])
def confirmar_venda(item_id):
    """Confirma uma venda: lança uma entrada no mês da própria venda e marca como Vendido."""
    db = get_db()
    row = db.execute("SELECT * FROM compras_vendas WHERE id=? AND tipo='venda'", (item_id,)).fetchone()
    if not row:
        return jsonify({"ok": False, "error": "venda não encontrada"}), 404
    if row["status"] == "Vendido":
        return jsonify({"ok": False, "error": "venda já confirmada"}), 409
    if not row["month_id"]:
        return jsonify({"ok": False, "error": "venda sem mês definido"}), 400
    valor = (row["qtd"] or 0) * (row["valor_unit"] or 0)
    db.execute(
        "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
        (row["month_id"], "entrada", "Venda", row["item"], valor),
    )
    db.execute("UPDATE compras_vendas SET status='Vendido' WHERE id=?", (item_id,))
    db.commit()
    return jsonify({"ok": True})


def parse_valor_extrato(s):
    """Aceita '1234.56', '1234,56', 'R$ 1.234,56', '-50,00', '(50,00)' etc."""
    if s is None:
        return None
    s = s.strip().replace("R$", "").strip()
    if not s:
        return None
    neg = s.startswith("-") or s.startswith("(")
    s = s.lstrip("-").strip("()").strip()
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        v = float(s)
    except ValueError:
        return None
    return -v if neg else v


def parse_data_extrato(s):
    """Aceita 'YYYYMMDD[hhmmss...]' (OFX), 'DD/MM/YYYY', 'YYYY-MM-DD'."""
    if not s:
        return None
    s = s.strip()
    for regex, ordem in (
        (r"^(\d{4})(\d{2})(\d{2})", (1, 2, 3)),
        (r"^(\d{2})/(\d{2})/(\d{4})$", (3, 2, 1)),
        (r"^(\d{4})-(\d{2})-(\d{2})$", (1, 2, 3)),
    ):
        m = re.match(regex, s)
        if m:
            try:
                ano, mes, dia = (m.group(i) for i in ordem)
                return date(int(ano), int(mes), int(dia))
            except ValueError:
                return None
    return None


def parse_ofx_transacoes(texto):
    """OFX é SGML, não XML bem-formado (tags costumam vir sem fechamento) — extrai por
    regex em vez de tentar parsear como XML de verdade."""
    transacoes = []
    for bloco in re.findall(r"<STMTTRN>(.*?)</STMTTRN>", texto, re.DOTALL | re.IGNORECASE):
        def campo(tag):
            m = re.search(rf"<{tag}>([^<\r\n]*)", bloco, re.IGNORECASE)
            return m.group(1).strip() if m else None

        d = parse_data_extrato(campo("DTPOSTED"))
        v = parse_valor_extrato(campo("TRNAMT"))
        memo = campo("MEMO") or campo("NAME") or "(sem descrição)"
        if d is None or v is None:
            continue
        transacoes.append({"data": d, "valor": v, "descricao": memo})
    return transacoes


def _linhas_csv(texto):
    try:
        dialeto = csv.Sniffer().sniff(texto[:2048], delimiters=",;\t")
    except csv.Error:
        dialeto = csv.excel
    return list(csv.reader(io.StringIO(texto), dialeto))


def parse_csv_fatura_inter(texto):
    """CSV da fatura do Inter (Data, Lançamento, Categoria, Tipo, Valor), ou None se o
    arquivo tiver outro cabeçalho. Tem rota própria porque aqui, ao contrário de um
    extrato, valor SEM sinal é COMPRA: no parser genérico ela viraria entrada. Sai no
    formato de parse_fatura_pdf_transacoes_inter (compra negativa, crédito positivo,
    pagamento da fatura descartado), pra seguir o mesmo caminho do PDF.

    shortcut: só vimos compra à vista; pagamento, estorno e parcela seguem o que o PDF
    faz, sem arquivo real conferido. Ao aparecer um, ajustar e pôr em
    tests/test_import_csv_inter.py."""
    linhas = _linhas_csv(texto)
    if not linhas:
        return None
    header = [c.strip().lower() for c in linhas[0]]
    if not {"data", "lançamento", "tipo", "valor"} <= set(header):
        return None
    transacoes = []
    for linha in linhas[1:]:
        campos = dict(zip(header, linha))
        d = parse_data_extrato(campos.get("data"))
        bruto = (campos.get("valor") or "").replace("R$", "").strip()
        v = parse_valor_extrato(bruto.lstrip("+-−"))
        # O extrato da fatura preenche a coluna com espaços; o PDF não. Sem colapsar,
        # a chave de deduplicação nunca casaria com a mesma compra importada por PDF.
        descricao = " ".join((campos.get("lançamento") or "").split())
        tipo = (campos.get("tipo") or "").strip()
        if d is None or not v or not descricao:
            continue
        credito = bruto[:1] in ("-", "+", "−", "(")
        if RE_PAGAMENTO_FATURA.search(tipo) or (credito and RE_PAGAMENTO_FATURA.search(descricao)):
            continue
        if "parcela" in tipo.lower():
            descricao = f"{descricao} {tipo}"  # detectar_parcela lê da descrição
        transacoes.append({"data": d, "descricao": descricao, "banco": "Inter",
                           "valor": abs(v) if credito else -abs(v)})
    return transacoes


def parse_csv_transacoes(texto):
    """Tenta reconhecer colunas comuns de extrato (data/descrição/valor) pelo nome do
    cabeçalho; se não achar, assume as 3 primeiras colunas nessa ordem (formato varia
    muito de banco pra banco — isso é best-effort, revise o que for importado)."""
    sniffer = csv.Sniffer()
    amostra = texto[:2048]
    linhas = _linhas_csv(texto)
    if not linhas:
        return []

    cols_data = {"data", "date", "dt", "data lançamento", "data de lançamento"}
    cols_valor = {"valor", "amount", "value", "vl", "montante"}
    cols_desc = {"descrição", "descricao", "description", "título", "titulo", "histórico", "historico", "memo"}

    header = [c.strip().lower() for c in linhas[0]]
    idx_data = next((i for i, c in enumerate(header) if c in cols_data), None)
    idx_valor = next((i for i, c in enumerate(header) if c in cols_valor), None)
    idx_desc = next((i for i, c in enumerate(header) if c in cols_desc), None)

    if idx_data is not None and idx_valor is not None:
        corpo = linhas[1:]
    else:
        idx_data, idx_desc, idx_valor = 0, 1, 2
        corpo = linhas[1:] if sniffer.has_header(amostra) else linhas

    transacoes = []
    for linha in corpo:
        if len(linha) <= max(idx_data, idx_valor):
            continue
        d = parse_data_extrato(linha[idx_data])
        v = parse_valor_extrato(linha[idx_valor])
        desc = linha[idx_desc].strip() if idx_desc is not None and idx_desc < len(linha) else ""
        if d is None or v is None:
            continue
        transacoes.append({"data": d, "valor": v, "descricao": desc or "(sem descrição)"})
    return transacoes


@app.route("/api/import/extrato", methods=["POST"])
def import_extrato():
    """Importa um arquivo OFX ou CSV de extrato bancário/fatura. Cada transação vira um
    lançamento sem categoria (fica marcado 'A categorizar' pra revisão manual): valor
    negativo entra como o `tipo` escolhido (ex: cartão/boleto), positivo entra como
    entrada. Cada transação vai pro mês da PRÓPRIA data — um extrato pode cobrir mais
    de um mês, não força tudo num `month_id` só."""
    arquivo = request.files.get("file")
    tipo_saida = request.form.get("tipo", "cartao")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    if tipo_saida not in ("boleto", "cartao"):
        return jsonify({"ok": False, "error": "tipo inválido"}), 400

    # utf-8-sig: com o BOM colado, o primeiro campo do cabeçalho não casa com nada.
    conteudo = arquivo.read().decode("utf-8-sig", errors="replace")
    nome = arquivo.filename.lower()
    if nome.endswith(".ofx") or "<ofx>" in conteudo.lower()[:2000]:
        transacoes = parse_ofx_transacoes(conteudo)
    else:
        fatura_inter = parse_csv_fatura_inter(conteudo)
        if fatura_inter:
            transacoes = anular_estornos_de_parcelamento(fatura_inter)
            normais, assinaturas, parceladas, estornos = classificar_transacoes_fatura(transacoes)
            r = aplicar_plano_fatura({"total": len(transacoes), "normais": normais, "assinaturas": assinaturas,
                                      "parceladas": parceladas, "estornos": estornos})
            return jsonify({"ok": True, "importados": r["importados"] + r["assinaturas"] + r["parcelados"] + r["estornos"],
                            "pulados": r["pulados"], "duplicados": r["duplicados"], "total": r["total"]})
        transacoes = parse_csv_transacoes(conteudo)

    if not transacoes:
        return jsonify({"ok": False, "error": "não consegui reconhecer nenhuma transação nesse arquivo"}), 400

    db = get_db()
    importados, pulados, duplicados = inserir_lancamentos_importados(transacoes, tipo_saida, db)
    return jsonify({"ok": True, "importados": importados, "pulados": pulados,
                    "duplicados": duplicados, "total": len(transacoes)})


# 'cartao' e 'assinatura' são A MESMA cobrança arquivada de dois jeitos, e a
# deduplicação do import precisa tratá-los como um só — senão reimportar a fatura
# recria o gasto que você já tem.
#
# Duas coisas movem uma linha entre os dois tipos, e as duas são o uso normal do app:
# o botão "Marcar como assinatura" da tela do Cartão (que existe justamente porque
# ASSINATURAS_CONHECIDAS não reconhece tudo), e o crescimento da própria
# ASSINATURAS_CONHECIDAS — um serviço importado como 'cartao' no mês passado é
# classificado como 'assinatura' assim que entra na lista, e a fatura seguinte o
# reimportava como se fosse outro gasto. Aconteceu de verdade: no banco real havia
# "Anthropic* Claude Sub" gravado como assinatura (marcado à mão) e a reimportação
# inseria a mesma cobrança de R$ 114,48 de novo, como cartão.
#
# 'entrada' fica SOZINHA de propósito: um estorno de R$ 167,04 e a compra de R$
# 167,04 que ele devolve têm a mesma descrição, o mesmo mês e o mesmo valor — só o
# tipo os separa, e juntá-los faria a devolução ser lida como a própria compra.
def tipos_equivalentes(tipo):
    if tipo == "entrada":
        return ("entrada",)
    return tuple(dict.fromkeys((tipo, "cartao", "assinatura"))) if tipo in ("cartao", "assinatura") \
        else (tipo, "assinatura")


def _resgatar_legado_renomeado(db, month_id, tipos, descricao, valor, banco):
    """Último recurso pra linha ANTIGA que foi renomeada à mão: as gravadas antes de
    `descricao_original` existir têm a coluna NULL, então a chave cai na `descricao`
    — que é justamente o que o usuário mudou — e a fatura seguinte reimporta o item
    com o nome original ao lado do renomeado. Foi o que aconteceu com
    "Wix*0000000000" x "Wix*0000000000 Domínio" no banco real.

    Deliberadamente estreito, porque aqui um falso positivo APAGA uma cobrança de
    verdade da importação: mesmo mês, mesmo banco, mesmo valor ao centavo, tipo da
    mesma família, `descricao_original` ainda NULL (ou seja, linha legada — uma linha
    já importada com a coluna preenchida não passa por aqui), descrição que é igual
    ou é a outra com um pedaço colado, e candidato ÚNICO. Duas compras de mesmo valor
    no mês não são resgatadas: viram importação normal, que é o comportamento seguro.

    Casando, grava `descricao_original` na linha — assim o resgate acontece uma vez
    só e a próxima fatura casa pela chave normal."""
    cands = db.execute(
        f"""SELECT id, data_compra, final_cartao, descricao, descricao_original FROM lancamentos
            WHERE month_id=? AND tipo IN ({','.join('?' * len(tipos))})
            AND valor=? AND banco IS ? AND descricao_original IS NULL ORDER BY id""",
        (month_id, *tipos, valor, banco),
    ).fetchall()
    parecidas = [c for c in cands
                 if c["descricao"] == descricao
                 or c["descricao"].startswith(descricao)
                 or descricao.startswith(c["descricao"])]
    if len(parecidas) != 1:
        return []
    db.execute("UPDATE lancamentos SET descricao_original=? WHERE id=?", (descricao, parecidas[0]["id"]))
    return parecidas


# ---------------------------------------------------------------------------
# REVISÃO DE FATURAS — assinaturas inteligentes.
#
# Tudo aqui lê `lancamentos`, que é onde a fatura importada já mora: não há uma
# segunda cópia das transações. Três ideias seguram o módulo:
#  1. CONCILIAR, NÃO SOMAR. A série de assinatura gera a linha do mês sozinha
#     (_gerar_fixos_do_mes_core, banco NULL = previsão). Quando a fatura traz a
#     cobrança dela, a previsão VIRA a cobrança (_conciliar_previsto) — antes as duas
#     ficavam no mês e a assinatura contava duas vezes.
#  2. O histórico de preço é a própria série: uma linha por mês, com o valor daquele
#     mês. Mudar o preço daqui pra frente nunca toca um mês que já passou.
#  3. Preço novo não é adotado em silêncio. A cobrança do mês é fato (está na
#     fatura), mas o valor que a série leva pros meses seguintes espera aprovação:
#     `valor_recorrente` guarda o preço antigo até a Revisão confirmar. Com
#     `assinaturas_auto_preco` ligado, marca conhecida com variação até 30% passa direto.
# ---------------------------------------------------------------------------
_PREFIXO_ADQUIRENTE = re.compile(
    r"^(?:mp|mercadopago|pag|pagseguro|pg|dm|ebn|zp|ifd|paypal|pp|mlp|ml|sumup|iz|hna|apl|ec|nupay)\s*\*\s*")
_RUIDO_ESTABELECIMENTO = re.compile(
    r"\b(?:sao paulo|rio de janeiro|curitiba|belo horizonte|osasco|barueri|br|bra|brasil|ltda|sa|me|eireli|www)\b")


def normalizar_estabelecimento(descricao):
    """Texto de fatura -> forma comparável: minúsculas, sem acento, sem o prefixo do
    adquirente ("MP*", "PAG*"), sem ".com", cidade, sufixo societário e números
    longos (ids, telefones). "NETFLIX.COM SAO PAULO" e "Netflix Brasil" viram "netflix"."""
    t = unicodedata.normalize("NFKD", (descricao or "").lower())
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = _PREFIXO_ADQUIRENTE.sub("", t.strip())
    t = re.sub(r"\.com(?:\.br)?\b", " ", t)
    t = re.sub(r"\d{3,}", " ", t)
    t = re.sub(r"[^a-z0-9]+", " ", t)
    t = _RUIDO_ESTABELECIMENTO.sub(" ", t)
    return " ".join(t.split())


def chave_estabelecimento(descricao):
    """Identidade do estabelecimento: a marca de ASSINATURAS_CONHECIDAS quando bate,
    senão o texto normalizado sem espaços."""
    texto = (descricao or "").lower()
    for palavras, _c, _p, marca in ASSINATURAS_CONHECIDAS:
        if any(p in texto for p in palavras):
            return marca
    return normalizar_estabelecimento(descricao).replace(" ", "")


def mesmo_estabelecimento(a, b):
    ka, kb = chave_estabelecimento(a), chave_estabelecimento(b)
    if not ka or not kb:
        return False
    # Contido só com 5+ letras: "tim" dentro de "otimo" não é a mesma empresa.
    return ka == kb or (min(len(ka), len(kb)) >= 5 and (ka in kb or kb in ka))


def _aliases_estabelecimento():
    if not has_app_context():
        return {}
    try:
        return {r["padrao"]: dict(r) for r in get_db().execute("SELECT * FROM estabelecimento_alias")}
    except sqlite3.Error:
        return {}


def salvar_alias(db, descricao_original, nome, assinatura):
    padrao = normalizar_estabelecimento(descricao_original)
    if not padrao or not nome:
        return
    db.execute("""INSERT INTO estabelecimento_alias (padrao, nome, assinatura, criado_em) VALUES (?,?,?,?)
                  ON CONFLICT(padrao) DO UPDATE SET nome=excluded.nome, assinatura=excluded.assinatura""",
               (padrao, nome.strip(), 1 if assinatura else 0, datetime.now().isoformat(timespec="seconds")))


def _preco_automatico(db, descricao, anterior, novo):
    ligado = db.execute("SELECT valor FROM config WHERE chave='assinaturas_auto_preco'").fetchone()
    return bool(ligado and ligado["valor"] == "1" and classificar_assinatura(descricao)
                and anterior > 0 and abs(novo - anterior) / anterior <= 0.30)


def _conciliar_previsto(db, month_id, t, valor, banco):
    """Se o mês já tem a PREVISÃO desta assinatura (gerada pela série, sem banco e sem
    texto de fatura), a cobrança importada ocupa o lugar dela em vez de virar uma
    segunda linha. Só com candidato único — dois parecidos no mês viram importação
    normal, que é o lado seguro (aparece em Revisar duplicatas)."""
    cands = db.execute(
        """SELECT * FROM lancamentos WHERE month_id=? AND tipo='assinatura' AND banco IS NULL
           AND descricao_original IS NULL AND COALESCE(cancelado,0)=0""", (month_id,)).fetchall()
    alvo = [c for c in cands if mesmo_estabelecimento(c["descricao"], t["descricao"])
            or (t.get("nome") and mesmo_estabelecimento(c["descricao"], t["nome"]))]
    if len(alvo) != 1:
        return False
    c = alvo[0]
    recorrente = None
    if abs(c["valor"] - valor) >= 0.01 and not _preco_automatico(db, c["descricao"], c["valor"], valor):
        recorrente = c["valor"]
    db.execute(
        """UPDATE lancamentos SET valor=?, banco=?, descricao_original=?, valor_recorrente=?,
           data_compra=COALESCE(data_compra, ?), final_cartao=COALESCE(final_cartao, ?) WHERE id=?""",
        (valor, banco, t["descricao"][:200], recorrente,
         t["data"].isoformat() if t.get("data") else None, t.get("final_cartao"), c["id"]))
    return True


def registrar_fatura_importada(db, plano, resultado):
    fat = plano.get("fatura") or {}
    saidas = sum(abs(t["valor"]) for grp in ("normais", "assinaturas", "parceladas") for t in plano.get(grp, []))
    total = saidas - sum(abs(t["valor"]) for t in plano.get("estornos", []))
    importados = sum(resultado.get(k, 0) for k in ("importados", "assinaturas", "parcelados", "estornos"))
    db.execute(
        """INSERT INTO faturas_importadas (hash, banco, vencimento, transacoes, total, importados, conciliados, nome_arquivo, importado_em)
           VALUES (?,?,?,?,?,?,?,?,?)
           ON CONFLICT(hash) DO UPDATE SET importados=importados+excluded.importados,
             conciliados=conciliados+excluded.conciliados, importado_em=excluded.importado_em""",
        (plano.get("hash"), fat.get("banco"), fat.get("vencimento"), plano.get("total"), round(total, 2),
         importados, getattr(g, "_conciliados", 0), plano.get("nome_arquivo"),
         datetime.now().isoformat(timespec="seconds")))
    db.commit()


def _linhas_para_revisao(db):
    hoje = date.today()
    idx_hoje = hoje.year * 12 + hoje.month - 1
    rows = []
    for r in db.execute(
            """SELECT l.*, m.ano, m.ordem, m.nome AS mes_nome FROM lancamentos l JOIN months m ON m.id=l.month_id
               WHERE l.tipo IN ('cartao','assinatura') AND COALESCE(l.cancelado,0)=0
               ORDER BY m.ano, m.ordem, l.id"""):
        r = dict(r)
        r["idx"] = r["ano"] * 12 + r["ordem"] - 1
        r["mes"] = f"{r['mes_nome'][:3]}/{r['ano']}"
        if r["idx"] <= idx_hoje:
            rows.append(r)
    return rows, idx_hoje


def detectar_recorrencia(linhas, idx_hoje):
    """Mensal = 3 meses seguidos; anual = 2 cobranças a 11–13 meses uma da outra. Em
    ambos, valores a até 15%/20% da mediana e a última cobrança recente. Um mês com
    duas cobranças do mesmo lugar é padrão de loja, não de assinatura."""
    por_mes = {}
    for r in linhas:
        por_mes.setdefault(r["idx"], []).append(r)
    if any(len(v) > 1 for v in por_mes.values()):
        return None
    meses = sorted(por_mes)
    for periodicidade, minimo, folga, gaps_ok, recente in (
            ("mensal", 3, 0.15, (1,), 2), ("anual", 2, 0.20, (11, 12, 13), 13)):
        ult = meses[-minimo:]
        if len(ult) < minimo or idx_hoje - ult[-1] > recente:
            continue
        if not all(b - a in gaps_ok for a, b in zip(ult, ult[1:])):
            continue
        vals = [por_mes[m][0]["valor"] for m in ult]
        med = sorted(vals)[len(vals) // 2]
        if med > 0 and all(abs(v - med) / med <= folga for v in vals):
            return {"periodicidade": periodicidade, "linhas": [por_mes[m][0] for m in ult]}
    return None


@app.route("/api/assinaturas/revisao")
def revisao_assinaturas():
    db = get_db()
    decididas = {r["chave"] for r in db.execute("SELECT chave FROM revisao_decisoes")}
    rows, idx_hoje = _linhas_para_revisao(db)
    estados = {r["chave"]: dict(r) for r in db.execute("SELECT * FROM assinatura_estado")}

    series, chaves_assin = {}, set()
    for r in rows:
        if r["tipo"] == "assinatura":
            series.setdefault(r["descricao"].strip().lower(), []).append(r)
            chaves_assin.add(chave_estabelecimento(r["descricao"]))
            if r["descricao_original"]:
                chaves_assin.add(chave_estabelecimento(r["descricao_original"]))

    # Novas: recorrência no cartão que ainda não é assinatura.
    grupos = {}
    for r in rows:
        if r["tipo"] != "cartao" or r["categoria"] in CATEGORIAS_TRANSFERENCIA:
            continue
        k = chave_estabelecimento(r["descricao_original"] or r["descricao"])
        if k and k not in chaves_assin:
            grupos.setdefault(k, []).append(r)
    novas = []
    for k, lst in grupos.items():
        rec = detectar_recorrencia(lst, idx_hoje)
        if not rec or f"nova:{k}" in decididas:
            continue
        ult = rec["linhas"][-1]
        novas.append({"chave": f"nova:{k}", "descricao": ult["descricao"], "periodicidade": rec["periodicidade"],
                      "valor": ult["valor"], "banco": ult["banco"], "categoria": ult["categoria"],
                      "meses": [x["mes"] for x in rec["linhas"]], "ids": [x["id"] for x in rec["linhas"]],
                      "conhecida": bool(classificar_assinatura(ult["descricao_original"] or ult["descricao"]))})

    # Preço: a cobrança mais recente de cada série contra a linha anterior a ela.
    precos = []
    for chave, lst in series.items():
        cobradas = [i for i, r in enumerate(lst) if r["banco"]]
        if not cobradas:
            continue
        r = lst[cobradas[-1]]
        ant = lst[cobradas[-1] - 1] if cobradas[-1] > 0 else None
        # A conciliação guarda o preço que a previsão tinha em valor_recorrente: é ele o "anterior".
        anterior = r["valor_recorrente"] if r["valor_recorrente"] is not None else (ant["valor"] if ant else None)
        if (anterior is None or idx_hoje - r["idx"] > 3 or abs(r["valor"] - anterior) < 0.01
                or f"preco:{r['id']}" in decididas):
            continue
        precos.append({"chave": f"preco:{r['id']}", "id": r["id"], "descricao": r["descricao"],
                       "anterior": anterior, "novo": r["valor"], "diferenca": round(r["valor"] - anterior, 2),
                       "pct": (r["valor"] - anterior) / anterior if anterior else None,
                       "mes": r["mes"], "banco": r["banco"],
                       "aguardando": r["valor_recorrente"] is not None})

    # Possível cancelamento: o banco que cobrava a assinatura trouxe 2+ faturas sem ela.
    meses_banco = {}
    for r in rows:
        if r["banco"]:
            meses_banco.setdefault(r["banco"], set()).add(r["idx"])
    cancelamentos = []
    for chave, lst in series.items():
        ult = lst[-1]
        if ult["encerrado_apos"] or chave in estados or (ult["periodicidade"] or "mensal") != "mensal":
            continue
        cobr = [r for r in lst if r["banco"]]
        if not cobr:
            continue
        sem = [m for m in meses_banco.get(cobr[-1]["banco"], ()) if m > cobr[-1]["idx"]]
        ck = f"cancel:{chave}:{cobr[-1]['idx']}"
        if len(sem) >= 2 and ck not in decididas:
            cancelamentos.append({"chave": ck, "id": ult["id"], "descricao": ult["descricao"], "valor": ult["valor"],
                                  "banco": cobr[-1]["banco"], "ultima": cobr[-1]["mes"], "faturas_sem": len(sem)})

    # Não identificadas: compra de cartão dos últimos meses ainda sem categoria.
    # O que já é sugestão de assinatura nova não aparece de novo como "sem identificação".
    nao_ident, vistas = [], {n["chave"].split(":", 1)[1] for n in novas}
    for r in reversed(rows):
        if (r["tipo"] == "cartao" and r["banco"] and r["categoria"] in (None, "", "A categorizar")
                and idx_hoje - r["idx"] <= 2 and f"naoid:{r['id']}" not in decididas):
            k = chave_estabelecimento(r["descricao_original"] or r["descricao"])
            if k in vistas:
                continue
            vistas.add(k)
            nao_ident.append({"chave": f"naoid:{r['id']}", "id": r["id"], "descricao": r["descricao"],
                              "descricao_original": r["descricao_original"], "valor": r["valor"],
                              "mes": r["mes"], "banco": r["banco"]})

    faturas = [dict(r) for r in db.execute(
        "SELECT id, banco, vencimento, transacoes, total, importados, conciliados, importado_em FROM faturas_importadas ORDER BY id DESC LIMIT 12")]
    auto = db.execute("SELECT valor FROM config WHERE chave='assinaturas_auto_preco'").fetchone()
    return jsonify({"novas": novas, "precos": precos, "cancelamentos": cancelamentos,
                    "nao_identificadas": nao_ident[:30], "faturas": faturas,
                    "auto_preco": bool(auto and auto["valor"] == "1")})


def _serie_de(db, lanc):
    chave = (lanc["descricao"] or "").strip().lower()
    return [dict(r) for r in db.execute(
        """SELECT l.*, m.ano, m.ordem, m.nome AS mes_nome FROM lancamentos l JOIN months m ON m.id=l.month_id
           WHERE l.tipo='assinatura' AND lower(trim(l.descricao))=? ORDER BY m.ano, m.ordem, l.id""", (chave,))]


def _levar_valor_adiante(db, lanc, valor):
    """O valor que a série usa daqui pra frente: grava na linha (valor_recorrente, se
    diferente do cobrado) e reescreve as PREVISÕES seguintes já geradas. Cobrança de
    verdade (banco preenchido) ou já paga nunca é tocada."""
    db.execute("UPDATE lancamentos SET valor_recorrente=? WHERE id=?",
               (None if abs(valor - lanc["valor"]) < 0.01 else valor, lanc["id"]))
    idx = None
    for r in _serie_de(db, lanc):
        if r["id"] == lanc["id"]:
            idx = (r["ano"], r["ordem"])
        elif idx and (r["ano"], r["ordem"]) > idx and not r["banco"] and not r["pago"]:
            db.execute("UPDATE lancamentos SET valor=? WHERE id=?", (valor, r["id"]))


def _decidir(db, chave, decisao):
    db.execute("""INSERT INTO revisao_decisoes (chave, decisao, em) VALUES (?,?,?)
                  ON CONFLICT(chave) DO UPDATE SET decisao=excluded.decisao, em=excluded.em""",
               (chave, decisao, datetime.now().isoformat(timespec="seconds")))


@app.route("/api/assinaturas/revisao/acao", methods=["POST"])
def acao_revisao_assinaturas():
    d = request.get_json(force=True) or {}
    chave, acao = d.get("chave") or "", d.get("acao")
    tipo = chave.split(":", 1)[0]
    if acao not in ("confirmar", "ignorar", "corrigir", "associar") or tipo not in ("nova", "preco", "cancel", "naoid"):
        return jsonify({"ok": False, "error": "ação inválida"}), 400
    db = get_db()

    if tipo == "preco":
        lanc = db.execute("SELECT * FROM lancamentos WHERE id=?", (int(chave.split(":")[1]),)).fetchone()
        if not lanc:
            return jsonify({"ok": False, "error": "cobrança não encontrada"}), 404
        if acao == "confirmar":
            _levar_valor_adiante(db, lanc, lanc["valor"])
        elif acao == "ignorar":
            anterior = d.get("anterior")
            if not isinstance(anterior, (int, float)) or anterior <= 0:
                return jsonify({"ok": False, "error": "valor anterior ausente"}), 400
            _levar_valor_adiante(db, lanc, float(anterior))
        elif acao == "corrigir":
            valor = d.get("valor")
            if not isinstance(valor, (int, float)) or valor <= 0:
                return jsonify({"ok": False, "error": "informe um valor maior que zero"}), 400
            _levar_valor_adiante(db, lanc, float(valor))

    elif tipo in ("nova", "naoid") and acao != "ignorar":
        ids = [int(i) for i in (d.get("ids") or [])]
        if not ids:
            return jsonify({"ok": False, "error": "nenhuma cobrança"}), 400
        linhas = db.execute(f"SELECT * FROM lancamentos WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
        if acao == "associar":
            alvo = db.execute("SELECT * FROM lancamentos WHERE id=? AND tipo='assinatura'", (d.get("assinatura_id"),)).fetchone()
            if not alvo:
                return jsonify({"ok": False, "error": "assinatura não encontrada"}), 404
            nome, periodicidade, categoria, assinatura = alvo["descricao"], alvo["periodicidade"], alvo["categoria"], True
        else:
            nome = (d.get("nome") or "").strip() or linhas[0]["descricao"]
            assinatura = acao == "confirmar" or bool(d.get("assinatura"))
            periodicidade = d.get("periodicidade") if d.get("periodicidade") in ("mensal", "anual", "bienal") else "mensal"
            categoria = (d.get("categoria") or "").strip() or None
        for l in linhas:
            novo_tipo = "assinatura" if assinatura else l["tipo"]
            dia = int(l["data_compra"][8:10]) if l["data_compra"] else l["dia_vencimento"]
            db.execute("""UPDATE lancamentos SET tipo=?, descricao=?, categoria=COALESCE(?, categoria),
                          periodicidade=?, dia_vencimento=COALESCE(?, dia_vencimento) WHERE id=?""",
                       (novo_tipo, nome, categoria, periodicidade if assinatura else l["periodicidade"],
                        dia if assinatura else None, l["id"]))
            if assinatura:
                # A previsão da série no mesmo mês dá lugar à cobrança que acabou de entrar nela.
                db.execute("""DELETE FROM lancamentos WHERE month_id=? AND id<>? AND tipo='assinatura'
                              AND lower(trim(descricao))=? AND banco IS NULL AND descricao_original IS NULL
                              AND COALESCE(pago,0)=0""", (l["month_id"], l["id"], nome.strip().lower()))
            salvar_alias(db, l["descricao_original"] or l["descricao"], nome, assinatura)

    _decidir(db, chave, acao)
    db.commit()
    return jsonify({"ok": True})


@app.route("/api/assinaturas/auto_preco", methods=["PUT"])
def assinaturas_auto_preco():
    ligado = bool((request.get_json(force=True) or {}).get("ligado"))
    db = get_db()
    db.execute("INSERT INTO config (chave, valor) VALUES ('assinaturas_auto_preco', ?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
               ("1" if ligado else "0",))
    db.commit()
    return jsonify({"ok": True, "ligado": ligado})


@app.route("/api/assinaturas/historico/<int:lanc_id>")
def historico_assinatura(lanc_id):
    """Histórico de preço = a série inteira, um ponto por mês. `cobrado` = veio de
    fatura (banco) ou foi marcado pago; o resto é previsão."""
    db = get_db()
    lanc = db.execute("SELECT * FROM lancamentos WHERE id=?", (lanc_id,)).fetchone()
    if not lanc:
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    hoje = date.today()
    pontos = [{"month_id": r["month_id"], "mes": f"{r['mes_nome'][:3]}/{r['ano']}", "valor": r["valor"],
               "cobrado": bool(r["banco"] or r["pago"]), "futuro": (r["ano"], r["ordem"]) > (hoje.year, hoje.month),
               "banco": r["banco"]}
              for r in _serie_de(db, lanc) if not r["cancelado"]]
    valores = [p["valor"] for p in pontos if not p["futuro"]] or [p["valor"] for p in pontos]
    distintos = [v for i, v in enumerate(valores) if i == 0 or abs(v - valores[i - 1]) >= 0.01]
    atual = valores[-1] if valores else None
    return jsonify({
        "pontos": pontos, "atual": atual,
        "anterior": distintos[-2] if len(distintos) > 1 else None,
        "maior": max(valores) if valores else None, "menor": min(valores) if valores else None,
        "variacao": (atual - valores[0]) / valores[0] if valores and valores[0] else None,
        "valor_recorrente": lanc["valor_recorrente"],
    })


@app.route("/api/assinaturas/estados")
def estados_assinaturas():
    return jsonify([dict(r) for r in get_db().execute("SELECT * FROM assinatura_estado")])


@app.route("/api/assinaturas/estado", methods=["POST"])
def mudar_estado_assinatura():
    """Pausar tira a série da conta sem apagar nada: as previsões deste mês em diante
    viram `cancelado` (R$ 0 no app inteiro) e a geração automática para. Reativar
    devolve essas previsões. Cancelar só grava os detalhes (data, uso até, motivo):
    quem corta a série continua sendo DELETE /api/lancamentos/fixo, como sempre."""
    d = request.get_json(force=True) or {}
    db = get_db()
    lanc = db.execute("SELECT * FROM lancamentos WHERE id=?", (d.get("lancamento_id"),)).fetchone()
    estado = d.get("estado")
    if not lanc or estado not in ("pausada", "ativa", "cancelada"):
        return jsonify({"ok": False, "error": "pedido inválido"}), 400
    chave = lanc["descricao"].strip().lower()
    hoje = date.today()
    futuras = [r["id"] for r in _serie_de(db, lanc)
               if (r["ano"], r["ordem"]) >= (hoje.year, hoje.month) and not r["banco"] and not r["pago"]]
    marca = ",".join("?" * len(futuras))
    if estado == "ativa":
        db.execute("DELETE FROM assinatura_estado WHERE chave=?", (chave,))
        if futuras:
            db.execute(f"UPDATE lancamentos SET cancelado=0 WHERE id IN ({marca})", futuras)
    else:
        db.execute(
            """INSERT INTO assinatura_estado (chave, estado, cancelado_em, uso_ate, ultima_cobranca_month_id, observacao, atualizado_em)
               VALUES (?,?,?,?,?,?,?) ON CONFLICT(chave) DO UPDATE SET estado=excluded.estado,
               cancelado_em=excluded.cancelado_em, uso_ate=excluded.uso_ate,
               ultima_cobranca_month_id=excluded.ultima_cobranca_month_id, observacao=excluded.observacao,
               atualizado_em=excluded.atualizado_em""",
            (chave, estado, d.get("cancelado_em"), d.get("uso_ate"), d.get("ultima_cobranca_month_id"),
             (d.get("observacao") or "").strip()[:500] or None, datetime.now().isoformat(timespec="seconds")))
        if estado == "pausada" and futuras:
            db.execute(f"UPDATE lancamentos SET cancelado=1 WHERE id IN ({marca})", futuras)
    db.commit()
    return jsonify({"ok": True})


def inserir_lancamentos_importados(transacoes, tipo_saida, db):
    """Grava uma lista de {data, descricao, valor} (valor positivo=entrada,
    negativo=tipo_saida) como lancamentos — compartilhado entre /api/import/extrato
    (OFX/CSV) e /api/import/fatura_pdf. Categoria vem de t["categoria"] quando o
    chamador já souber (ex: classificar_assinatura reconheceu o serviço), senão cai
    em "A categorizar" pra revisão manual, como sempre foi. periodicidade/
    dia_vencimento/mes_vencimento/ano_vencimento também vêm de t.get(...) quando o
    chamador já souber (mesmo caso) — default 'mensal' preserva o comportamento de
    sempre pra tudo que não é assinatura conhecida."""
    months_cache = {(m["ano"], m["ordem"]): m["id"] for m in db.execute("SELECT * FROM months").fetchall()}
    importados, pulados, duplicados = 0, 0, 0
    conciliados = 0

    # Reimportar a mesma fatura não pode duplicar lançamento. A tabela não guarda a
    # data da transação (só o mês), então a chave é
    # (month_id, tipo, descricao_original, valor, banco).
    #
    # A comparação usa `descricao_original` (texto cru da fatura, que a UI não deixa
    # editar) e não `descricao`: renomear "MLP *KaBuM-KaBuM" pra "Macbook Pro M4 1tb"
    # mudava a chave e fazia a fatura do mês seguinte reimportar o item com o nome
    # antigo, do lado do renomeado. COALESCE cobre as linhas gravadas antes desta
    # coluna existir (descricao_original NULL), que continuam casando por `descricao`.
    #
    # Comparar por QUANTAS já existem, em vez de "existe?", preserva repetição
    # legítima: se a fatura tem 2 compras idênticas no mesmo mês (mesmo lugar, mesmo
    # valor), as duas entram na primeira importação — o que se insere é só a diferença
    # entre quantas a fatura tem e quantas já estão no banco. Reimportar depois insere zero, e
    # importar a fatura seguinte (que traz uma 3ª ocorrência) insere só a que faltava.
    novos_por_chave = {}
    for t in transacoes:
        month_id = months_cache.get((t["data"].year, t["data"].month))
        valor = abs(t["valor"])
        if not month_id or not valor:
            pulados += 1
            continue
        tipo = "entrada" if t["valor"] > 0 else tipo_saida
        chave = (month_id, tipo, t["descricao"][:200], valor, t.get("banco"))
        novos_por_chave.setdefault(chave, []).append(t)

    for chave, itens in novos_por_chave.items():
        month_id, tipo, descricao, valor, banco = chave
        tipos = tipos_equivalentes(tipo)
        existentes = db.execute(
            f"""SELECT id, data_compra, final_cartao, descricao_original FROM lancamentos
               WHERE month_id=? AND tipo IN ({','.join('?' * len(tipos))})
               AND COALESCE(descricao_original, descricao)=? AND valor=? AND banco IS ?
               ORDER BY id""",
            (month_id, *tipos, descricao, valor, banco),
        ).fetchall()
        if not existentes:
            existentes = _resgatar_legado_renomeado(db, month_id, tipos, descricao, valor, banco)
        # A data da compra só passou a ser guardada depois que o app já tinha um
        # histórico inteiro importado sem ela — e sem isto o recurso valeria só pras
        # faturas futuras, deixando os meses passados sem data nenhuma. Reimportar a
        # mesma fatura preenche as linhas que já estão lá, e só as que estão com a
        # data em NULL: se ela já tem valor, foi gravada por um import que a
        # conhecia, e sobrescrever seria trocar um dado bom por outro igual.
        # Os `itens` vêm na ordem da fatura e as linhas existentes saem por id, que é
        # a ordem em que a mesma fatura as inseriu — então a i-ésima casa com a
        # i-ésima. Só importa quando a chave tem repetição (duas compras idênticas no
        # mesmo mês), e mesmo aí o pior caso é trocar as datas entre duas linhas
        # indistinguíveis por todo o resto.
        for linha, t in zip(existentes, itens):
            if linha["data_compra"] is None and t.get("data"):
                db.execute("UPDATE lancamentos SET data_compra=? WHERE id=?",
                           (t["data"].isoformat(), linha["id"]))
            if linha["final_cartao"] is None and t.get("final_cartao"):
                db.execute("UPDATE lancamentos SET final_cartao=? WHERE id=?",
                           (t["final_cartao"], linha["id"]))
        a_inserir = itens[len(existentes):]  # pula as que o banco já tem
        duplicados += len(itens) - len(a_inserir)
        for t in a_inserir:
            if tipo != "entrada" and _conciliar_previsto(db, month_id, t, valor, banco):
                conciliados += 1
                continue
            categoria = t.get("categoria") or "A categorizar"
            db.execute(
                """INSERT INTO lancamentos
                   (month_id, tipo, categoria, descricao, descricao_original, valor, periodicidade, dia_vencimento, mes_vencimento, ano_vencimento, banco, data_compra, final_cartao)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (month_id, tipo, categoria, t.get("nome") or descricao, descricao, valor, t.get("periodicidade", "mensal"),
                 t.get("dia_vencimento"), t.get("mes_vencimento"), t.get("ano_vencimento"), banco,
                 t["data"].isoformat() if t.get("data") else None, t.get("final_cartao")),
            )
            importados += 1
    db.commit()
    # A cobrança que substituiu uma previsão é importada também: entra na conta de
    # importados (o chamador não precisa saber), e a contagem à parte vai pro histórico.
    if has_app_context():
        g._conciliados = getattr(g, "_conciliados", 0) + conciliados
    return importados + conciliados, pulados, duplicados


# ---------------------------------------------------------------------------
# Import de Fatura em PDF com senha (testado contra fatura real do Banco Inter e,
# a partir daqui, também Nubank — outro emissor pode ter layout diferente e
# precisar de um parser novo, ver parse_fatura_pdf_transacoes/RE_FATURA_NUBANK).
# ---------------------------------------------------------------------------
MESES_ABREV_PT = {
    "jan": 1, "fev": 2, "mar": 3, "abr": 4, "mai": 5, "jun": 6,
    "jul": 7, "ago": 8, "set": 9, "out": 10, "nov": 11, "dez": 12,
}


def parse_fatura_pdf_transacoes(pdf_bytes, senha):
    """Detecta o banco pelo texto da fatura e usa o parser certo — cada emissor tem
    um layout de PDF bem diferente (Inter: reconstrução por posição x/y das
    palavras, é preciso pra distinguir colunas vazias; Nubank: texto corrido já sai
    limpo, uma transação por linha, dá pra usar regex direto). Cada transação sai
    marcada com o banco detectado (ver lancamentos.banco), pra saber depois em qual
    cartão cada compra caiu quando os dois emissores são importados juntos.

    Devolve (transacoes, fatura), onde `fatura` descreve o DOCUMENTO — banco e data
    de vencimento (ver vencimento_da_fatura). Ele não decide onde nada é gravado
    (isso continua sendo o mês da data de cada compra, ver
    inserir_lancamentos_importados); serve pra prévia do import poder dizer de qual
    fatura aquelas linhas saíram, que é a informação que some assim que as compras
    se espalham pelos meses em que foram feitas.

    O PDF é aberto UMA vez só. Antes eram duas — uma aqui pro texto de detecção e
    outra dentro do parser do Inter pras palavras posicionadas —, e cada abertura
    reextrai os caracteres de todas as páginas do zero. Reusando o mesmo objeto, a
    segunda leitura sai do cache que o pdfplumber já mantém por página: medido com
    uma fatura real, 0,60s -> 0,34s. No APK (Chaquopy) o mesmo trabalho custa
    bastante mais, e a importação fazia isso QUATRO vezes — ver
    _guardar_plano_fatura, que corta as outras duas."""
    with pdfplumber.open(io.BytesIO(pdf_bytes), password=senha) as pdf:
        texto_completo = "\n".join(p.extract_text() or "" for p in pdf.pages)
        if not texto_completo.strip():
            # PDF digitalizado (só imagem). Ler exigiria OCR, que o app não tem sem
            # uma dependência nova — e mandar a fatura pra um serviço de fora não é opção.
            raise ValueError("este PDF é uma imagem digitalizada, sem texto. Baixe a fatura direto do app do banco (PDF com texto) ou importe o CSV/OFX")
        if "nu pagamentos" in texto_completo.lower() or "nubank" in texto_completo.lower():
            banco = "Nubank"
            transacoes = parse_fatura_pdf_transacoes_nubank(texto_completo)
        else:
            banco = "Inter"
            transacoes = parse_fatura_pdf_transacoes_inter(pdf)
    for t in transacoes:
        t["banco"] = banco
    venc = vencimento_da_fatura(texto_completo)
    return transacoes, {"banco": banco, "vencimento": venc.isoformat() if venc else None}


# "Data de vencimento: 08 SET 2026" (Nubank) e a forma numérica que outros emissores
# usam ("Vencimento 08/09/2026"). Ambos os padrões são tentados em qualquer fatura,
# em vez de um por banco: é texto de cabeçalho, não depende do layout de coluna que
# separa os parsers, e um emissor novo tem chance de cair num dos dois de graça.
RE_VENCIMENTO_EXTENSO = re.compile(
    r"vencimento[:\s]+(\d{1,2})\s+([A-Za-zÇç]{3,})\.?\s+(\d{4})", re.IGNORECASE)
RE_VENCIMENTO_NUMERICO = re.compile(
    r"vencimento[:\s]+(\d{1,2})/(\d{1,2})/(\d{4})", re.IGNORECASE)


def vencimento_da_fatura(texto_completo):
    """Data de vencimento impressa na fatura, ou None se não achar — é o que
    identifica o documento ("a fatura de setembro" é a que vence em setembro, não a
    que tem compras de setembro; a do Nubank aqui vence 08/SET e cobre 30/JUL a
    30/AGO). Devolver None é um resultado esperado, não um erro: emissor cujo
    cabeçalho não bate com nenhum dos dois padrões só não ganha a linha de contexto
    na prévia, e a importação segue igual."""
    m = RE_VENCIMENTO_EXTENSO.search(texto_completo)
    if m:
        mes = MESES_ABREV_PT.get(m.group(2).lower()[:3])
        if mes:
            try:
                return date(int(m.group(3)), mes, int(m.group(1)))
            except ValueError:
                pass
    m = RE_VENCIMENTO_NUMERICO.search(texto_completo)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass
    return None


# Formato de cada transação: "09 JUL •••• 4867 Adobe *Adobe R$ 99,00". O marcador
# "•••• NNNN" (final do cartão) é OPCIONAL: cobranças que o Nubank agrupa em "Outros
# lançamentos" — recarga de celular, IOF de compra internacional — vêm sem ele
# ("09 JAN Recarga de celular R$ 20,00") e sumiam quando o marcador era obrigatório.
# O que filtra cabeçalho/ruído é a âncora "^DD MES" no começo da linha, que nenhuma
# linha de seção tem. A linha de quitação da fatura anterior ("06 JAN Pagamento em
# 06 JAN −R$ 66,35") casa com o padrão, mas é descartada por RE_PAGAMENTO_FATURA,
# igual no Inter. Grupo 4 captura o sinal de menos (crédito), U+2212 ou hífen comum.
# Créditos que são quitação da própria fatura (não estorno de compra) — ver
# parse_fatura_pdf_transacoes_inter. Confirmado contra faturas reais do Inter:
# "PAGAMENTO ON LINE" e "PAGTO DEBITO AUTOMATICO".
RE_PAGAMENTO_FATURA = re.compile(r"\bPAG(?:AMENTO|TO)\b", re.IGNORECASE)
# Crédito que é o banco DESFAZENDO uma cobrança pra recobrá-la parcelada (o usuário
# pediu pra parcelar uma compra) — não é reembolso nem receita. Aparece como
# "COMPRA PARCELADA INTER + R$ 499,90" junto de um "PARCELAMENTO DE COMPRA
# (Parcela 01 de N)" e do IOF do parcelamento. Ver anular_estornos_de_parcelamento.
RE_ESTORNO_PARCELAMENTO = re.compile(r"COMPRA\s+PARCELADA|PARCELAMENTO\s+DE\s+COMPRA", re.IGNORECASE)
RE_FATURA_NUBANK = re.compile(r"FATURA\s+(\d{1,2})\s+([A-ZÇ]{3})\s+(\d{4})")
RE_TRANSACAO_NUBANK = re.compile(r"^(\d{2})\s+([A-ZÇ]{3})\s+(?:••••\s*(\d{4})\s+)?(.+?)\s+([−-]?)R\$\s*([\d.,]+)$")
# Linha informativa que o Nubank repete no extrato (sempre R$ 0,00) — não é cobrança.
# Número mascarado num título de seção: "5364****6789", "**** 6789", "•••• 6789".
RE_FINAL_CARTAO = re.compile(r"[*•]{2,}\s*(\d{4})\b")
RE_RUIDO_NUBANK = re.compile(r"saldo restante da fatura", re.IGNORECASE)


def parse_fatura_pdf_transacoes_nubank(texto_completo):
    m_fatura = RE_FATURA_NUBANK.search(texto_completo)
    if not m_fatura:
        return []
    mes_fatura = MESES_ABREV_PT.get(m_fatura.group(2).lower()[:3])
    ano_fatura = int(m_fatura.group(3))
    if mes_fatura is None:
        return []

    transacoes = []
    for linha in texto_completo.splitlines():
        m = RE_TRANSACAO_NUBANK.match(linha.strip())
        if not m:
            continue
        mes = MESES_ABREV_PT.get(m.group(2).lower()[:3])
        if mes is None:
            continue
        # O ano não aparece na linha da transação — só no cabeçalho "FATURA DD MES
        # YYYY". Se o mês da transação vier DEPOIS do mês de vencimento da fatura,
        # o período atravessou virada de ano (ex: fatura de janeiro com compras de
        # dezembro do ano anterior).
        ano = ano_fatura - 1 if mes > mes_fatura else ano_fatura
        try:
            data = date(ano, mes, int(m.group(1)))
        except ValueError:
            continue
        descricao = m.group(4).strip()
        credito = m.group(5) != ""
        valor = parse_valor_extrato(m.group(6))
        if not valor or not descricao:
            continue
        if RE_RUIDO_NUBANK.search(descricao):
            continue
        if credito and RE_PAGAMENTO_FATURA.search(descricao):
            continue  # quitação da fatura anterior, não é gasto nem receita
        # Mesmo critério do Inter: crédito que não é pagamento de fatura é estorno e
        # sai positivo, virando tipo='entrada' em processar_fatura_pdf_bytes.
        transacoes.append({
            "data": data, "descricao": descricao,
            "valor": abs(valor) if credito else -abs(valor),
            "final_cartao": m.group(3),
        })
    return transacoes


def parse_fatura_pdf_transacoes_inter(pdf):
    """Extrai as linhas de 'Data | Movimentação | Beneficiário | Valor' de uma fatura
    de cartão em PDF, usando posição (x/y) das palavras em vez de texto corrido — o
    layout tem 2 colunas por linha às vezes vazias ('-' de Beneficiário) que ficam
    ambíguas se só concatenar o texto puro. Sinal: um '+' isolado logo antes do 'R$'
    marca CRÉDITO, e há dois tipos bem diferentes:

    - PAGAMENTO da própria fatura ("PAGAMENTO ON LINE", "PAGTO DEBITO AUTOMATICO"):
      descartado, não é movimentação de gasto nenhuma — é a quitação da fatura
      anterior, entra e sai do mesmo lugar.
    - ESTORNO/reembolso de uma compra ("MP *ALIEXPRESS + R$ 167,04"): devolvido com
      valor POSITIVO, que inserir_lancamentos_importados converte em tipo='entrada'
      (categoria "Estorno", ver processar_fatura_pdf_bytes). Antes esses também eram
      descartados junto com os pagamentos, o que inflava a despesa do mês: a compra
      original entrava cheia e a devolução simplesmente sumia.

    Recebe o PDF JÁ ABERTO (pdfplumber.PDF) em vez dos bytes + senha: quem abre é
    parse_fatura_pdf_transacoes, que precisa do texto pra detectar o emissor antes
    de escolher este parser. Reabrir aqui dobrava o custo da importação inteira —
    ver o comentário de lá."""
    transacoes = []
    # O Inter agrupa as compras sob um título por cartão, e o final vale até o próximo.
    # shortcut: padrão escrito sem ver a fatura real (ela tem senha); se o título for
    # outro, o final só fica vazio. Conferir com preencher_datas_fatura.py --senha.
    final_cartao = None
    for page in pdf.pages:
        palavras = page.extract_words(use_text_flow=False, keep_blank_chars=False)
        linhas = {}
        for w in palavras:
            linhas.setdefault(round(w["top"]), []).append(w)
        for top in sorted(linhas.keys()):
            tokens = [w["text"] for w in sorted(linhas[top], key=lambda w: w["x0"])]
            if len(tokens) < 6 or not re.match(r"^\d{1,2}$", tokens[0]) or tokens[1].lower() != "de":
                titulo = RE_FINAL_CARTAO.search(" ".join(tokens))
                if titulo:
                    final_cartao = titulo.group(1)
                continue
            mes = MESES_ABREV_PT.get(tokens[2].rstrip(".").lower()[:3])
            if mes is None or not re.match(r"^\d{4}$", tokens[3]):
                continue
            try:
                data = date(int(tokens[3]), mes, int(tokens[0]))
            except ValueError:
                continue

            resto = tokens[4:]
            idx_rs = next((i for i in range(len(resto) - 1, -1, -1) if resto[i] == "R$"), None)
            if idx_rs is None or idx_rs + 1 >= len(resto):
                continue
            valor = parse_valor_extrato(resto[idx_rs + 1])
            antes = resto[:idx_rs]
            credito = bool(antes) and antes[-1] == "+"
            if credito:
                antes = antes[:-1]  # tira o '+' pra sobrar só a descrição
            if antes and antes[-1] == "-":
                antes = antes[:-1]  # placeholder de Beneficiário vazio, não faz parte da descrição
            descricao = " ".join(antes).strip()
            if not descricao or not valor:
                continue
            if credito and RE_PAGAMENTO_FATURA.search(descricao):
                continue  # quitação da fatura anterior, não é gasto nem receita
            transacoes.append({
                "data": data, "descricao": descricao,
                "valor": abs(valor) if credito else -abs(valor),
                "final_cartao": final_cartao,
            })
    return transacoes


# Regex pega "3/10", "03/10", "PARC 03/10", "PARCELA 3/10" dentro da descrição —
# funciona em cima do texto já extraído por qualquer parser de fatura (Inter, ou o
# próximo banco que for adicionado), não depende do layout de coluna de um banco
# específico. total<=1 não conta como parcelado (ex: "1/1" às vezes aparece pra
# compra à vista) — só marca como parcela quando total >= 2.
RE_PARCELA = re.compile(r"(?:PARC(?:ELA)?\.?\s*)?\b(\d{1,2})\s*/\s*(\d{1,2})\b", re.IGNORECASE)
# Segundo formato, confirmado contra fatura real do Inter: "(Parcela 03 de 10)" em
# vez de "3/10" — os dois bancos descrevem parcela de jeitos diferentes, então
# tentamos o formato com barra primeiro e caímos nesse por extenso se não bater.
RE_PARCELA_EXTENSO = re.compile(r"\(?parcela\s+(\d{1,2})\s+de\s+(\d{1,2})\)?", re.IGNORECASE)


def detectar_parcela(descricao):
    """Devolve (atual, total, descrição sem o trecho da parcela) se achar um padrão
    tipo '3/10' ou '(Parcela 3 de 10)' na descrição, ou (None, None, descrição
    original) se não achar nenhum dos dois."""
    m = RE_PARCELA.search(descricao) or RE_PARCELA_EXTENSO.search(descricao)
    if not m:
        return None, None, descricao
    atual, total = int(m.group(1)), int(m.group(2))
    if total < 2 or atual < 1 or atual > total:
        return None, None, descricao
    limpa = (descricao[:m.start()] + descricao[m.end():]).strip(" -/.")
    limpa = re.sub(r"\s{2,}", " ", limpa).strip()
    return atual, total, (limpa or descricao)


# Lista curada e conservadora — só entra o que é claramente uma assinatura
# recorrente reconhecível pelo nome do estabelecimento. Coisas ambíguas (loja de
# jogos como PSN/Steam, que vende tanto jogo avulso quanto assinatura) ficam de
# fora de propósito e continuam como compra normal de cartão — mesmo critério que
# o usuário já vinha usando manualmente. Categorias batem com
# CATEGORIAS_PADRAO.assinatura do front (static/js/app.js), pra caírem certas no
# dropdown que já existe em vez de precisar de categoria nova.
#
# Cada tupla é (keywords, categoria, periodicidade). A ordem importa: entradas mais
# específicas do Wix (por número de conta) vêm ANTES do fallback genérico "wix" —
# classificar_assinatura pára no primeiro match, então uma fatura com um Wix* não
# catalogado ainda cai no genérico (mensal) em vez de ficar sem categoria nenhuma.
ASSINATURAS_CONHECIDAS = [
    # (palavras-chave, categoria, periodicidade, marca-canônica)
    # marca-canônica identifica a MESMA assinatura mesmo quando o texto do
    # comprovante varia entre faturas (ex: "Dm*Helphbomaxcom" num mês e
    # "Dm *Helphbomaxcom" — com espaço — no mês seguinte, mesma cobrança real)
    # — usada por marca_assinatura()/duplicatas de assinatura abaixo.
    (["netflix"], "Streaming", "mensal", "netflix"),
    (["spotify"], "Streaming", "mensal", "spotify"),
    (["youtube premium", "youtubepremium", "youtube music"], "Streaming", "mensal", "youtube"),
    (["hbomax", "helphbomax", "hbo max"], "Streaming", "mensal", "hbomax"),
    (["disney+", "disney plus"], "Streaming", "mensal", "disneyplus"),
    (["deezer"], "Streaming", "mensal", "deezer"),
    (["primevideo", "prime video"], "Streaming", "anual", "primevideo"),
    (["globoplay"], "Streaming", "mensal", "globoplay"),
    (["google one", "googleone"], "Software", "anual", "googleone"),
    (["icloud"], "Software", "mensal", "icloud"),
    (["adobe"], "Software", "mensal", "adobe"),
    (["microsoft 365", "office 365"], "Software", "mensal", "microsoft365"),
    (["wix"], "Software", "mensal", "wix"),  # fallback — qualquer outro Wix* não catalogado
    (["xbox game pass", "gamepass"], "Jogos", "mensal", "gamepass"),
    (["duolingo"], "Educação", "mensal", "duolingo"),
]


def classificar_assinatura(descricao):
    """Devolve {"categoria":..., "periodicidade":...} se a descrição bater com uma
    assinatura conhecida, ou None se não reconhecer — usado por import_fatura_pdf
    pra decidir se uma compra de cartão vira tipo='assinatura' em vez de 'cartao',
    e com qual periodicidade (evita cair em 'mensal' por padrão pra assinatura
    anual/bienal, que gerar_fixos_do_mes encadearia errado todo mês)."""
    texto = descricao.lower()
    for palavras, categoria, periodicidade, _marca in ASSINATURAS_CONHECIDAS:
        if any(p in texto for p in palavras):
            return {"categoria": categoria, "periodicidade": periodicidade}
    return None


def marca_assinatura(descricao):
    """Chave canônica de marca pra uma assinatura — mesma tabela de
    classificar_assinatura, mas devolve a marca em vez de categoria/periodicidade.
    Quando não reconhece nenhuma marca conhecida, cai num fallback normalizado
    (minúsculo, sem prefixo de adquirente tipo 'Dm*'/'Ebn*'/pontuação/espaços) —
    ainda serve pra achar duplicata exata, só não une variações de texto
    diferentes de uma marca desconhecida."""
    texto = descricao.lower()
    for palavras, _categoria, _periodicidade, marca in ASSINATURAS_CONHECIDAS:
        if any(p in texto for p in palavras):
            return marca
    sem_prefixo = re.sub(r"^(dm|ebn|zp|adobe)\s*\*?\s*", "", texto)
    return re.sub(r"[^a-z0-9]", "", sem_prefixo)


# Sugestão de categoria pra compras de cartão comuns (não-assinatura) — construída a
# partir do que o usuário já vinha categorizando manualmente pros mesmos
# estabelecimentos (consultado direto no banco antes de escrever esta lista) mais
# os mapeamentos que ele passou por último. Só um palpite inicial — o usuário
# revisa e corrige pela tela normalmente, igual qualquer outra categoria.
SUGESTOES_CATEGORIA_CARTAO = [
    (["ifd", "ifood"], "Alimentação"),
    (["barbudu"], "Barbeiro"),
    (["amazon", "mercadolivre", "mercado livre", "aliexpress", "lojas americanas"], "Compras"),
    (["posto", "uberrides", "uber"], "Transporte"),
    (["castelos", "cafeemporium", "grupo madero", "ikone gelato", "o mineiro",
      "oxxo", "shirouto", "trendfoods", "lapergoletta", "haf7comercio", "b e m"], "Alimentação"),
    (["playstation", "steam", "compra shopping"], "Jogos"),
    (["dedispark", "zane park vallet", "shopping analia franco"], "Estacionamento"),
    (["crossover", "vpn"], "Software"),
    (["sao joao ctn", "ticketmaster"], "Lazer"),
    (["openrouter"], "IA"),
    (["recarga celular"], "Celular"),
    (["seguro cartao"], "Cartão"),
]


def sugerir_categoria_cartao(descricao):
    """Palpite de categoria pra uma compra de cartão comum (não-assinatura, não-
    parcelada) — mesma ideia de classificar_assinatura, mas pra categorias gerais.
    None quando não reconhece nada (cai em "A categorizar" como sempre)."""
    texto = descricao.lower()
    for palavras, categoria in SUGESTOES_CATEGORIA_CARTAO:
        if any(p in texto for p in palavras):
            return categoria
    return None


def inserir_compras_parceladas_importadas(parceladas, db):
    """Cria uma compra parcelada em compras_vendas por transação com parcela
    detectada (ver detectar_parcela) — valor_unit é o TOTAL da compra (valor da
    parcela × nº de parcelas), month_id é o mês da 1ª parcela.

    A data que vem na linha da fatura é a data da COMPRA ORIGINAL, não a data desta
    cobrança — confirmado comparando a mesma compra em faturas de meses seguidos
    (ex: fatura de junho mostra "VIVO ... Parcela 01 de 10" com data 23/jun/2026;
    a fatura de julho mostra a MESMA compra como "Parcela 02 de 10" com a MESMA data
    23/jun/2026 — a data não muda mês a mês, só o número da parcela). Por isso o mês
    de início é sempre o mês da própria data da transação, sem precisar deslocar
    pra trás pelo número da parcela atual (versão anterior deste código deslocava
    errado, computando um mês de início bem mais cedo do que o real).

    Não duplica se a mesma compra já foi importada antes — evita criar uma linha nova
    toda vez que a fatura do mês seguinte for importada mostrando a mesma compra numa
    parcela mais adiantada. A identidade usa `item_original` (texto cru da fatura, que
    a UI não edita) + parcelas + mês de início, e não `item`: renomear a compra pra
    "PS5 - VIVO LJ SP LV11" mudava a chave e fazia a próxima fatura recriar a compra
    com o nome original ao lado da renomeada. COALESCE cobre linhas gravadas antes
    dessa coluna existir."""
    months_cache = {(m["ano"], m["ordem"]): m["id"] for m in db.execute("SELECT * FROM months").fetchall()}
    importados, duplicados = 0, 0
    for t in parceladas:
        month_id = months_cache.get((t["data"].year, t["data"].month))
        valor_total = round(t["valor"] * t["parcela_total"], 2)
        if not month_id or not valor_total:
            duplicados += 1
            continue
        ja_existe = db.execute(
            """SELECT id, data_compra, final_cartao FROM compras_vendas WHERE tipo='compra'
               AND COALESCE(item_original, item)=? AND parcelas=? AND month_id=?""",
            (t["descricao"][:200], t["parcela_total"], month_id),
        ).fetchone()
        if not ja_existe:
            # A mesma compra DIGITADA à mão (item_original NULL, nome livre) antes de
            # a fatura ser importada: casa por total + parcelas + mês de início, só
            # com candidato único (duas compras iguais no mês não são resgatadas).
            # Grava o item_original, então daqui pra frente casa pelo nome.
            cands = db.execute(
                """SELECT id, data_compra, final_cartao FROM compras_vendas WHERE tipo='compra'
                   AND item_original IS NULL AND parcelas=? AND month_id=?
                   AND ABS(valor_unit * COALESCE(qtd, 1) - ?) < 0.05""",
                (t["parcela_total"], month_id, valor_total),
            ).fetchall()
            if len(cands) == 1:
                ja_existe = cands[0]
                db.execute("UPDATE compras_vendas SET item_original=? WHERE id=?",
                           (t["descricao"][:200], ja_existe["id"]))
        if ja_existe:
            # Mesmo backfill de inserir_lancamentos_importados: importar a fatura do
            # mês seguinte (que traz esta compra numa parcela mais adiantada, com a
            # mesma data de origem) é o que preenche a data das parceladas que já
            # estavam no banco desde antes da coluna existir.
            if ja_existe["data_compra"] is None:
                db.execute("UPDATE compras_vendas SET data_compra=? WHERE id=?",
                           (t["data"].isoformat(), ja_existe["id"]))
            if ja_existe["final_cartao"] is None and t.get("final_cartao"):
                db.execute("UPDATE compras_vendas SET final_cartao=? WHERE id=?",
                           (t["final_cartao"], ja_existe["id"]))
            duplicados += 1
            continue
        db.execute(
            """INSERT INTO compras_vendas (tipo, item, item_original, categoria, qtd, valor_unit, parcelas, month_id, status, data_compra, final_cartao)
               VALUES ('compra',?,?,?,1,?,?,?,'Pendente',?,?)""",
            (t["descricao"][:200], t["descricao"][:200], "A categorizar", valor_total, t["parcela_total"], month_id,
             t["data"].isoformat(), t.get("final_cartao")),
        )
        importados += 1
    db.commit()
    return importados, duplicados


@app.route("/api/cartao/duplicatas")
def cartao_duplicatas():
    """Grupos SUSPEITOS de compra lançada duas vezes (à mão e pelo import da fatura):
    parceladas com o mesmo total, nº de parcelas e mês de início; compras à vista do
    cartão com o mesmo valor no mesmo mês e mesma data (ou sem data). É uma lista pra
    revisar, não uma regra: dois cafés de R$ 8 no mesmo dia aparecem aqui também."""
    db = get_db()
    grupos = []
    for g in db.execute(
        """SELECT cv.month_id, cv.parcelas, ROUND(cv.valor_unit * COALESCE(cv.qtd,1), 2) total,
                  GROUP_CONCAT(cv.id) ids, mo.nome mes, mo.ano
           FROM compras_vendas cv JOIN months mo ON mo.id = cv.month_id
           WHERE cv.tipo='compra' AND cv.parcelas > 1
           GROUP BY cv.month_id, cv.parcelas, total HAVING COUNT(*) > 1"""):
        ids = [int(i) for i in g["ids"].split(",")]
        itens = [{"fonte": "compra", "id": r["id"], "descricao": r["item"], "valor": g["total"],
                  "detalhe": f"{g['parcelas']}x · início {g['mes']}/{g['ano']}"}
                 for r in db.execute(f"SELECT id, item FROM compras_vendas WHERE id IN ({','.join('?' * len(ids))})", ids)]
        grupos.append(itens)
    for g in db.execute(
        """SELECT l.month_id, ROUND(l.valor, 2) v, COALESCE(l.data_compra, '') d, GROUP_CONCAT(l.id) ids
           FROM lancamentos l WHERE l.tipo='cartao' AND l.cancelado=0
           GROUP BY l.month_id, v, d HAVING COUNT(*) > 1"""):
        ids = [int(i) for i in g["ids"].split(",")]
        itens = [{"fonte": "lancamento", "id": r["id"], "descricao": r["descricao"], "valor": r["valor"],
                  "detalhe": f"{r['mes']}/{r['ano']}" + (f" · {r['data_compra']}" if r["data_compra"] else "")}
                 for r in db.execute(f"""SELECT l.id, l.descricao, l.valor, l.data_compra, mo.nome mes, mo.ano
                                         FROM lancamentos l JOIN months mo ON mo.id = l.month_id
                                         WHERE l.id IN ({','.join('?' * len(ids))})""", ids)]
        grupos.append(itens)
    return jsonify(grupos)


# O que a linha importada sabe e a lançada à mão não: preenchido só onde está vazio.
_HERDAR_DUPLICATA = {
    "compra": ("compras_vendas", ("item_original", "data_compra", "final_cartao", "categoria")),
    "lancamento": ("lancamentos", ("descricao_original", "data_compra", "final_cartao", "banco", "categoria")),
}


@app.route("/api/cartao/duplicatas/juntar", methods=["POST"])
def juntar_duplicatas():
    """Junta duplicatas numa linha só: `manter` fica com o nome que tem e herda das
    outras o que lhe falta (o nome original da fatura é o que importa — é a chave com
    que a próxima importação reconhece a compra). Vínculos (Inventário, recibos)
    passam pra ela e as outras são apagadas."""
    data = request.get_json(force=True)
    fonte, manter = data.get("fonte"), data.get("manter")
    apagar = [int(i) for i in data.get("apagar") or [] if int(i) != manter]
    if fonte not in _HERDAR_DUPLICATA or not manter or not apagar:
        return jsonify({"ok": False, "error": "pedido inválido"}), 400
    tabela, campos = _HERDAR_DUPLICATA[fonte]
    db = get_db()
    if not db.execute(f"SELECT 1 FROM {tabela} WHERE id=?", (manter,)).fetchone():
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    for outro in apagar:
        o = db.execute(f"SELECT * FROM {tabela} WHERE id=?", (outro,)).fetchone()
        if not o:
            continue
        for c in campos:
            if o[c] in (None, "", "A categorizar"):
                continue
            db.execute(f"UPDATE {tabela} SET {c}=? WHERE id=? AND ({c} IS NULL OR {c}='' OR {c}='A categorizar')",
                       (o[c], manter))
        if fonte == "compra":
            db.execute("UPDATE equipamentos SET compra_id=? WHERE compra_id=?", (manter, outro))
        else:
            db.execute("UPDATE equipamentos SET lancamento_id=? WHERE lancamento_id=?", (manter, outro))
            db.execute("UPDATE anexos_lancamento SET lancamento_id=? WHERE lancamento_id=?", (manter, outro))
        db.execute(f"DELETE FROM {tabela} WHERE id=?", (outro,))
    db.commit()
    return jsonify({"ok": True})


def anular_estornos_de_parcelamento(transacoes):
    """Remove o par (cobrança cheia + estorno dela) quando o usuário pediu pra
    parcelar uma compra depois que ela já tinha caído na fatura.

    O banco resolve isso em três linhas na MESMA fatura: estorna a compra inteira
    ("COMPRA PARCELADA INTER + R$ 499,90"), recobra a 1ª parcela ("PARCELAMENTO DE
    COMPRA (Parcela 01 de 04) R$ 124,98") e cobra o IOF do parcelamento. O estorno
    aqui não é reembolso — é a cobrança original sendo desfeita, então virar
    'entrada' mostrava uma receita de R$ 499,90 que nunca existiu, e a compra
    original continuava contando como despesa em paralelo à parcela.

    Casando o crédito com o débito de mesmo valor na mesma fatura e descartando os
    dois, sobra só o que foi de fato cobrado no mês (parcela + IOF) — o total da
    fatura continua fechando, porque as duas linhas se anulavam mesmo.

    Só faz isso pra crédito com cara de operação de parcelamento do banco
    (RE_ESTORNO_PARCELAMENTO). Reembolso de loja (ex: "MP *ALIEXPRESS + R$ 167,04")
    é dinheiro voltando de verdade e continua virando entrada. Se não achar débito
    de valor igual (ex: a compra caiu numa fatura anterior), mantém o crédito como
    estorno em vez de sumir com ele silenciosamente."""
    idx_creditos = [i for i, t in enumerate(transacoes)
                    if t["valor"] > 0 and RE_ESTORNO_PARCELAMENTO.search(t["descricao"])]
    if not idx_creditos:
        return transacoes
    descartar = set()
    for ic in idx_creditos:
        valor = transacoes[ic]["valor"]
        par = next(
            (i for i, t in enumerate(transacoes)
             if i != ic and i not in descartar
             and t["valor"] < 0 and abs(abs(t["valor"]) - valor) < 0.01),
            None,
        )
        if par is None:
            continue  # cobrança original não está nesta fatura — mantém como estorno
        descartar.add(par)
        descartar.add(ic)
    return [t for i, t in enumerate(transacoes) if i not in descartar]


def classificar_transacoes_fatura(transacoes):
    """Separa as transações já parseadas nos quatro destinos do app, sem gravar nada:
    (normais, assinaturas, parceladas, estornos). Extraída de
    processar_fatura_pdf_bytes pra a prévia do import (que só mostra o que vai
    acontecer) e a gravação de fato usarem exatamente a mesma classificação."""
    normais, assinaturas, parceladas, estornos = [], [], [], []
    aliases = _aliases_estabelecimento()
    for t in transacoes:
        apelido = aliases.get(normalizar_estabelecimento(t["descricao"]))
        if apelido:
            # Aprendizado de importações anteriores: o nome que você deu a este texto.
            t = {**t, "nome": apelido["nome"]}
            if apelido["assinatura"] and t["valor"] < 0 and detectar_parcela(t["descricao"])[0] is None:
                assinaturas.append({**t, "categoria": t.get("categoria") or "Assinatura", "periodicidade": "mensal",
                                    "dia_vencimento": t["data"].day, "mes_vencimento": t["data"].month})
                continue
        # Crédito (valor positivo) = estorno/reembolso — ver
        # parse_fatura_pdf_transacoes_inter. Não passa por detectar_parcela nem por
        # classificar_assinatura: é devolução de dinheiro, não compra nova, e vira
        # tipo='entrada' na categoria "Estorno" (inserir_lancamentos_importados
        # decide o tipo pelo sinal do valor).
        if t["valor"] > 0:
            estornos.append({**t, "categoria": "Estorno"})
            continue
        atual, total, descricao_limpa = detectar_parcela(t["descricao"])
        if atual is not None:
            parceladas.append({**t, "descricao": descricao_limpa, "valor": abs(t["valor"]), "parcela_atual": atual, "parcela_total": total})
            continue
        assinatura = classificar_assinatura(t["descricao"])
        if assinatura:
            item = {**t, "categoria": assinatura["categoria"], "periodicidade": assinatura["periodicidade"],
                     "dia_vencimento": t["data"].day, "mes_vencimento": t["data"].month}
            if assinatura["periodicidade"] == "bienal":
                # ano_vencimento é a PRÓXIMA cobrança (é assim que o formulário rotula
                # o campo e que buscar_lancamentos_vencendo o interpreta), e a data da
                # transação é a cobrança que ACABOU de acontecer — bienal só volta
                # daqui a 2 anos. Guardar t["data"].year cru deixava a assinatura
                # nascer com vencimento no passado, ou seja, permanentemente
                # "atrasada" e repetindo no alerta todo dia até alguém editar à mão.
                item["ano_vencimento"] = t["data"].year + 2
            assinaturas.append(item)
        else:
            categoria_cartao = sugerir_categoria_cartao(t["descricao"])
            normais.append({**t, "categoria": categoria_cartao} if categoria_cartao else t)
    return normais, assinaturas, parceladas, estornos


def parse_e_planejar_fatura(pdf_bytes, senha, nome_arquivo="arquivo"):
    """Parseia a fatura e devolve o PLANO — os quatro grupos classificados mais o
    total e a identificação do documento (`fatura`), SEM gravar nada. Compartilhado
    pela prévia (/api/import/fatura_pdf/preview) e pela gravação, pra as duas verem
    exatamente a mesma coisa. Levanta ValueError com mensagem amigável.

    É um dict e não uma tupla porque ele agora também é o que fica GUARDADO entre a
    prévia e o "Confirmar" (ver _guardar_plano_fatura) — uma tupla obrigaria os dois
    lados a concordar sobre a ordem dos campos além do conteúdo."""
    try:
        transacoes, fatura = parse_fatura_pdf_transacoes(pdf_bytes, senha)
    except pdfplumber.pdfminer.pdfdocument.PDFPasswordIncorrect:
        raise ValueError("senha incorreta")
    except pdfplumber.utils.exceptions.PdfminerException as e:
        # pdfplumber embrulha os erros do pdfminer (inclusive senha errada) numa
        # exceção própria — desembrulha pra checar se é isso antes de cair no genérico.
        if isinstance(e.args[0] if e.args else None, pdfplumber.pdfminer.pdfdocument.PDFPasswordIncorrect):
            raise ValueError("senha incorreta")
        logger.exception("Import Fatura PDF: falha ao ler %s", nome_arquivo)
        raise ValueError(f"não consegui ler o PDF: {e}")
    except Exception as e:
        logger.exception("Import Fatura PDF: falha ao ler %s", nome_arquivo)
        raise ValueError(f"não consegui ler o PDF: {e}")

    if not transacoes:
        logger.warning("Import Fatura PDF: nenhuma transação reconhecida em %s", nome_arquivo)
        raise ValueError("não consegui reconhecer nenhuma despesa nessa fatura")

    # Antes de classificar: tira os pares "cobrança cheia + estorno dela" de uma
    # compra que o usuário mandou parcelar depois — ver a docstring da função.
    transacoes = anular_estornos_de_parcelamento(transacoes)

    # Compras com "3/10"/"(Parcela 3 de 10)" etc. na descrição viram uma compra
    # parcelada em Compras no Cartão (valor total + nº de parcelas) em vez de um
    # lançamento avulso — ver detectar_parcela/inserir_compras_parceladas_importadas.
    # Do que sobra, o que bater com uma assinatura conhecida (Netflix, Spotify,
    # Google One...) vira tipo='assinatura' em vez de 'cartao' — ver
    # classificar_assinatura.
    normais, assinaturas, parceladas, estornos = classificar_transacoes_fatura(transacoes)
    return {
        "total": len(transacoes),
        "normais": normais, "assinaturas": assinaturas,
        "parceladas": parceladas, "estornos": estornos,
        "fatura": fatura,
    }


# ---------------------------------------------------------------------------
# Plano guardado entre a prévia e o "Confirmar importação".
#
# São duas requisições e até aqui a segunda REPARSEAVA o mesmo PDF do zero — o
# arquivo era reenviado inteiro e todo o trabalho de extração refeito, só pra
# aplicar as marcações da tela de revisão. Somado à abertura dupla que
# parse_fatura_pdf_transacoes fazia, uma importação custava QUATRO extrações
# completas; hoje custa uma. É o grosso da demora que se sente no APK, onde o
# pdfplumber roda sobre o Chaquopy.
#
# Guarda o plano já parseado (transações classificadas — dicts pequenos), NUNCA os
# bytes do PDF: a fatura é o documento mais sensível que passa por aqui e não há
# motivo pra ela sobreviver à requisição.
#
# Em memória do processo, de propósito. O Android mata o processo do app a
# qualquer momento e o servidor pode reiniciar entre a prévia e o Confirmar — por
# isso a rota de gravação continua aceitando o arquivo como antes e o front manda
# os dois (token e arquivo). Token perdido = reparse, o comportamento antigo, em
# vez de um erro que obrigaria a pessoa a refazer a revisão inteira.
# ---------------------------------------------------------------------------
_PLANOS_FATURA = {}
_PLANOS_FATURA_LOCK = threading.Lock()
# Vida curta: o plano só precisa durar o tempo de olhar a tela de revisão.
_PLANO_FATURA_TTL = 20 * 60
# Teto de quantos ficam guardados ao mesmo tempo — é uma conta só, um usuário só;
# sem teto, uma sequência de prévias abandonadas ficaria acumulando até o restart.
_PLANO_FATURA_MAX = 6


def _guardar_plano_fatura(plano):
    token = secrets.token_urlsafe(16)
    agora = time.time()
    with _PLANOS_FATURA_LOCK:
        for t, (criado, _) in list(_PLANOS_FATURA.items()):
            if agora - criado > _PLANO_FATURA_TTL:
                _PLANOS_FATURA.pop(t, None)
        while len(_PLANOS_FATURA) >= _PLANO_FATURA_MAX:
            _PLANOS_FATURA.pop(min(_PLANOS_FATURA, key=lambda k: _PLANOS_FATURA[k][0]), None)
        _PLANOS_FATURA[token] = (agora, plano)
    return token


def _recuperar_plano_fatura(token):
    """Devolve o plano e o TIRA da memória — o Confirmar é uma vez só, e um plano que
    sobrevive ao próprio uso é convite pra uma segunda gravação da mesma fatura."""
    if not token:
        return None
    with _PLANOS_FATURA_LOCK:
        entrada = _PLANOS_FATURA.pop(token, None)
    if not entrada:
        return None
    criado, plano = entrada
    return plano if time.time() - criado <= _PLANO_FATURA_TTL else None


def aplicar_plano_fatura(plano, aceitos=None):
    """Grava o plano. `aceitos` é o conjunto de keys marcadas na tela de revisão;
    None significa 'aceita tudo' (chamada sem prévia, ex: import em lote da pasta
    Extrato/)."""
    normais = _filtrar_por_keys("cartao", plano["normais"], aceitos)
    assinaturas = _filtrar_por_keys("assinaturas", plano["assinaturas"], aceitos)
    parceladas = _filtrar_por_keys("parceladas", plano["parceladas"], aceitos)
    estornos = _filtrar_por_keys("estornos", plano["estornos"], aceitos)

    db = get_db()
    importados, pulados, dup = inserir_lancamentos_importados(normais, "cartao", db)
    importados_assin, pulados_assin, dup_assin = inserir_lancamentos_importados(assinaturas, "assinatura", db)
    # tipo_saida="cartao" é indiferente aqui: todo item de `estornos` tem valor > 0,
    # então inserir_lancamentos_importados grava todos como tipo='entrada'.
    importados_estorno, pulados_estorno, dup_estorno = inserir_lancamentos_importados(estornos, "cartao", db)
    parcelados, dup_parc = inserir_compras_parceladas_importadas(parceladas, db)
    return {
        "importados": importados, "assinaturas": importados_assin, "parcelados": parcelados,
        "estornos": importados_estorno,
        "pulados": pulados + pulados_assin + pulados_estorno,
        # Itens que a fatura trazia mas já estavam no banco (reimportação) — contados
        # à parte de `pulados`, que é "não deu pra importar" (mês inexistente/valor 0).
        "duplicados": dup + dup_assin + dup_estorno + dup_parc,
        "total": plano["total"],
    }


def processar_fatura_pdf_bytes(pdf_bytes, senha, nome_arquivo="arquivo"):
    """Importa a fatura inteira, sem tela de revisão — usado pelo import local em
    lote (Extrato/), que não passa pela prévia. A rota de upload usa a prévia."""
    return aplicar_plano_fatura(parse_e_planejar_fatura(pdf_bytes, senha, nome_arquivo))


# Cada item da prévia ganha uma "key" estável = grupo + posição dentro do grupo.
# Não dá pra usar a descrição: uma fatura pode ter duas compras idênticas no mesmo
# mês (mesmo lugar, mesmo valor), e elas precisam poder ser marcadas separadamente.
#
# A key também é o que faz o plano guardado casar com as marcações da tela: a ordem
# dentro de cada grupo é a mesma nas duas pontas porque é o MESMO plano, não um
# reparse — antes ela dependia de o segundo parse produzir a lista idêntica.
def _plano_fatura_para_json(plano):
    def bloco(nome, itens, extra=None):
        out = []
        for i, t in enumerate(itens):
            item = {
                "key": f"{nome}:{i}",
                "descricao": t["descricao"],
                "valor": abs(t["valor"]),
                "categoria": t.get("categoria") or "A categorizar",
                "data": t["data"].isoformat(),
                "banco": t.get("banco"),
            }
            if extra:
                extra(item, t)
            out.append(item)
        return out

    def info_parcela(item, t):
        item["parcela_atual"] = t["parcela_atual"]
        item["parcela_total"] = t["parcela_total"]
        item["valor_total"] = round(abs(t["valor"]) * t["parcela_total"], 2)

    return {
        "cartao": bloco("cartao", plano["normais"]),
        "assinaturas": bloco("assinaturas", plano["assinaturas"]),
        "parceladas": bloco("parceladas", plano["parceladas"], info_parcela),
        "estornos": bloco("estornos", plano["estornos"]),
        "fatura": plano["fatura"],
    }


def _filtrar_por_keys(grupo, itens, aceitos):
    """aceitos=None significa 'aceita tudo' (chamada sem tela de revisão)."""
    if aceitos is None:
        return itens
    return [t for i, t in enumerate(itens) if f"{grupo}:{i}" in aceitos]


@app.route("/api/import/fatura_pdf/preview", methods=["POST"])
def import_fatura_pdf_preview():
    """Prévia do import de fatura: mostra o que seria gravado, sem gravar nada.

    Devolve um `token` que a gravação pode usar no lugar de reenviar o PDF — ver
    _guardar_plano_fatura."""
    arquivo = request.files.get("file")
    senha = request.form.get("senha", "")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    dados = arquivo.read()
    try:
        plano = parse_e_planejar_fatura(dados, senha, arquivo.filename)
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    plano["hash"] = hashlib.sha256(dados).hexdigest()
    plano["nome_arquivo"] = arquivo.filename
    ja = get_db().execute("SELECT importado_em FROM faturas_importadas WHERE hash=?", (plano["hash"],)).fetchone()
    return jsonify({"ok": True, "token": _guardar_plano_fatura(plano),
                    "ja_importada": ja["importado_em"] if ja else None,
                    **_plano_fatura_para_json(plano)})


@app.route("/api/import/fatura_pdf", methods=["POST"])
def import_fatura_pdf():
    # `token` é o plano que a prévia já parseou (caminho normal, sem reler o PDF).
    # Se ele não existir mais — servidor reiniciado, TTL vencido, ou chamada que
    # nunca passou pela prévia —, cai no arquivo enviado junto, que é o
    # comportamento de sempre. Por isso o front manda os dois.
    plano = _recuperar_plano_fatura(request.form.get("token"))
    if plano is None:
        arquivo = request.files.get("file")
        # Senha é opcional — nem toda fatura vem protegida (ex: Nubank não usa senha no
        # PDF). pdfplumber/pdfminer ignoram o parâmetro password se o arquivo não estiver
        # criptografado, então "" funciona normalmente pra um PDF sem senha.
        senha = request.form.get("senha", "")
        if not arquivo or not arquivo.filename:
            return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
        dados = arquivo.read()
        try:
            plano = parse_e_planejar_fatura(dados, senha, arquivo.filename)
        except ValueError as e:
            return jsonify({"ok": False, "error": str(e)}), 400
        plano["hash"] = hashlib.sha256(dados).hexdigest()
        plano["nome_arquivo"] = arquivo.filename

    # `aceitos` (JSON de keys, vindo da tela de revisão). Ausente = importa tudo,
    # que preserva o comportamento de quem chama a rota sem passar pela prévia.
    aceitos_raw = request.form.get("aceitos")
    aceitos = set(json.loads(aceitos_raw)) if aceitos_raw is not None else None
    resultado = aplicar_plano_fatura(plano, aceitos)
    registrar_fatura_importada(get_db(), plano, resultado)
    return jsonify({"ok": True, **resultado})


# ---------------------------------------------------------------------------
# Import de "Relatório Consolidado" da corretora em PDF com senha — testado
# contra relatório real da Inter Invest. Cobre dois pedaços do documento:
# "Posição detalhada" (saldo por ativo) e "Movimentações no mês" (proventos por
# ticker). Layout específico desse relatório — outra corretora provavelmente
# precisa de ajuste neste parser.
# ---------------------------------------------------------------------------
GRUPOS_POSICAO_CONHECIDOS = [
    "Liquidez", "Título Público", "Pós-fixado", "Inflação",
    "Renda Variável", "Global", "Fundos Listados", "Poupança", "Outros",
]
NUM_RELATORIO_RE = re.compile(r"^-?[\d.,]+$")


def cluster_palavras_por_linha(words, tol=3):
    """Agrupa palavras (com posição x/y do pdfplumber) em linhas visuais, tolerando
    até `tol` px de diferença verticalmente — algumas células (ex: 'Isento') vêm
    1-2px deslocadas da linha principal e um agrupamento por 'top' arredondado
    exato as separa incorretamente em duas linhas."""
    ws = sorted(words, key=lambda w: w["top"])
    linhas, atual = [], []
    for w in ws:
        if atual and abs(w["top"] - atual[0]["top"]) > tol:
            linhas.append(atual)
            atual = []
        atual.append(w)
    if atual:
        linhas.append(atual)
    return linhas


def inferir_specs_ativo(grupo, nome):
    """Só usada pra CRIAR um ativo que não existia (o usuário optou por criar
    automaticamente em vez de só listar como 'não encontrado'). `percentual` sempre
    fica 0 — não dá pra saber a taxa contratada (ex: '110% do CDI') só pela posição
    consolidada — o que já marca o ativo como revisão pendente (ver
    cadastro_incompleto(), estendida pra checar percentual=0 também)."""
    nome_upper = nome.upper()
    if grupo in ("Renda Variável", "Global", "Fundos Listados"):
        tipo_rv = {"Renda Variável": "Ação", "Global": "BDR", "Fundos Listados": "FII"}[grupo]
        return "renda_variavel", None, None, tipo_rv
    if grupo == "Inflação":
        return "renda_fixa", ("LCA" if "LCA" in nome_upper else "CDB"), "IPCA", None
    if grupo == "Título Público":
        if "SELIC" in nome_upper:
            categoria = "Tesouro Selic"
        elif "PREFIXADO" in nome_upper:
            categoria = "Tesouro Prefixado"
        else:
            categoria = "Tesouro IPCA+"
        indexador = "CDI" if categoria == "Tesouro Selic" else ("IPCA" if "IPCA" in categoria else None)
        return "renda_fixa", categoria, indexador, None
    if grupo in ("Liquidez", "Pós-fixado"):
        categoria = "LCA" if "LCA" in nome_upper else ("LCI" if "LCI" in nome_upper else "CDB")
        return "renda_fixa", categoria, "CDI", None
    if grupo == "Poupança":
        return "renda_fixa", "Poupança", None, None
    return "renda_fixa", "Outros", None, None  # "Outros" ou grupo não reconhecido


def parse_relatorio_pdf(pdf_bytes, senha):
    grupo_atual = None
    posicoes = []
    dividendos = {}
    capturando_posicoes = False
    ano = mes = None

    with pdfplumber.open(io.BytesIO(pdf_bytes), password=senha) as pdf:
        for page in pdf.pages:
            texto_pagina = page.extract_text() or ""
            if ano is None:
                m = re.search(r"Relatório Consolidado - (\w+)/(\d{4})", texto_pagina)
                if m:
                    try:
                        mes = MESES.index(m.group(1)) + 1
                        ano = int(m.group(2))
                    except ValueError:
                        pass
            if "Posição detalhada" in texto_pagina:
                capturando_posicoes = True
            if "Movimentações no mês" in texto_pagina:
                capturando_posicoes = False

            palavras = page.extract_words(use_text_flow=False, keep_blank_chars=False)

            if capturando_posicoes:
                for linha in cluster_palavras_por_linha(palavras):
                    tokens = [w["text"].replace("\x00", "").strip() for w in sorted(linha, key=lambda w: w["x0"])]
                    tokens = [t for t in tokens if t and t != "Isento"]
                    if not tokens:
                        continue
                    if len(tokens) < 10:
                        nome_solto = " ".join(tokens).strip()
                        if nome_solto in GRUPOS_POSICAO_CONHECIDOS:
                            grupo_atual = nome_solto
                        continue
                    nome_tokens, num_tokens = tokens[:-9], tokens[-9:]
                    if not all(NUM_RELATORIO_RE.match(t) or t == "-" for t in num_tokens):
                        continue  # linha de cabeçalho de página/tabela, não é dado de verdade
                    nome = " ".join(nome_tokens).strip()
                    if not nome or nome.startswith("Sub-total") or nome == "Total":
                        continue
                    saldo_bruto = parse_valor_extrato(num_tokens[4])
                    if saldo_bruto is None:
                        continue
                    posicoes.append({"grupo": grupo_atual, "nome": nome, "saldo_bruto": saldo_bruto})

            # "Movimentações no mês" — escaneia o documento inteiro (não só enquanto
            # capturando_posicoes), já que essa seção vem depois da de posição.
            linhas_mov = {}
            for w in palavras:
                linhas_mov.setdefault(round(w["top"]), []).append(w)
            for top in sorted(linhas_mov.keys()):
                tokens = [w["text"] for w in sorted(linhas_mov[top], key=lambda w: w["x0"])]
                if len(tokens) >= 11 and tokens[0:7] == ["Crédito", "Evento", "B3", "*", "Prov", "*", "Rendimento"]:
                    ticker = tokens[8].upper()
                    valor = parse_valor_extrato(tokens[10])
                    if valor:
                        dividendos[ticker] = dividendos.get(ticker, 0) + valor

    return {"ano": ano, "mes": mes, "posicoes": posicoes, "dividendos": dividendos}


def parse_e_planejar_relatorio(pdf_bytes, senha, nome_arquivo="arquivo"):
    """Faz o parsing do PDF + resolve o mês + casa cada posição/dividendo contra os
    ativos existentes (por nome/ticker), SEM gravar nada — é o núcleo compartilhado
    pela prévia (import_relatorio_pdf_preview, que só mostra o plano) e pela aplicação
    de fato (aplicar_plano_relatorio), garantindo que as duas etapas casam ativos
    exatamente da mesma forma. Levanta ValueError com mensagem amigável em caso de
    erro. Devolve (month_id, parsed, plano)."""
    try:
        parsed = parse_relatorio_pdf(pdf_bytes, senha)
    except pdfplumber.pdfminer.pdfdocument.PDFPasswordIncorrect:
        raise ValueError("senha incorreta")
    except pdfplumber.utils.exceptions.PdfminerException as e:
        if isinstance(e.args[0] if e.args else None, pdfplumber.pdfminer.pdfdocument.PDFPasswordIncorrect):
            raise ValueError("senha incorreta")
        logger.exception("Import Relatório PDF: falha ao ler %s", nome_arquivo)
        raise ValueError(f"não consegui ler o PDF: {e}")
    except Exception as e:
        logger.exception("Import Relatório PDF: falha ao ler %s", nome_arquivo)
        raise ValueError(f"não consegui ler o PDF: {e}")

    if parsed["ano"] is None or parsed["mes"] is None:
        logger.warning("Import Relatório PDF: não identifiquei mês/ano em %s", nome_arquivo)
        raise ValueError("não consegui identificar o mês/ano desse relatório")
    if not parsed["posicoes"] and not parsed["dividendos"]:
        logger.warning("Import Relatório PDF: nenhuma posição/provento reconhecido em %s", nome_arquivo)
        raise ValueError("não consegui reconhecer nenhuma posição ou provento nesse relatório")

    db = get_db()
    month = db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (parsed["ano"], parsed["mes"])).fetchone()
    if not month:
        logger.warning("Import Relatório PDF: mês %02d/%s não existe no app", parsed["mes"], parsed["ano"])
        raise ValueError(f"o mês {parsed['mes']:02d}/{parsed['ano']} desse relatório ainda não existe no app — cadastre o ano primeiro")

    plano = montar_plano_relatorio(db, parsed)
    return month["id"], parsed, plano


def montar_plano_relatorio(db, parsed):
    """Casa cada posição/dividendo do relatório contra os ativos existentes (por nome
    ou ticker) — cada item ganha uma "key" estável (nome da posição / ticker do
    dividendo) que o front usa pra deixar o usuário escolher o que aceitar antes de
    aplicar (ver aplicar_plano_relatorio). Não grava nada. Isso existe pra cobrir
    produtos que a corretora consolida numa linha só (ex: "LCA IPCA 360 DIAS" somando
    3 aportes com taxas diferentes) mas que o usuário já rastreia em ativos separados
    — sem a prévia, o import criaria um ativo novo duplicado pra essa linha."""
    ativos_existentes = db.execute("SELECT * FROM ativos").fetchall()
    por_nome = {(a["nome"] or "").strip().lower(): a for a in ativos_existentes}
    por_ticker = {(a["ticker"] or "").strip().upper(): a for a in ativos_existentes if a["ticker"]}

    posicoes_plano = []
    for pos in parsed["posicoes"]:
        chave_nome = pos["nome"].strip().lower()
        chave_ticker = pos["nome"].strip().upper()
        ativo = por_nome.get(chave_nome) or por_ticker.get(chave_ticker)
        if ativo:
            posicoes_plano.append({
                "key": pos["nome"], "nome": pos["nome"], "saldo_bruto": pos["saldo_bruto"],
                "ativo_id": ativo["id"], "sera_criado": False, "tipo": ativo["tipo"],
                "categoria": None, "indexador": None, "tipo_rv": None,
            })
        else:
            tipo, categoria, indexador, tipo_rv = inferir_specs_ativo(pos["grupo"], pos["nome"])
            posicoes_plano.append({
                "key": pos["nome"], "nome": pos["nome"], "saldo_bruto": pos["saldo_bruto"],
                "ativo_id": None, "sera_criado": True, "tipo": tipo,
                "categoria": categoria, "indexador": indexador, "tipo_rv": tipo_rv,
            })

    dividendos_plano = []
    for ticker, valor in parsed["dividendos"].items():
        ativo = por_ticker.get(ticker.upper())
        dividendos_plano.append({
            "key": ticker, "ticker": ticker, "valor": valor,
            "ativo_id": ativo["id"] if ativo else None,
        })

    return {"posicoes": posicoes_plano, "dividendos": dividendos_plano}


def aplicar_plano_relatorio(db, month_id, plano, aceitos_posicoes=None, aceitos_dividendos=None):
    """Grava no banco o plano montado por montar_plano_relatorio — cria os ativos
    novos que faltarem e upserta ativo_mensal pra cada posição/dividendo aceito.
    aceitos_posicoes/aceitos_dividendos são sets de "key"; None significa "aceita
    tudo" (import local em lote, que não passa pela tela de revisão, continua se
    comportando como antes)."""
    posicoes_atualizadas, ativos_criados, ativos_para_revisar = 0, [], []
    for pos in plano["posicoes"]:
        if aceitos_posicoes is not None and pos["key"] not in aceitos_posicoes:
            continue
        ativo_id = pos["ativo_id"]
        if pos["sera_criado"]:
            cur = db.execute(
                """INSERT INTO ativos (tipo, nome, categoria, indexador, percentual, ticker, tipo_rv, status, observacoes)
                   VALUES (?,?,?,?,0,?,?,'Ativo',?)""",
                (pos["tipo"], pos["nome"], pos["categoria"], pos["indexador"],
                 pos["nome"] if pos["tipo"] == "renda_variavel" else None, pos["tipo_rv"],
                 "Criado automaticamente via import do Relatório Consolidado — revise indexador/percentual/categoria."),
            )
            ativo_id = cur.lastrowid
            ativos_criados.append(pos["nome"])
            # renda_fixa é o único tipo cujo rendimento depende de indexador/percentual
            # (ver compute_ativo_mensal) — o relatório não traz a taxa contratada, então
            # sinaliza pro front pedir isso na hora em vez de deixar o ativo rendendo 0
            # até alguém notar. fundo/renda_variavel não têm esse campo.
            if pos["tipo"] == "renda_fixa":
                ativos_para_revisar.append({
                    "id": ativo_id, "nome": pos["nome"],
                    "categoria": pos["categoria"], "indexador": pos["indexador"],
                })

        # renda_variavel: a Posição detalhada só informa o saldo total (R$), nunca a
        # quantidade de cotas/ações separada de cotação — e o app calcula carteira =
        # qtd × cotação, então esse saldo sozinho não dá pra virar carteira ainda.
        # Mesmo assim grava em "valor" (campo que compute_ativo_mensal não lê pra
        # renda_variavel) só pra "Atualizar cotações" poder derivar qtd = valor / preço
        # quando buscar a cotação depois (ver atualizar_cotacoes) — sem isso a carteira
        # ficava sempre R$0,00 até alguém preencher a quantidade à mão.
        upsert_ativo_mensal_db(db, ativo_id, month_id, {"valor": pos["saldo_bruto"]})
        posicoes_atualizadas += 1

    dividendos_aplicados, dividendos_sem_ativo = [], []
    for div in plano["dividendos"]:
        if aceitos_dividendos is not None and div["key"] not in aceitos_dividendos:
            continue
        if not div["ativo_id"]:
            dividendos_sem_ativo.append(div["ticker"])
            continue
        upsert_ativo_mensal_db(db, div["ativo_id"], month_id, {"dividendos": div["valor"]})
        dividendos_aplicados.append(div["ticker"])

    db.commit()
    return {
        "posicoes_atualizadas": posicoes_atualizadas,
        "ativos_criados": ativos_criados,
        "ativos_para_revisar": ativos_para_revisar,
        "dividendos_aplicados": dividendos_aplicados,
        "dividendos_sem_ativo": dividendos_sem_ativo,
    }


def processar_relatorio_pdf_bytes(pdf_bytes, senha, nome_arquivo="arquivo"):
    """Núcleo do import a partir de bytes já em mãos (upload ou disco) — usado pelo
    import local em lote (Extrato/), que não passa pela tela de revisão e sempre
    aceita tudo que o relatório trouxer. Levanta ValueError com mensagem amigável em
    caso de erro, devolve o dict de resultado em caso de sucesso."""
    month_id, parsed, plano = parse_e_planejar_relatorio(pdf_bytes, senha, nome_arquivo)
    db = get_db()
    resultado = aplicar_plano_relatorio(db, month_id, plano)
    return {"mes": parsed["mes"], "ano": parsed["ano"], **resultado}


@app.route("/api/import/relatorio_pdf/preview", methods=["POST"])
def import_relatorio_pdf_preview():
    """Prévia do import: faz o parsing + casamento de ativos e devolve o plano pro
    front mostrar antes de gravar qualquer coisa — não grava nada no banco."""
    arquivo = request.files.get("file")
    senha = request.form.get("senha", "")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    if not senha:
        return jsonify({"ok": False, "error": "informe a senha do PDF"}), 400
    try:
        _month_id, parsed, plano = parse_e_planejar_relatorio(arquivo.read(), senha, arquivo.filename)
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    return jsonify({"ok": True, "mes": parsed["mes"], "ano": parsed["ano"], **plano})


@app.route("/api/import/relatorio_pdf", methods=["POST"])
def import_relatorio_pdf():
    arquivo = request.files.get("file")
    senha = request.form.get("senha", "")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    if not senha:
        return jsonify({"ok": False, "error": "informe a senha do PDF"}), 400
    try:
        month_id, parsed, plano = parse_e_planejar_relatorio(arquivo.read(), senha, arquivo.filename)
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400

    # aceitos_posicoes/aceitos_dividendos: JSON de "keys" vindo da tela de revisão do
    # front (ver preview acima). Se não vier nenhum dos dois (chamada antiga, ou o
    # import local em lote que usa processar_relatorio_pdf_bytes em vez desta rota),
    # aceita tudo — mesmo comportamento de sempre.
    aceitos_posicoes_raw = request.form.get("aceitos_posicoes")
    aceitos_dividendos_raw = request.form.get("aceitos_dividendos")
    aceitos_posicoes = set(json.loads(aceitos_posicoes_raw)) if aceitos_posicoes_raw is not None else None
    aceitos_dividendos = set(json.loads(aceitos_dividendos_raw)) if aceitos_dividendos_raw is not None else None

    db = get_db()
    resultado = aplicar_plano_relatorio(db, month_id, plano, aceitos_posicoes, aceitos_dividendos)
    return jsonify({"ok": True, "mes": parsed["mes"], "ano": parsed["ano"], **resultado})


# ---------------------------------------------------------------------------
# Import local da pasta Extrato/ — os extratos já estão no disco desta
# instância (Extrato/<mês>/{Fatura.pdf, Nubank_*.pdf, relatorio-*.pdf}), sem
# precisar reenviar cada um pela tela de upload. Reaproveita
# processar_fatura_pdf_bytes/processar_relatorio_pdf_bytes acima — só troca de
# onde os bytes vêm (disco em vez de request.files).
# ---------------------------------------------------------------------------
EXTRATO_DIR = os.path.join(BASE_DIR, "Extrato")


def _extrato_arquivos_locais():
    pastas = []
    if not os.path.isdir(EXTRATO_DIR):
        return pastas
    for subpasta in sorted(os.listdir(EXTRATO_DIR)):
        caminho_sub = os.path.join(EXTRATO_DIR, subpasta)
        if not os.path.isdir(caminho_sub):
            continue
        arquivos = []
        for nome in sorted(os.listdir(caminho_sub)):
            if not nome.lower().endswith(".pdf"):
                continue
            tipo = "relatorio" if nome.lower().startswith("relatorio") else "fatura"
            arquivos.append({"path": f"{subpasta}/{nome}", "nome": nome, "tipo": tipo})
        if arquivos:
            pastas.append({"pasta": subpasta, "arquivos": arquivos})
    return pastas


def _resolver_caminho_extrato(caminho_rel):
    """Resolve um caminho relativo (ex: 'Julho/Fatura.pdf') dentro de Extrato/,
    rejeitando qualquer tentativa de escapar da pasta (path traversal)."""
    extrato_abs = os.path.normpath(EXTRATO_DIR)
    alvo = os.path.normpath(os.path.join(extrato_abs, caminho_rel))
    if alvo != extrato_abs and not alvo.startswith(extrato_abs + os.sep):
        raise ValueError("caminho inválido")
    if not os.path.isfile(alvo):
        raise ValueError("arquivo não encontrado")
    return alvo


@app.route("/api/extrato/local")
def listar_extrato_local():
    return jsonify({"ok": True, "pastas": _extrato_arquivos_locais()})


@app.route("/api/extrato/local/importar", methods=["POST"])
def importar_extrato_local():
    data = request.get_json(force=True)
    senha = data.get("senha", "")
    caminhos = data.get("arquivos") or []
    if not caminhos:
        return jsonify({"ok": False, "error": "nenhum arquivo selecionado"}), 400

    resultados = []
    for caminho_rel in caminhos:
        try:
            caminho_abs = _resolver_caminho_extrato(caminho_rel)
        except ValueError as e:
            resultados.append({"path": caminho_rel, "ok": False, "error": str(e)})
            continue
        nome = os.path.basename(caminho_abs)
        with open(caminho_abs, "rb") as f:
            pdf_bytes = f.read()
        try:
            if nome.lower().startswith("relatorio"):
                if not senha:
                    raise ValueError("informe a senha do PDF")
                resultado = processar_relatorio_pdf_bytes(pdf_bytes, senha, nome)
            else:
                resultado = processar_fatura_pdf_bytes(pdf_bytes, senha, nome)
            resultados.append({"path": caminho_rel, "ok": True, **resultado})
        except ValueError as e:
            resultados.append({"path": caminho_rel, "ok": False, "error": str(e)})
        except Exception as e:
            logger.exception("Import local Extrato: falha inesperada em %s", caminho_rel)
            resultados.append({"path": caminho_rel, "ok": False, "error": str(e)})

    return jsonify({"ok": True, "resultados": resultados})


@app.route("/api/lancamentos/busca")
def lancamentos_busca():
    """Busca lançamentos por descrição/categoria em TODOS os meses/anos — pra perguntas
    tipo 'quanto gastei com Uber esse ano todo' sem abrir mês a mês."""
    q = (request.args.get("q") or "").strip()
    tipo = request.args.get("tipo") or None
    if not q:
        return jsonify([])
    db = get_db()
    like = f"%{q}%"
    query = """SELECT l.*, m.nome as mes_nome, m.ano as mes_ano, m.ordem as mes_ordem
               FROM lancamentos l JOIN months m ON m.id = l.month_id
               WHERE (l.descricao LIKE ? COLLATE NOCASE OR l.categoria LIKE ? COLLATE NOCASE)"""
    params = [like, like]
    if tipo:
        query += " AND l.tipo = ?"
        params.append(tipo)
    query += " ORDER BY m.ano DESC, m.ordem DESC"
    rows = db.execute(query, params).fetchall()
    return jsonify([dict(r) for r in rows])

# ---------------------------------------------------------------------------
# Busca global — o filtro combinado que atravessa meses, anos e tabelas
#
# As quatro fontes (lançamentos, ativos, compras/vendas, equipamentos) vêm num
# endpoint só porque a tela de Busca mostra as quatro juntas: quebrar em quatro
# chamadas só multiplicaria o round-trip pra montar a mesma tela.
#
# Três comportamentos que NÃO são bug e não devem ser "consertados":
#
#  1. `resumo` soma só o que casou com o filtro — não é o saldo do mês. O
#     Dashboard soma boleto+cartão+assinatura MAIS as parcelas ativas de
#     compras_vendas (ver _parcelamentos_do_mes); aqui compras são uma FONTE à
#     parte, listadas pelo valor cheio, então empurrar parcelamento pra dentro de
#     "saídas" contaria o mesmo item duas vezes na mesma tela.
#  2. Lançamento cancelado aparece na lista (etiquetado) mas fica fora do
#     `resumo` — cancelado vale R$ 0 em todo total do app, e um resumo que o
#     somasse contradiria a home pro mesmo período.
#  3. `equipamentos` não tem mês nenhum (é cadastro atemporal, sem month_id),
#     então filtro de período não se aplica a ele. A resposta marca
#     `periodo_ignorado` pra tela poder dizer isso, em vez de fingir que o
#     resultado respeita o período pedido.
# ---------------------------------------------------------------------------
FONTES_BUSCA = ("lancamentos", "ativos", "compras", "equipamentos")
TIPOS_LANCAMENTO = ("entrada", "boleto", "cartao", "assinatura")
STATUS_BUSCA = ("pago", "pendente", "atrasado", "cancelado")
ORDENS_BUSCA = ("data_desc", "data_asc", "valor_desc", "valor_asc", "az")
# 250 e não "tudo": o gargalo da Busca nunca foi a query (6ms pra varrer as quatro
# tabelas inteiras) e sim o navegador — cada .row do app carrega um
# backdrop-filter próprio (ver .scr-scroll .row em glass-components.css), e as
# outras telas mostram no máximo ~30 linhas de um mês só. Os totais do `resumo`
# continuam somando TODAS as linhas que casaram, não só as devolvidas, então
# cortar aqui não mente sobre nenhum número — só sobre a lista, e a resposta diz
# isso em `truncado`.
LIMITE_BUSCA = 250

# Vencido = tem dia de vencimento, a data caiu antes de hoje, e não foi pago nem
# cancelado. É a mesma regra do statusOf() em views/pagamentos.js — se um lado
# mudar, o outro tem que mudar junto, senão a busca por "atrasado" e a etiqueta
# da tela de Pagamentos discordam sobre a mesma linha. date() devolve NULL pra
# dia inválido no mês (31 em fevereiro), e NULL < data é falso: dia impossível
# simplesmente não conta como atrasado, que é o que se quer.
SQL_ATRASADO = (
    "(l.pago=0 AND l.cancelado=0 AND l.dia_vencimento IS NOT NULL"
    " AND date(printf('%04d-%02d-%02d', m.ano, m.ordem, l.dia_vencimento))"
    " < date('now','localtime'))"
)


def _arg_lista(nome, validos=None):
    """'a,b,c' -> ['a','b','c'], descartando vazios e (se `validos` vier) qualquer
    valor fora da lista branca — nada daqui chega perto de f-string de SQL sem
    passar por esse filtro."""
    bruto = (request.args.get(nome) or "").strip()
    if not bruto:
        return []
    itens = [p.strip() for p in bruto.split(",") if p.strip()]
    return [i for i in itens if i in validos] if validos else itens


def _arg_mes_idx(nome):
    """'2026-03' -> ano*12+ordem, o mesmo índice linear de monthIndex()/
    _parcelamentos_do_mes. None quando ausente ou malformado (filtro ignorado)."""
    v = (request.args.get(nome) or "").strip()
    if not v:
        return None
    try:
        ano, mes = (int(p) for p in v.split("-", 1))
    except ValueError:
        return None
    return ano * 12 + mes if 1 <= mes <= 12 else None


def _arg_float(nome):
    """Aceita as duas grafias que o campo de valor pode produzir: '1500.50' (o que
    um <input type=number> manda) e '1.500,50' (o que se digita num teclado pt-BR,
    que é por isso que os campos de faixa de valor da Busca são type=text — um
    type=number descarta a vírgula e devolve string vazia, e o filtro sumia sem
    avisar).

    O caso ambíguo é UM ponto sozinho: '1.500' é mil e quinhentos, '1.50' é um e
    meio. Três dígitos depois do ponto = separador de milhar, é a convenção que
    acerta em praticamente todo valor real."""
    v = (request.args.get(nome) or "").strip().replace("R$", "").replace(" ", "")
    if not v:
        return None
    if "," in v:
        v = v.replace(".", "").replace(",", ".")
    elif v.count(".") > 1 or (v.count(".") == 1 and len(v.rsplit(".", 1)[1]) == 3):
        v = v.replace(".", "")
    try:
        return float(v)
    except ValueError:
        return None


def _cond_texto(termo, colunas):
    """(sql, params) pra 'qualquer uma dessas colunas contém o termo'. COLLATE
    NOCASE só normaliza ASCII no sqlite — 'Alimentação' casa 'aliment' mas não
    'ALIMENTAÇÃO'; é a mesma limitação que /api/lancamentos/busca já tinha e não
    vale um índice unaccent pra 470 linhas."""
    like = f"%{termo}%"
    frag = " OR ".join(f"IFNULL({c},'') LIKE ? COLLATE NOCASE" for c in colunas)
    return f"({frag})", [like] * len(colunas)


def _ordenar_sql(ordem, col_ano, col_ordem, col_valor, col_texto, col_id):
    return {
        "data_desc": f"{col_ano} DESC, {col_ordem} DESC, {col_id} DESC",
        "data_asc": f"{col_ano} ASC, {col_ordem} ASC, {col_id} ASC",
        "valor_desc": f"{col_valor} DESC",
        "valor_asc": f"{col_valor} ASC",
        "az": f"{col_texto} COLLATE NOCASE ASC",
    }.get(ordem, f"{col_ano} DESC, {col_ordem} DESC, {col_id} DESC")


def _fatiar(rows, limite):
    """Corta em `limite` e diz se sobrou coisa — a tela avisa em vez de mostrar
    um total que não bate com a lista exibida."""
    itens = [dict(r) for r in rows[:limite]]
    return itens, len(rows) > limite


@app.route("/api/busca/opcoes")
def busca_opcoes():
    """Valores que EXISTEM hoje no banco, pros dropdowns da tela de Busca. Sai do
    banco em vez de categorias.js de propósito: o catálogo do front é a lista de
    sugestões pra criar coisa nova, e filtrar por uma categoria que ninguém usou
    devolveria zero resultado sem explicação. Aqui, se está no dropdown, tem
    linha."""
    db = get_db()

    def distintos(sql):
        return [r[0] for r in db.execute(sql).fetchall() if (r[0] or "").strip()]

    periodo = db.execute("SELECT MIN(ano) mi, MAX(ano) ma FROM months").fetchone()
    # Quanto existe pra buscar, por fonte — a tela mostra isso enquanto nenhum
    # filtro foi posto, em vez de despejar as 550 linhas de tudo.
    def quantos(tabela):
        return db.execute(f"SELECT COUNT(*) c FROM {tabela}").fetchone()["c"]

    return jsonify({
        "totais": {
            "lancamentos": quantos("lancamentos"), "ativos": quantos("ativos"),
            "compras": quantos("compras_vendas"), "equipamentos": quantos("equipamentos"),
        },
        "categorias": {
            "lancamentos": distintos("SELECT DISTINCT categoria FROM lancamentos ORDER BY categoria COLLATE NOCASE"),
            "ativos": distintos("SELECT DISTINCT categoria FROM ativos ORDER BY categoria COLLATE NOCASE"),
            "compras": distintos("SELECT DISTINCT categoria FROM compras_vendas ORDER BY categoria COLLATE NOCASE"),
            "equipamentos": distintos("SELECT DISTINCT categoria FROM equipamentos ORDER BY categoria COLLATE NOCASE"),
        },
        "formas": distintos("SELECT DISTINCT forma_pagamento FROM lancamentos ORDER BY forma_pagamento COLLATE NOCASE"),
        "bancos": distintos("SELECT DISTINCT banco FROM lancamentos ORDER BY banco COLLATE NOCASE"),
        "ano_min": periodo["mi"], "ano_max": periodo["ma"],
    })


def _busca_lancamentos(db, f):
    where = ["1=1"]
    params = []
    if f["q"]:
        # descricao_original entra na busca porque é o texto EXATO da fatura: um
        # item renomeado à mão ("MLP *KaBuM" -> "Macbook Pro") continua achável
        # pelo nome que apareceu no extrato.
        frag, p = _cond_texto(f["q"], ["l.descricao", "l.categoria", "l.descricao_original", "l.banco"])
        where.append(frag)
        params += p
    if f["tipos"]:
        where.append(f"l.tipo IN ({','.join('?' * len(f['tipos']))})")
        params += f["tipos"]
    if f["idx_de"] is not None:
        where.append("(m.ano*12+m.ordem) >= ?")
        params.append(f["idx_de"])
    if f["idx_ate"] is not None:
        where.append("(m.ano*12+m.ordem) <= ?")
        params.append(f["idx_ate"])
    if f["vmin"] is not None:
        where.append("l.valor >= ?")
        params.append(f["vmin"])
    if f["vmax"] is not None:
        where.append("l.valor <= ?")
        params.append(f["vmax"])
    if f["categoria"]:
        where.append("l.categoria = ?")
        params.append(f["categoria"])
    if f["forma"]:
        # NULL vale "Boleto" (padrão histórico, ver pagamento-formas.js): sem esse
        # IFNULL, filtrar por Boleto devolveria 1 linha de 470.
        where.append("IFNULL(NULLIF(l.forma_pagamento,''),'Boleto') = ?")
        params.append(f["forma"])
    if f["banco"]:
        where.append("l.banco = ?")
        params.append(f["banco"])
    if f["status"]:
        # Os quatro status são mutuamente exclusivos (atrasado não é um "pendente
        # vencido" que aparece nos dois) — marcar dois no filtro é OU entre eles.
        mapa = {
            "cancelado": "l.cancelado=1",
            "pago": "(l.pago=1 AND l.cancelado=0)",
            "atrasado": SQL_ATRASADO,
            "pendente": f"(l.pago=0 AND l.cancelado=0 AND NOT {SQL_ATRASADO})",
        }
        where.append("(" + " OR ".join(mapa[s] for s in f["status"]) + ")")

    ordem_sql = _ordenar_sql(f["ordem"], "m.ano", "m.ordem", "l.valor", "l.descricao", "l.id")
    rows = db.execute(
        f"""SELECT l.*, m.nome AS mes_nome, m.ano AS mes_ano, m.ordem AS mes_ordem,
                   {SQL_ATRASADO} AS atrasado
            FROM lancamentos l JOIN months m ON m.id = l.month_id
            WHERE {' AND '.join(where)} ORDER BY {ordem_sql}""",
        params,
    ).fetchall()
    return rows


def _busca_compras(db, f):
    where = ["1=1"]
    params = []
    if f["q"]:
        frag, p = _cond_texto(f["q"], ["cv.item", "cv.categoria", "cv.obs", "cv.item_original", "cv.comprador"])
        where.append(frag)
        params += p
    if f["idx_de"] is not None:
        where.append("(mo.ano*12+mo.ordem) >= ?")
        params.append(f["idx_de"])
    if f["idx_ate"] is not None:
        where.append("(mo.ano*12+mo.ordem) <= ?")
        params.append(f["idx_ate"])
    if f["vmin"] is not None:
        where.append("(IFNULL(cv.qtd,1)*IFNULL(cv.valor_unit,0)) >= ?")
        params.append(f["vmin"])
    if f["vmax"] is not None:
        where.append("(IFNULL(cv.qtd,1)*IFNULL(cv.valor_unit,0)) <= ?")
        params.append(f["vmax"])
    if f["categoria"]:
        where.append("cv.categoria = ?")
        params.append(f["categoria"])

    # qtd*valor_unit, sem o imposto — é a mesma conta de confirmar_venda() e das
    # telas de Compras; imposto vai junto no JSON pra quem quiser exibir.
    ordem_sql = _ordenar_sql(f["ordem"], "IFNULL(mo.ano,0)", "IFNULL(mo.ordem,0)", "valor", "cv.item", "cv.id")
    return db.execute(
        f"""SELECT cv.*, mo.nome AS mes_nome, mo.ano AS mes_ano, mo.ordem AS mes_ordem,
                   (IFNULL(cv.qtd,1)*IFNULL(cv.valor_unit,0)) AS valor
            FROM compras_vendas cv LEFT JOIN months mo ON mo.id = cv.month_id
            WHERE {' AND '.join(where)} ORDER BY {ordem_sql}""",
        params,
    ).fetchall()


def _busca_equipamentos(db, f):
    where = ["1=1"]
    params = []
    if f["q"]:
        frag, p = _cond_texto(f["q"], ["e.item", "e.categoria", "e.obs", "e.descricao", "e.marca",
                                       "e.modelo", "e.numero_serie", "e.loja", "e.local"])
        where.append(frag)
        params += p
    # Mesma regra de valor_item_inventario (valor atual manda; sem ele, o de compra).
    if f["vmin"] is not None:
        where.append(f"({SQL_VALOR_EQUIP}) >= ?")
        params.append(f["vmin"])
    if f["vmax"] is not None:
        where.append(f"({SQL_VALOR_EQUIP}) <= ?")
        params.append(f["vmax"])
    if f["categoria"]:
        where.append("e.categoria = ?")
        params.append(f["categoria"])

    # Sem mês: as ordens por data caem em alfabética, senão "mais recente" seria
    # ordem de id, que não significa nada aqui.
    ordem_sql = {
        "valor_desc": "valor DESC", "valor_asc": "valor ASC",
    }.get(f["ordem"], "e.categoria COLLATE NOCASE, e.item COLLATE NOCASE")
    return db.execute(
        f"""SELECT e.*, ({SQL_VALOR_EQUIP}) AS valor
            FROM equipamentos e WHERE {' AND '.join(where)} ORDER BY {ordem_sql}""",
        params,
    ).fetchall()


def _valor_exibido_ativo(comp):
    """Valor do ativo no mês + se ele é uma estimativa (o saldo de abertura, porque o
    mês ainda não foi fechado).

    O fallback em si vive dentro de compute_ativo_mensal agora — `valor_efetivo` já
    vem com o saldo de abertura quando não há valor final lançado, e um ativo
    resgatado já vem zerado de lá (encerrado_month_id). Aqui sobrou só distinguir os
    dois pro rótulo da tela, comparando com o valor final de fato lançado."""
    return comp.get("valor_efetivo") or 0, bool(comp.get("valor_estimado"))


def _busca_ativos(db, f):
    """Ativos casam pelo cadastro (nome/ticker/instituição/categoria), mas o VALOR
    vem do snapshot mensal mais recente dentro do período pedido — é isso que faz
    "ativos acima de X entre janeiro e março" significar alguma coisa. Ativo sem
    snapshot no período fica de fora quando há período; sem período, entra
    valendo 0 (existe na carteira, nunca teve posição lançada)."""
    # `months` é semeado 12 meses à frente, então "snapshot mais recente" sem teto
    # cai numa linha de mês que ainda não aconteceu (dezembro nasce zerado) e a
    # carteira inteira aparece valendo quase nada. Sem teto pedido, o teto é o mês
    # corrente — a posição de hoje, o mesmo mês que Dashboard e Carteira mostram.
    hoje = date.today()
    idx_ate = f["idx_ate"] if f["idx_ate"] is not None else hoje.year * 12 + hoje.month
    ativos = db.execute("SELECT * FROM ativos ORDER BY ordem, nome").fetchall()
    itens = []
    for a in ativos:
        if f["categoria"] and (a["categoria"] or "") != f["categoria"]:
            continue
        if f["q"]:
            alvo = " ".join(str(a[c] or "") for c in
                            ("nome", "categoria", "ticker", "instituicao", "indexador", "observacoes", "tipo_fundo"))
            if f["q"].lower() not in alvo.lower():
                continue

        sql = """SELECT am.*, mo.id AS m_id, mo.nome AS mes_nome, mo.ano AS mes_ano, mo.ordem AS mes_ordem
                 FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id WHERE am.ativo_id=?"""
        params = [a["id"]]
        if f["idx_de"] is not None:
            sql += " AND (mo.ano*12+mo.ordem) >= ?"
            params.append(f["idx_de"])
        sql += " AND (mo.ano*12+mo.ordem) <= ?"
        params.append(idx_ate)
        sql += " ORDER BY mo.ano DESC, mo.ordem DESC LIMIT 1"
        snap = db.execute(sql, params).fetchone()

        if snap:
            month = db.execute("SELECT * FROM months WHERE id=?", (snap["m_id"],)).fetchone()
            comp = compute_ativo_mensal(db, a, month, snap)
            valor, estimado = _valor_exibido_ativo(comp)
            item = {
                "valor": valor, "estimado": estimado,
                "rendimento": renda_do_mes(comp),
                "valorizacao": valorizacao_do_mes(comp),
                "dividendos": comp.get("dividendos") or 0,
                "mes_nome": snap["mes_nome"], "mes_ano": snap["mes_ano"], "mes_ordem": snap["mes_ordem"],
            }
        elif f["idx_de"] is None:
            # Cadastrado na carteira, sem nenhuma posição lançada até aqui. Some da
            # lista se o usuário pediu um período de início — ali a pergunta é "o
            # que eu tinha naquele intervalo", e a resposta pra este ativo é nada.
            valor = 0
            item = {"valor": 0, "estimado": False, "rendimento": 0, "dividendos": 0,
                    "mes_nome": None, "mes_ano": None, "mes_ordem": None}
        else:
            continue

        if f["vmin"] is not None and valor < f["vmin"]:
            continue
        if f["vmax"] is not None and valor > f["vmax"]:
            continue
        item.update(id=a["id"], nome=a["nome"], tipo=a["tipo"], categoria=a["categoria"],
                    ticker=a["ticker"], instituicao=a["instituicao"], indexador=a["indexador"],
                    percentual=a["percentual"], status=a["status"], data_vencimento=a["data_vencimento"],
                    grupo=grupo_do_ativo(a))
        itens.append(item)

    chaves = {
        "valor_desc": lambda i: -(i["valor"] or 0),
        "valor_asc": lambda i: i["valor"] or 0,
        "az": lambda i: (i["nome"] or "").lower(),
        "data_desc": lambda i: -((i["mes_ano"] or 0) * 12 + (i["mes_ordem"] or 0)),
        "data_asc": lambda i: (i["mes_ano"] or 0) * 12 + (i["mes_ordem"] or 0),
    }
    itens.sort(key=chaves.get(f["ordem"], chaves["data_desc"]))
    return itens


@app.route("/api/busca")
def busca_global():
    f = {
        "q": (request.args.get("q") or "").strip(),
        "fontes": _arg_lista("fontes", FONTES_BUSCA) or list(FONTES_BUSCA),
        "tipos": _arg_lista("tipos", TIPOS_LANCAMENTO),
        "status": _arg_lista("status", STATUS_BUSCA),
        "idx_de": _arg_mes_idx("de"),
        "idx_ate": _arg_mes_idx("ate"),
        "vmin": _arg_float("vmin"),
        "vmax": _arg_float("vmax"),
        "categoria": (request.args.get("categoria") or "").strip(),
        "forma": (request.args.get("forma") or "").strip(),
        "banco": (request.args.get("banco") or "").strip(),
        "ordem": request.args.get("ordem") if request.args.get("ordem") in ORDENS_BUSCA else "data_desc",
    }
    # de > ate seria um período vazio que devolve zero resultados sem explicar por
    # quê; trocar os dois é o que o usuário quis dizer.
    if f["idx_de"] is not None and f["idx_ate"] is not None and f["idx_de"] > f["idx_ate"]:
        f["idx_de"], f["idx_ate"] = f["idx_ate"], f["idx_de"]
    if f["vmin"] is not None and f["vmax"] is not None and f["vmin"] > f["vmax"]:
        f["vmin"], f["vmax"] = f["vmax"], f["vmin"]

    db = get_db()
    limite = request.args.get("limite", type=int) or LIMITE_BUSCA
    resposta = {"filtros": {k: v for k, v in f.items()}, "limite": limite}

    if "lancamentos" in f["fontes"]:
        rows = _busca_lancamentos(db, f)
        itens, truncado = _fatiar(rows, limite)
        # Totais sobre TODAS as linhas que casaram (rows), não sobre a fatia
        # exibida — um resumo que só somasse a página seria um número errado
        # apresentado como certo. Cancelado fica fora: vale R$ 0 no app inteiro.
        validos = [r for r in rows if not r["cancelado"]]
        por_tipo = {t: 0.0 for t in TIPOS_LANCAMENTO}
        por_categoria = {}
        por_mes = {}
        for r in validos:
            v = r["valor"] or 0
            por_tipo[r["tipo"]] += v
            cat = (r["categoria"] or "").strip() or "Sem categoria"
            c = por_categoria.setdefault(cat, {"categoria": cat, "total": 0.0, "qtd": 0})
            c["total"] += v
            c["qtd"] += 1
            chave = r["mes_ano"] * 12 + r["mes_ordem"]
            mm = por_mes.setdefault(chave, {"ano": r["mes_ano"], "ordem": r["mes_ordem"],
                                            "nome": r["mes_nome"], "total": 0.0, "qtd": 0})
            mm["total"] += v if r["tipo"] == "entrada" else -v
            mm["qtd"] += 1
        entradas = por_tipo["entrada"]
        # Saídas = boleto + cartão + assinatura. DIFERE de api_dashboard() de
        # propósito: lá a parcela do mês entra; aqui compras são fonte própria da
        # busca e contá-las de novo duplicaria o item (ver o cabeçalho da seção).
        saidas = por_tipo["boleto"] + por_tipo["cartao"] + por_tipo["assinatura"]
        resposta["lancamentos"] = {
            "itens": itens, "qtd": len(rows), "truncado": truncado,
            "qtd_cancelados": len(rows) - len(validos),
            "entradas": entradas, "saidas": saidas, "saldo": entradas - saidas,
            "por_tipo": por_tipo,
            "por_categoria": sorted(por_categoria.values(), key=lambda c: -c["total"]),
            "por_mes": [por_mes[k] for k in sorted(por_mes)],
        }

    if "ativos" in f["fontes"]:
        todos = _busca_ativos(db, f)
        itens, truncado = _fatiar(todos, limite)
        resposta["ativos"] = {
            "itens": itens, "qtd": len(todos), "truncado": truncado,
            "total": sum(i["valor"] or 0 for i in todos),
            "rendimento": sum(i["rendimento"] or 0 for i in todos),
        }

    if "compras" in f["fontes"]:
        rows = _busca_compras(db, f)
        itens, truncado = _fatiar(rows, limite)
        resposta["compras"] = {
            "itens": itens, "qtd": len(rows), "truncado": truncado,
            "total": sum(r["valor"] or 0 for r in rows),
            "total_compras": sum(r["valor"] or 0 for r in rows if r["tipo"] == "compra"),
            "total_vendas": sum(r["valor"] or 0 for r in rows if r["tipo"] == "venda"),
        }

    if "equipamentos" in f["fontes"]:
        rows = _busca_equipamentos(db, f)
        itens, truncado = _fatiar(rows, limite)
        resposta["equipamentos"] = {
            "itens": itens, "qtd": len(rows), "truncado": truncado,
            "total": sum(r["valor"] or 0 for r in rows),
            # Ver item 3 do cabeçalho: equipamento não tem mês, então o filtro de
            # período não passou por aqui. A tela avisa em vez de deixar parecer
            # que passou.
            "periodo_ignorado": f["idx_de"] is not None or f["idx_ate"] is not None,
        }

    resposta["qtd_total"] = sum(resposta[k]["qtd"] for k in FONTES_BUSCA if k in resposta)
    return jsonify(resposta)

def deslocar_um_mes(data_iso, ano_destino, ordem_destino):
    """Reaproveita o DIA de uma data (ex: '2026-07-10') no mês/ano de destino — usado ao
    copiar um lançamento pro mês seguinte. Clampa pro último dia do mês se ele for menor
    (ex: dia 31 copiado pra um fevereiro vira 28/29)."""
    if not data_iso:
        return None
    try:
        dia = datetime.strptime(data_iso, "%Y-%m-%d").date().day
    except ValueError:
        return None
    ultimo_dia = calendar.monthrange(ano_destino, ordem_destino)[1]
    return date(ano_destino, ordem_destino, min(dia, ultimo_dia)).isoformat()


@app.route("/api/lancamentos/copiar_mes_anterior", methods=["POST"])
def copiar_lancamentos_mes_anterior():
    """Copia os lançamentos do mês anterior (entrada/cartão/assinatura anual) pro mês
    informado — pulando qualquer tipo que o mês destino já tenha, pra nunca duplicar.
    Boleto e assinatura mensal NÃO passam por aqui — são geridos por
    /api/lancamentos/gerar_fixos_do_mes, que sabe encadear por item e respeitar
    cancelamento; este endpoint não tem esse conceito e duplicaria/ressuscitaria item
    cancelado se continuasse copiando esses dois tipos.

    Assinatura BIENAL de propósito NÃO entra aqui (mesmo já tendo o mesmo risco
    latente que 'anual' tem, fora do escopo consertar agora): copiar do mês anterior
    literal, se aplicado a algo que só deveria repetir a cada 2 anos, duplicaria a
    linha em TODO mês intermediário se o botão 'copiar mês anterior' fosse clicado
    repetidamente ao longo dos 24 meses — exatamente o bug de assinatura fantasma que
    ano_vencimento/periodicidade='bienal' foi criado pra evitar. Não "conserte" isso
    aqui sem querer."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    db = get_db()
    mes = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not mes:
        return jsonify({"ok": False, "error": "mês não encontrado"}), 404

    ordem_ant, ano_ant = mes["ordem"] - 1, mes["ano"]
    if ordem_ant == 0:
        ordem_ant, ano_ant = 12, ano_ant - 1
    anterior = db.execute("SELECT id FROM months WHERE ano=? AND ordem=?", (ano_ant, ordem_ant)).fetchone()
    if not anterior:
        return jsonify({"ok": True, "copiados": 0, "tipos": [], "aviso": "mês anterior não existe"})

    tipos_existentes = {
        r["tipo"] for r in db.execute(
            "SELECT DISTINCT tipo FROM lancamentos WHERE month_id=? AND tipo IN ('entrada','cartao')", (month_id,)
        ).fetchall()
    }
    tem_assinatura_anual = db.execute(
        "SELECT COUNT(*) c FROM lancamentos WHERE month_id=? AND tipo='assinatura' AND periodicidade='anual'",
        (month_id,),
    ).fetchone()["c"] > 0

    origem = db.execute(
        """SELECT * FROM lancamentos WHERE month_id=?
           AND (tipo IN ('entrada','cartao') OR (tipo='assinatura' AND periodicidade='anual' AND encerrado_apos=0))""",
        (anterior["id"],),
    ).fetchall()
    copiados, tipos_copiados = 0, set()
    for r in origem:
        if r["tipo"] == "assinatura":
            if tem_assinatura_anual:
                continue
        elif r["tipo"] in tipos_existentes:
            continue
        db.execute(
            """INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor, periodicidade, data_vencimento)
               VALUES (?,?,?,?,?,?,?)""",
            (month_id, r["tipo"], r["categoria"], r["descricao"], r["valor"], r["periodicidade"],
             deslocar_um_mes(r["data_vencimento"], mes["ano"], mes["ordem"])),
        )
        copiados += 1
        tipos_copiados.add(r["tipo"])
    db.commit()
    return jsonify({"ok": True, "copiados": copiados, "tipos": sorted(tipos_copiados)})


def _chave_recorrente(tipo, descricao):
    """Identidade de 'mesmo item recorrente' entre meses: tipo + descrição normalizada.
    Categoria fica de fora de propósito — reclassificar a categoria de um item não deve
    quebrar a cadeia (senão o próximo mês gerado ressuscitaria uma cópia com a categoria
    antiga)."""
    return (tipo, (descricao or "").strip().lower())


def _gerar_fixos_do_mes_core(db, month_id):
    """Miolo de gerar_fixos_do_mes (ver docstring da rota abaixo) — extraído pra
    função reaproveitável porque o resumo mensal do Telegram (montar_resumo_mensal)
    também precisa encadear o mês seguinte antes de listar 'contas que vêm', sem
    duplicar essa lógica de encadeamento. Devolve o mesmo dict que a rota HTTP expõe."""
    alvo = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not alvo:
        return {"ok": False, "error": "mês não encontrado"}

    hoje = date.today()
    mes_atual = db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (hoje.year, hoje.month)).fetchone()
    if not mes_atual:
        return {"ok": True, "gerados": 0, "motivo": "mês atual (calendário) ainda não cadastrado"}
    if (alvo["ano"], alvo["ordem"]) < (mes_atual["ano"], mes_atual["ordem"]):
        return {"ok": True, "gerados": 0, "motivo": "não gera retroativamente pra mês passado"}

    meses = db.execute("SELECT * FROM months ORDER BY ano, ordem").fetchall()
    meses_ate_alvo = [m for m in meses if (m["ano"], m["ordem"]) <= (alvo["ano"], alvo["ordem"])]
    ids = [m["id"] for m in meses_ate_alvo]
    if not ids:
        return {"ok": True, "gerados": 0}

    placeholders = ",".join("?" for _ in ids)
    rows = db.execute(
        f"""SELECT * FROM lancamentos WHERE month_id IN ({placeholders})
            AND (tipo='boleto' OR (tipo='assinatura' AND periodicidade='mensal'))
            ORDER BY id""",
        ids,
    ).fetchall()
    por_mes = {}
    for r in rows:
        # em empate (duas linhas com a mesma identidade no mesmo mês), a de menor id
        # vence pra fins de cadeia — setdefault só grava a primeira vista (ORDER BY id).
        por_mes.setdefault(r["month_id"], {}).setdefault(_chave_recorrente(r["tipo"], r["descricao"]), r)

    estado = {}
    gerados = 0
    pausadas = {r["chave"] for r in db.execute("SELECT chave FROM assinatura_estado WHERE estado='pausada'")}
    for m in meses_ate_alvo:
        existentes = por_mes.get(m["id"], {})
        is_passado = (m["ano"], m["ordem"]) < (mes_atual["ano"], mes_atual["ordem"])
        for ident in set(estado) | set(existentes):
            if ident in existentes:
                row = existentes[ident]
                if not row["cancelado"]:
                    estado[ident] = dict(row)
                # cancelado=1 neste mês: já existe uma linha real (não gera nada aqui),
                # mas o estado NÃO avança — o próximo mês continua a partir do último
                # valor não-cancelado, como se este mês tivesse sido pulado no cálculo.
                if row["encerrado_apos"]:
                    # Última ocorrência antes de um "excluir a partir daqui" — usa este
                    # mês normalmente (linha acima), mas não carrega mais nada pra frente.
                    estado.pop(ident, None)
            elif not is_passado:
                prev = estado.get(ident)
                if prev and ident[0] == "assinatura" and ident[1] in pausadas:
                    prev = None  # pausada: não gera previsão até reativar
                if prev:
                    db.execute(
                        """INSERT INTO lancamentos
                           (month_id, tipo, categoria, descricao, valor, periodicidade, dia_vencimento, forma_pagamento, cancelado)
                           VALUES (?,?,?,?,?,?,?,?,0)""",
                        (m["id"], prev["tipo"], prev["categoria"], prev["descricao"],
                         prev["valor_recorrente"] if prev.get("valor_recorrente") is not None else prev["valor"],
                         prev["periodicidade"], prev["dia_vencimento"], prev["forma_pagamento"]),
                    )
                    estado[ident] = {**prev, "valor": prev["valor_recorrente"] if prev.get("valor_recorrente") is not None else prev["valor"], "valor_recorrente": None}
                    if m["id"] == month_id:
                        gerados += 1
            # mês passado sem linha real pra esse item: não insere nada, e o estado
            # simplesmente não avança pra esse mês (segue valendo o último real conhecido).
    db.commit()
    return {"ok": True, "gerados": gerados, "month_id": month_id}


def _gerar_fixos_mes_corrente(db):
    hoje = date.today()
    m = db.execute("SELECT id FROM months WHERE ano=? AND ordem=?", (hoje.year, hoje.month)).fetchone()
    if m:
        try:
            _gerar_fixos_do_mes_core(db, m["id"])
        except sqlite3.Error:
            app.logger.exception("gerar fixos do mês corrente")


@app.route("/api/lancamentos/gerar_fixos_do_mes", methods=["POST"])
def gerar_fixos_do_mes():
    """Gera automaticamente, pro mês informado, cada boleto/assinatura-mensal que já
    existia em algum mês anterior — copiando o último valor conhecido (encadeado por
    _chave_recorrente). Assinatura anual nunca passa por aqui (continua manual, via
    /api/lancamentos/copiar_mes_anterior).

    'cancelado' aqui é só "esconde esse mês específico dos totais" (ver soma() no
    dashboard e os totais de Gastos Fixos/Saídas no front) — NÃO interrompe a cadeia:
    um mês cancelado não atualiza o valor "atual" da cadeia, então o mês seguinte
    continua a partir do último valor não-cancelado, como se aquele mês só tivesse sido
    pulado no cálculo. 'encerrado_apos' é o oposto: marca a última ocorrência real de um
    item quando ele é "excluído a partir daqui" (ver deletar_fixo_geral) — depois de usar
    esse mês normalmente, o estado da cadeia é descartado, então nenhum mês seguinte
    volta a ser gerado a partir dele, mas os meses anteriores continuam intactos.

    Guarda de segurança: só gera do mês atual (calendário) em diante — meses passados
    nunca recebem linha nova daqui, mesmo que existam buracos na cadeia entre a última
    ocorrência real de um item e o mês atual. Sem essa guarda, a primeira chamada
    percorreria todo o histórico já cadastrado preenchendo buracos de uma vez, mudando
    totais de meses passados (Dashboard) sem aviso.

    Fina wrapper HTTP em cima de _gerar_fixos_do_mes_core (ver acima) — o miolo é
    reaproveitado pelo resumo mensal do Telegram, que precisa do mesmo encadeamento
    sem passar por uma request HTTP."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    db = get_db()
    resultado = _gerar_fixos_do_mes_core(db, month_id)
    status = 404 if resultado.get("error") == "mês não encontrado" else 200
    return jsonify(resultado), status


@app.route("/api/lancamentos/historico")
def lancamentos_historico():
    """Linha do tempo de um boleto/assinatura ao longo de todos os meses/anos cadastrados
    — mesma identidade usada em gerar_fixos_do_mes (tipo + descrição normalizada).
    Cada item já vem com 'mudou' (valor diferente do mês anterior na lista) e 'delta'."""
    lanc_id = request.args.get("id", type=int)
    db = get_db()
    base = db.execute("SELECT * FROM lancamentos WHERE id=?", (lanc_id,)).fetchone()
    if not base:
        return jsonify([])
    chave = _chave_recorrente(base["tipo"], base["descricao"])
    rows = db.execute(
        """SELECT l.*, m.nome as mes_nome, m.ano as mes_ano, m.ordem as mes_ordem
           FROM lancamentos l JOIN months m ON m.id = l.month_id
           WHERE l.tipo=? ORDER BY m.ano, m.ordem, l.id""",
        (base["tipo"],),
    ).fetchall()
    itens = [dict(r) for r in rows if _chave_recorrente(r["tipo"], r["descricao"]) == chave]
    anterior = None
    for it in itens:
        it["mudou"] = anterior is not None and it["valor"] != anterior
        it["delta"] = (it["valor"] - anterior) if anterior is not None else None
        anterior = it["valor"]
    return jsonify(itens)


def _linhas_da_serie(db, lanc_id):
    base = db.execute("SELECT * FROM lancamentos WHERE id=?", (lanc_id,)).fetchone()
    if not base:
        return None, []
    chave = _chave_recorrente(base["tipo"], base["descricao"])
    rows = db.execute(
        """SELECT l.*, m.ano m_ano, m.ordem m_ordem FROM lancamentos l JOIN months m ON m.id = l.month_id
           WHERE l.tipo=? ORDER BY m.ano, m.ordem, l.id""", (base["tipo"],)).fetchall()
    return base, [r for r in rows if _chave_recorrente(r["tipo"], r["descricao"]) == chave]


@app.route("/api/lancamentos/serie/<int:lanc_id>", methods=["PUT"])
def renomear_serie(lanc_id):
    """Renomeia TODAS as linhas da série (mesma identidade de gerar_fixos_do_mes).
    Renomear só uma quebraria a cadeia: o mês seguinte geraria o nome antigo."""
    nome = (request.get_json(force=True).get("descricao") or "").strip()[:200]
    if not nome:
        return jsonify({"ok": False, "error": "nome vazio"}), 400
    db = get_db()
    _, linhas = _linhas_da_serie(db, lanc_id)
    if not linhas:
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    db.executemany("UPDATE lancamentos SET descricao=? WHERE id=?", [(nome, r["id"]) for r in linhas])
    db.commit()
    return jsonify({"ok": True, "alterados": len(linhas)})


@app.route("/api/lancamentos/serie/<int:lanc_id>/mes/<int:month_id>", methods=["POST"])
def marcar_mes_da_serie(lanc_id, month_id):
    """Liga/desliga a cobrança da série num mês (o calendário da assinatura).
    Ligado = existe a linha do mês e ela não está cancelada. Desligar marca
    cancelado=1 em vez de apagar: num mês corrente ou futuro, sem linha, a geração
    automática (gerar_fixos_do_mes) a recriaria, e cancelado é justamente o "esconde
    só este mês" que não quebra a cadeia. Ligar reativa a linha ou cria uma copiando
    a cobrança mais próxima da série."""
    ativo = bool(request.get_json(force=True).get("ativo"))
    db = get_db()
    base, linhas = _linhas_da_serie(db, lanc_id)
    alvo = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not base or not alvo:
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    do_mes = [r for r in linhas if r["month_id"] == month_id]
    if do_mes:
        db.executemany("UPDATE lancamentos SET cancelado=? WHERE id=?", [(0 if ativo else 1, r["id"]) for r in do_mes])
    else:
        idx = alvo["ano"] * 12 + alvo["ordem"]
        perto = min(linhas, key=lambda r: abs(r["m_ano"] * 12 + r["m_ordem"] - idx))
        hoje = date.today()
        futuro = (alvo["ano"], alvo["ordem"]) >= (hoje.year, hoje.month)
        # Mês passado sem linha já está desligado; corrente/futuro sem linha leva uma
        # cancelada, senão a geração automática o ligaria de novo.
        if ativo or futuro:
            db.execute(
                """INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor, periodicidade,
                       dia_vencimento, forma_pagamento, banco, cancelado) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (month_id, perto["tipo"], perto["categoria"], perto["descricao"], perto["valor"],
                 perto["periodicidade"], perto["dia_vencimento"], perto["forma_pagamento"], perto["banco"],
                 0 if ativo else 1))
    if ativo:
        # Ligar um mês depois do corte reativa a série dali em diante.
        idx = alvo["ano"] * 12 + alvo["ordem"]
        db.executemany("UPDATE lancamentos SET encerrado_apos=0 WHERE id=?",
                       [(r["id"],) for r in linhas if r["encerrado_apos"] and r["m_ano"] * 12 + r["m_ordem"] < idx])
    db.commit()
    return jsonify({"ok": True})


@app.route("/api/lancamentos/fixo/<int:lanc_id>", methods=["DELETE"])
def deletar_fixo_geral(lanc_id):
    """Remove um gasto fixo (boleto/assinatura) a partir do mês da linha informada
    (inclusive) em diante — apaga essa linha e qualquer mês futuro já gerado, mas NUNCA
    mexe em meses anteriores a esse (histórico/totais passados ficam intactos). Diferente
    do DELETE genérico de /api/lancamentos/<id> (usado em Entradas/Saídas/Compras, que só
    apaga a linha em si, sem esse efeito 'em diante').

    Se sobrar alguma ocorrência anterior, marca a mais recente delas com
    encerrado_apos=1 — sem isso, a próxima vez que gerar_fixos_do_mes rodasse pro mês
    atual (ou além), o item ressuscitaria sozinho puxando o valor de antes da exclusão.
    Pra só esconder o valor de UM mês (mantendo tudo mais intacto, inclusive meses
    seguintes), use PUT cancelado=1 naquele mês em vez deste DELETE.

    ?a_partir=<month_id> é o "Cancelar assinatura" da tela: o corte vem desse mês (o
    primeiro SEM cobrança) em vez do mês da linha — a linha só diz qual é o item, e o
    mês do corte pode ainda nem ter linha gerada."""
    db = get_db()
    base = db.execute(
        """SELECT l.*, m.ano as m_ano, m.ordem as m_ordem FROM lancamentos l
           JOIN months m ON m.id = l.month_id WHERE l.id=?""",
        (lanc_id,),
    ).fetchone()
    if not base:
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    chave = _chave_recorrente(base["tipo"], base["descricao"])
    alvo_idx = (base["m_ano"], base["m_ordem"])
    a_partir = request.args.get("a_partir", type=int)
    if a_partir:
        corte = db.execute("SELECT ano, ordem FROM months WHERE id=?", (a_partir,)).fetchone()
        if not corte:
            return jsonify({"ok": False, "error": "mês não encontrado"}), 404
        alvo_idx = (corte["ano"], corte["ordem"])

    rows = db.execute(
        """SELECT l.*, m.ano as m_ano, m.ordem as m_ordem FROM lancamentos l
           JOIN months m ON m.id = l.month_id WHERE l.tipo=?""",
        (base["tipo"],),
    ).fetchall()
    mesmos = [r for r in rows if _chave_recorrente(r["tipo"], r["descricao"]) == chave]

    a_remover = [r["id"] for r in mesmos if (r["m_ano"], r["m_ordem"]) >= alvo_idx]
    anteriores = [r for r in mesmos if (r["m_ano"], r["m_ordem"]) < alvo_idx]

    if a_remover:
        placeholders = ",".join("?" for _ in a_remover)
        db.execute(f"DELETE FROM lancamentos WHERE id IN ({placeholders})", a_remover)

    if anteriores:
        ultimo = max(anteriores, key=lambda r: (r["m_ano"], r["m_ordem"]))
        db.execute("UPDATE lancamentos SET encerrado_apos=1 WHERE id=?", (ultimo["id"],))

    db.commit()
    return jsonify({"ok": True, "removidos": len(a_remover)})


@app.route("/api/lancamentos/fixo/<int:lanc_id>/renovar", methods=["POST"])
def renovar_fixo(lanc_id):
    """Cria a próxima ocorrência de uma assinatura anual/bienal já paga (pago=1) —
    botão '🔁 Gerar próxima cobrança' na tela de Assinaturas. Diferente de
    gerar_fixos_do_mes (que só encadeia mensal automaticamente todo mês), anual/
    bienal não nascem sozinhas: pago=1 travaria buscar_lancamentos_vencendo pra
    sempre (nunca mostra pago=1) sem alguém criar a linha do próximo ciclo — este
    endpoint é esse 'alguém', chamado manualmente pelo usuário.

    anual: mesmo dia/mês, na tabela `months` do ano seguinte ao da linha atual.
    bienal: mesmo dia/mês, ano_vencimento += 2 (a linha nova vai morar no `months` do
    ano de ano_vencimento, que é a referência de verdade — não o ano do month_id
    atual, que só reflete onde a cobrança de origem foi lançada)."""
    db = get_db()
    base = db.execute(
        """SELECT l.*, m.ano as m_ano FROM lancamentos l
           JOIN months m ON m.id = l.month_id WHERE l.id=?""",
        (lanc_id,),
    ).fetchone()
    if not base:
        return jsonify({"ok": False, "error": "não encontrado"}), 404
    if base["tipo"] != "assinatura" or base["periodicidade"] not in ("anual", "bienal"):
        return jsonify({"ok": False, "error": "só funciona pra assinatura anual ou bienal"}), 400
    if not base["pago"]:
        return jsonify({"ok": False, "error": "esta cobrança ainda não foi paga"}), 400
    if not base["dia_vencimento"] or not base["mes_vencimento"]:
        return jsonify({"ok": False, "error": "preencha dia e mês de vencimento antes de renovar"}), 400

    if base["periodicidade"] == "anual":
        ano_destino = base["m_ano"] + 1
        novo_ano_vencimento = None
    else:  # bienal
        if not base["ano_vencimento"]:
            return jsonify({"ok": False, "error": "preencha o ano de vencimento antes de renovar"}), 400
        ano_destino = base["ano_vencimento"] + 2
        novo_ano_vencimento = ano_destino

    mes_destino = db.execute(
        "SELECT * FROM months WHERE ano=? AND ordem=?", (ano_destino, base["mes_vencimento"])
    ).fetchone()
    if not mes_destino:
        return jsonify({"ok": False, "error": f"o ano {ano_destino} ainda não está cadastrado — crie o ano primeiro"}), 400

    ja_existe = db.execute(
        """SELECT 1 FROM lancamentos WHERE month_id=? AND tipo='assinatura' AND descricao=?""",
        (mes_destino["id"], base["descricao"]),
    ).fetchone()
    if ja_existe:
        return jsonify({"ok": False, "error": "a próxima cobrança já foi gerada"}), 400

    cur = db.execute(
        """INSERT INTO lancamentos
           (month_id, tipo, categoria, descricao, valor, periodicidade, dia_vencimento, mes_vencimento, ano_vencimento, forma_pagamento)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (mes_destino["id"], base["tipo"], base["categoria"], base["descricao"], base["valor"],
         base["periodicidade"], base["dia_vencimento"], base["mes_vencimento"], novo_ano_vencimento, base["forma_pagamento"]),
    )
    db.commit()
    return jsonify({"ok": True, "id": cur.lastrowid, "month_id": mes_destino["id"]})


@app.route("/api/lancamentos/resumo")
def lancamentos_resumo():
    """Soma por descrição ou categoria (ex: gasto total do ano por assinatura ou por boleto).
    tipo='despesas' é um atalho pra somar boleto+cartão+assinatura juntos — mesmo conjunto
    usado no gráfico "Despesas do mês/ano atual" (sem excluir assinatura mesmo que ela seja
    cobrada no cartão; mantém o mesmo critério que esse gráfico já usava)."""
    ano = request.args.get("ano", type=int)
    tipo = request.args.get("tipo", "assinatura")
    agrupar_por = request.args.get("agrupar_por", "descricao")
    if agrupar_por == "categoria":
        # cai pra descrição (e depois "(sem categoria)") quando a categoria está vazia —
        # mesmo fallback que o front já usa em renderGastosMesAtual.
        coluna = "COALESCE(NULLIF(l.categoria, ''), l.descricao, '(sem categoria)')"
    else:
        coluna = "l.descricao"
    db = get_db()
    if tipo == "despesas":
        where_tipo, params = "l.tipo IN ('boleto','cartao','assinatura')", [ano]
    else:
        where_tipo, params = "l.tipo=?", [ano, tipo]
    rows = db.execute(
        f"""SELECT {coluna} as descricao, COALESCE(SUM(l.valor),0) as total, COUNT(*) as qtd
           FROM lancamentos l JOIN months m ON m.id = l.month_id
           WHERE m.ano=? AND {where_tipo} AND l.cancelado=0
           GROUP BY {coluna} ORDER BY total DESC""",
        params,
    ).fetchall()
    return jsonify([dict(r) for r in rows])


def buscar_lancamentos_vencendo(dias_max=7):
    """Itens que vencem nos próximos `dias_max` dias, MAIS os já atrasados (sem limite pra
    trás — ficam aparecendo até serem marcados como pago) — não fica preso ao mês/ano que o
    usuário está navegando. Três caminhos: assinatura anual usa dia_vencimento +
    mes_vencimento (sem ano — repete todo ano, sempre pula pra próxima ocorrência
    futura, então não tem como ficar 'atrasada' aqui); assinatura bienal usa
    dia_vencimento + mes_vencimento + ano_vencimento, sendo o ano o da PRIMEIRA
    cobrança — pula de 2 em 2 anos até cair no futuro, pelo mesmo motivo da anual
    (cobrança automática não atrasa); boleto e assinatura mensal usam
    'dia_vencimento' combinado com o próprio mês do lançamento — nesse caso o
    vencimento é sempre dentro do mês do lançamento.
    Cancelado (cancelado=1) e já pago (pago=1) nunca aparecem aqui, nos três caminhos.
    Extraída de /api/lancamentos/vencendo pra ser reaproveitada pelo alerta do Telegram
    (mesma definição de 'vencendo' nos dois lugares, só o dias_max pode diferir)."""
    db = get_db()
    hoje = date.today()
    result = []

    rows_anuais = db.execute(
        """SELECT * FROM lancamentos WHERE tipo='assinatura' AND periodicidade='anual'
           AND cancelado=0 AND pago=0 AND dia_vencimento IS NOT NULL AND mes_vencimento IS NOT NULL"""
    ).fetchall()
    for r in rows_anuais:
        # Sem ano guardado — acha a próxima ocorrência (esse ano ou o que vem).
        dv = None
        for ano_candidato in (hoje.year, hoje.year + 1):
            ultimo_dia = calendar.monthrange(ano_candidato, r["mes_vencimento"])[1]
            candidato = date(ano_candidato, r["mes_vencimento"], min(r["dia_vencimento"], ultimo_dia))
            if (candidato - hoje).days >= 0:
                dv = candidato
                break
        if dv is None:
            continue
        dias = (dv - hoje).days
        if 0 <= dias <= dias_max:
            item = dict(r)
            item["dias_vencimento"] = dias
            # sintetizado, pra manter o front (que formata 'data_vencimento') funcionando.
            item["data_vencimento"] = dv.isoformat()
            result.append(item)

    rows_bienais = db.execute(
        """SELECT * FROM lancamentos WHERE tipo='assinatura' AND periodicidade='bienal'
           AND cancelado=0 AND pago=0
           AND dia_vencimento IS NOT NULL AND mes_vencimento IS NOT NULL AND ano_vencimento IS NOT NULL"""
    ).fetchall()
    for r in rows_bienais:
        # `ano_vencimento` é o ano da PRIMEIRA cobrança, não o da próxima: bienal se
        # repete de 2 em 2 anos, então quando a data já passou a ocorrência que
        # interessa é a seguinte. Antes isso não era feito e a linha ficava
        # "atrasada" pra sempre — o Wix bienal de 18/03/2026, cobrado no cartão em
        # março, virou "⚠️ Atrasado 162d" na mensagem diária do Telegram e ia
        # continuar assim até 2028. Assinatura é cobrança automática (mesma razão
        # pela qual a mensal nem entra aqui, ver o comentário do bloco de boletos):
        # não existe "esqueci de pagar", então não existe atraso a cobrar.
        ano = r["ano_vencimento"]
        while True:
            ultimo_dia = calendar.monthrange(ano, r["mes_vencimento"])[1]
            dv = date(ano, r["mes_vencimento"], min(r["dia_vencimento"], ultimo_dia))
            if (dv - hoje).days >= 0 or ano > hoje.year + 2:
                break
            ano += 2
        dias = (dv - hoje).days
        if 0 <= dias <= dias_max:
            item = dict(r)
            item["dias_vencimento"] = dias
            item["data_vencimento"] = dv.isoformat()
            result.append(item)

    # Só boleto. Assinatura MENSAL não entra aqui de propósito: ela é cobrada
    # automaticamente (cartão/débito), não é uma conta que alguém precisa lembrar de
    # pagar — e o formulário de assinatura nem deixa definir vencimento pra mensal
    # (ver periodoFieldsHtml em static/js/views/assinaturas.js, que só mostra os
    # campos de mês/dia pra anual/bienal). Incluí-la aqui gerava alerta infinito: o
    # import de fatura preenche dia_vencimento com o dia da compra e pago=0, e como
    # o vencimento de uma mensal é sempre dentro do próprio mês do lançamento, toda
    # assinatura de um mês passado ficava permanentemente "atrasada" e reaparecia em
    # TODA notificação diária, pra sempre.
    rows_dia = db.execute(
        """SELECT l.*, m.ano as mes_ano, m.ordem as mes_ordem FROM lancamentos l
           JOIN months m ON m.id = l.month_id
           WHERE l.cancelado=0 AND l.pago=0 AND l.dia_vencimento IS NOT NULL
           AND l.tipo='boleto'"""
    ).fetchall()
    for r in rows_dia:
        ultimo_dia = calendar.monthrange(r["mes_ano"], r["mes_ordem"])[1]
        dv = date(r["mes_ano"], r["mes_ordem"], min(r["dia_vencimento"], ultimo_dia))
        dias = (dv - hoje).days
        if dias <= dias_max:
            item = dict(r)
            item.pop("mes_ano", None)
            item.pop("mes_ordem", None)
            item["dias_vencimento"] = dias
            # sintetizado (não vem do banco pra esse caminho) — mantém o front que já
            # formata 'data_vencimento' funcionando sem mudança nenhuma.
            item["data_vencimento"] = dv.isoformat()
            result.append(item)

    result.sort(key=lambda x: x["dias_vencimento"])
    return result


@app.route("/api/lancamentos/vencendo")
def lancamentos_vencendo():
    return jsonify(buscar_lancamentos_vencendo())


# ---------------------------------------------------------------------------
# Central de notificações (sino no topo do Dashboard)
# ---------------------------------------------------------------------------
def chave_notificacao(tipo, ident, data_ref):
    """Identidade de UMA ocorrência de notificação. Inclui a data de referência
    porque a mesma conta vence todo mês: sem isso, dispensar a de agosto silenciaria
    a de setembro pra sempre. Formato: 'lancamento:12:2026-08-10'."""
    return f"{tipo}:{ident}:{data_ref}"


# Janela do sino: 7 dias pra frente (o que está chegando) e 30 dias pra trás. O
# limite pra trás existe porque uma conta não paga ficava aparecendo indefinidamente
# — depois de um mês ela não é mais "novidade", e continua visível na tela de
# Pagamentos como atrasada, que é o lugar certo pra cobrança antiga.
NOTIF_DIAS_FUTURO = 7
NOTIF_DIAS_PASSADO = 30


@app.route("/api/notificacoes")
def listar_notificacoes():
    db = get_db()
    lidas = {r["chave"] for r in db.execute("SELECT chave FROM notificacoes_lidas").fetchall()}
    itens = []

    for l in buscar_lancamentos_vencendo(dias_max=NOTIF_DIAS_FUTURO):
        if l["dias_vencimento"] < -NOTIF_DIAS_PASSADO:
            continue
        chave = chave_notificacao("lancamento", l["id"], l["data_vencimento"])
        if chave in lidas:
            continue
        itens.append({
            "chave": chave, "tipo": "conta", "titulo": l["descricao"],
            "valor": l["valor"], "dias": l["dias_vencimento"],
            "data": l["data_vencimento"], "subtipo": l["tipo"],
        })

    for a in buscar_ativos_vencendo(dias_max=NOTIF_DIAS_FUTURO, dias_min=-NOTIF_DIAS_PASSADO):
        chave = chave_notificacao("ativo", a["nome"], a["data_vencimento"])
        if chave in lidas:
            continue
        itens.append({
            "chave": chave, "tipo": "investimento", "titulo": a["nome"],
            "valor": None, "dias": a["dias_vencimento"],
            "data": a["data_vencimento"], "subtipo": "ativo",
        })

    itens.extend(notificacoes_inventario(db, lidas))

    itens.sort(key=lambda x: x["dias"])
    return jsonify(itens)


@app.route("/api/notificacoes/lida", methods=["POST"])
def marcar_notificacao_lida():
    data = request.get_json(force=True)
    chave = (data.get("chave") or "").strip()
    if not chave:
        return jsonify({"ok": False, "error": "chave ausente"}), 400
    db = get_db()
    db.execute(
        "INSERT OR REPLACE INTO notificacoes_lidas (chave, lida_em) VALUES (?, ?)",
        (chave, datetime.now().isoformat(timespec="seconds")),
    )
    db.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Canais de notificação (Configurações → Notificações)
# ---------------------------------------------------------------------------
# O MESMO aviso de vencimento tem duas saídas, ligáveis separadamente:
#
#   telegram — a mensagem que as tarefas agendadas mandam pro bot (as rotas
#              /api/notificacoes/telegram/* que rodam sozinhas, sem ninguém
#              olhando). Os botões "testar" NÃO passam por aqui: quem apertou o
#              botão está pedindo a mensagem agora, e recusar em silêncio faria o
#              teste parecer quebrado.
#   sistema  — a notificação do próprio aparelho: Notification API no navegador e
#              no PWA (js/notificacoes-sistema.js), notificação nativa no APK
#              (Notificacoes.kt), porque a WebView do Android não implementa a
#              API web.
#
# O sino do cabeçalho não é canal nenhum e não entra nesta escolha: ele é uma
# TELA do app, não um aviso que chega sem ser chamado.
#
# AUSENTE = LIGADO. A chave só nasce quando alguém DESLIGA um canal, então quem
# já usava o app continua recebendo o Telegram exatamente como antes — sem
# migração, e sem ter que visitar uma tela nova pra voltar a receber alerta.
CANAIS_NOTIFICACAO = ("telegram", "sistema")


def _chave_canal(canal):
    return f"notif_canal_{canal}"


def canal_ativo(db, canal):
    row = db.execute("SELECT valor FROM config WHERE chave=?", (_chave_canal(canal),)).fetchone()
    return not (row and row["valor"] == "0")


def _canais_atuais(db):
    return {c: canal_ativo(db, c) for c in CANAIS_NOTIFICACAO}


@app.route("/api/notificacoes/canais")
def listar_canais_notificacao():
    return jsonify(_canais_atuais(get_db()))


@app.route("/api/notificacoes/canais", methods=["PUT"])
def set_canais_notificacao():
    """Aceita um canal por vez ou os dois juntos — o que não vier no corpo fica como
    está, pra que ligar um não apague a escolha do outro."""
    data = request.get_json(force=True) or {}
    db = get_db()
    for canal in CANAIS_NOTIFICACAO:
        if canal not in data:
            continue
        db.execute(
            "INSERT INTO config (chave, valor) VALUES (?, ?) "
            "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
            (_chave_canal(canal), "1" if data[canal] else "0"),
        )
    db.commit()
    return jsonify({"ok": True, **_canais_atuais(db)})


# Janela do canal `sistema`: os mesmos 3 dias do alerta de Telegram, e não os 7 do
# sino. É a mesma natureza de aviso — chega sem ser chamado, no meio do dia —, e o
# raciocínio do dias_max=3 de notificar_telegram_vencimentos vale igual aqui.
NOTIF_SISTEMA_DIAS = 3


@app.route("/api/notificacoes/sistema/pendentes")
def notificacoes_sistema_pendentes():
    """O que o APARELHO deve mostrar como notificação do sistema agora.

    Devolve o texto pronto (`titulo`/`corpo`), e não só os dados: quem consome são
    dois clientes muito diferentes (o JS do navegador e o Kotlin do APK), e montar
    a frase em cada um deles seria a mesma mensagem escrita duas vezes, divergindo
    na primeira correção.

    Ao contrário do alerta de Telegram, respeita o "dispensar" do sino
    (notificacoes_lidas): é o mesmo app, na mesma tela, e reavisar sobre uma linha
    que a pessoa acabou de arrastar pra fora seria desfazer o gesto dela. As chaves
    voltam na resposta pro cliente saber quando o CONJUNTO mudou — é isso que
    distingue "o mesmo aviso de novo" de "chegou mais uma conta"."""
    db = get_db()
    if not canal_ativo(db, "sistema"):
        return jsonify({"ok": True, "canal": False, "itens": []})

    lidas = {r["chave"] for r in db.execute("SELECT chave FROM notificacoes_lidas").fetchall()}
    itens = []
    for l in buscar_lancamentos_vencendo(dias_max=NOTIF_SISTEMA_DIAS):
        if l["dias_vencimento"] < -NOTIF_DIAS_PASSADO:
            continue
        chave = chave_notificacao("lancamento", l["id"], l["data_vencimento"])
        if chave not in lidas:
            itens.append({"chave": chave, "titulo": l["descricao"], "valor": l["valor"],
                          "dias": l["dias_vencimento"], "tipo": "conta"})
    for a in buscar_ativos_vencendo(dias_max=NOTIF_SISTEMA_DIAS):
        chave = chave_notificacao("ativo", a["nome"], a["data_vencimento"])
        if chave not in lidas:
            itens.append({"chave": chave, "titulo": a["nome"], "valor": None,
                          "dias": a["dias_vencimento"], "tipo": "investimento"})
    itens.sort(key=lambda x: x["dias"])

    if not itens:
        # `exemplo=1` vem SÓ do botão "Mostrar notificação de teste". Sem nada
        # vencendo, um teste que não mostra nada não responde a única pergunta que
        # ele existe pra responder — "a notificação chega NESTE aparelho?" —, e
        # quem aperta fica sem saber se está tudo certo ou tudo quebrado. Mesma
        # decisão de testar_telegram_exemplo, e pelo mesmo motivo o exemplo passa
        # pelo montador de texto de verdade: um texto escrito à parte testaria o
        # formato errado. As rotinas automáticas nunca mandam o parâmetro, então o
        # comportamento agendado não muda em nada.
        if request.args.get("exemplo") == "1":
            corpo = _texto_sistema(ITENS_EXEMPLO_SISTEMA)
            corpo["titulo"] = f"🧪 Exemplo · {corpo['titulo']}"
            return jsonify({"ok": True, "canal": True, "exemplo": True, **corpo})
        return jsonify({"ok": True, "canal": True, "itens": []})

    return jsonify({"ok": True, "canal": True, **_texto_sistema(itens)})


# Fictícios de propósito, e marcados como tal no título — ver o uso acima.
ITENS_EXEMPLO_SISTEMA = [
    {"chave": "exemplo:1", "titulo": "Conta de luz (exemplo)", "valor": 189.90, "dias": -1, "tipo": "conta"},
    {"chave": "exemplo:2", "titulo": "Internet (exemplo)", "valor": 99.90, "dias": 0, "tipo": "conta"},
    {"chave": "exemplo:3", "titulo": "Aluguel (exemplo)", "valor": 1800.00, "dias": 2, "tipo": "conta"},
]


def _texto_sistema(itens):
    """Título e corpo prontos pra virar notificação — a ÚNICA montagem desse texto.

    Fica separado da rota porque tem dois chamadores (o aviso real e o exemplo do
    botão de teste) e três leitores muito diferentes: o JS do navegador, a ponte
    nativa do APK e o Kotlin do WorkManager. Escrito em qualquer um deles, o texto
    divergiria na primeira correção."""
    atrasados = [i for i in itens if i["dias"] < 0]
    titulo = f"{len(atrasados)} conta{'s' if len(atrasados) > 1 else ''} atrasada{'s' if len(atrasados) > 1 else ''}" \
        if atrasados else f"{len(itens)} vencendo em breve"
    linhas = []
    for i in itens[:4]:
        valor = f" — R$ {fmt_brl(i['valor'])}" if i["valor"] else ""
        linhas.append(f"{i['titulo']}{valor} · {_quando_vence(i['dias'])}")
    if len(itens) > 4:
        linhas.append(f"+{len(itens) - 4} item{'s' if len(itens) - 4 > 1 else ''}")
    return {"titulo": titulo, "corpo": "\n".join(linhas), "itens": itens}


def _quando_vence(dias):
    if dias < -1:
        return f"venceu há {-dias} dias"
    return {-1: "venceu ontem", 0: "vence hoje", 1: "vence amanhã"}.get(dias, f"vence em {dias} dias")


@app.route("/api/lancamentos/assinaturas_duplicadas")
def assinaturas_duplicadas():
    """Agrupa lancamentos tipo='assinatura' por (mês, marca canônica, periodicidade)
    e devolve os grupos com mais de 1 item — o mesmo problema que apareceu depois
    de reimportar fatura em cima de assinaturas já lançadas à mão: o texto do
    comprovante varia mês a mês ('Dm*X' vs 'Dm *X'), então duas linhas do MESMO
    mês pra MESMA assinatura viram duas entradas separadas sem essa normalização.
    `manter_id` sugere qual manter (prioriza a que tem `banco` preenchido — veio de
    import de fatura de verdade — depois o id mais alto); o resto de cada grupo é
    o que a tela oferece pra remover. Read-only — não apaga nada sozinho."""
    db = get_db()
    rows = db.execute(
        """SELECT l.*, m.nome as mes_nome, m.ano as mes_ano, m.ordem as mes_ordem
           FROM lancamentos l JOIN months m ON m.id = l.month_id
           WHERE l.tipo='assinatura' AND l.cancelado=0
           ORDER BY m.ano, m.ordem, l.id"""
    ).fetchall()

    grupos = {}
    for r in rows:
        marca = marca_assinatura(r["descricao"] or "")
        chave = (r["month_id"], marca, r["periodicidade"])
        grupos.setdefault(chave, []).append(dict(r))

    duplicados = []
    for (month_id, marca, periodicidade), itens in grupos.items():
        if len(itens) < 2:
            continue
        itens_ordenados = sorted(itens, key=lambda i: (i["banco"] is None, -i["id"]))
        manter = itens_ordenados[0]
        duplicados.append({
            "month_id": month_id,
            "mes": f"{itens[0]['mes_nome']}/{itens[0]['mes_ano']}",
            "marca": marca,
            "periodicidade": periodicidade,
            "manter_id": manter["id"],
            "itens": [{"id": i["id"], "descricao": i["descricao"], "valor": i["valor"], "banco": i["banco"]} for i in itens_ordenados],
        })
    duplicados.sort(key=lambda g: (g["month_id"], g["marca"]))
    return jsonify({"ok": True, "grupos": duplicados})


def buscar_ativos_vencendo(dias_max=7, dias_min=0):
    """Ativos de renda fixa (CDB/LCI/LCA/Tesouro) vencendo na janela
    [dias_min, dias_max] dias a partir de hoje. Mesmo dado que já vira o pill
    '⚠ Vencimento próximo' na Carteira (ver compute_ativo_mensal/ativos_resumo),
    recalculado aqui direto da tabela `ativos` porque o alerta do Telegram não
    precisa do resto do snapshot mensal (saldo, rendimento etc.), só nome + data.

    dias_min=0 (padrão) mantém o comportamento do alerta do Telegram: só o que está
    por vir. A central de notificações passa um valor negativo pra também mostrar o
    que venceu há pouco — um título que venceu ontem é justamente o que você quer
    ver no sino."""
    db = get_db()
    hoje = date.today()
    rows = db.execute(
        "SELECT nome, data_vencimento FROM ativos WHERE tipo='renda_fixa' AND status='Ativo' AND data_vencimento IS NOT NULL"
    ).fetchall()
    result = []
    for r in rows:
        try:
            dv = datetime.strptime(r["data_vencimento"], "%Y-%m-%d").date()
        except (ValueError, TypeError):
            continue
        dias = (dv - hoje).days
        if dias_min <= dias <= dias_max:
            result.append({"nome": r["nome"], "dias_vencimento": dias,
                           "data_vencimento": r["data_vencimento"]})
    result.sort(key=lambda x: x["dias_vencimento"])
    return result


# ---------------------------------------------------------------------------
# Config (token do brapi.dev, etc.)
# ---------------------------------------------------------------------------
@app.route("/api/config/<chave>", methods=["GET"])
def get_config(chave):
    # Hash de senha, hash do PIN e chave de sessão nunca saem pela rota genérica:
    # o hash do PIN na mão de quem está na rede vira 10^4 tentativas offline. O
    # usuário (auth_usuario) continua legível — a tela de Conta o mostra.
    if chave in ("auth_senha_hash", "secret_key", PIN_HASH):
        return jsonify({"ok": False, "error": "chave protegida"}), 403
    db = get_db()
    if chave == "ultimo_backup":  # mora no PF de verdade (ver download_backup)
        db = sqlite3.connect(_caminho_pf())
        db.row_factory = sqlite3.Row
    row = db.execute("SELECT valor FROM config WHERE chave=?", (chave,)).fetchone()
    return jsonify({"chave": chave, "valor": row["valor"] if row else None})


@app.route("/api/backup")
def download_backup():
    """Baixa uma cópia do banco de dados inteiro (não há backup automático — só isso).

    DB_PATH cru, e não db_path(): com o modo demonstração ligado o app inteiro está
    lendo o banco falso, mas "Baixar backup agora" quer dizer o histórico de
    verdade em qualquer situação. Um backup que sai cheio de dados inventados é
    pior que nenhum — só se descobre no dia de restaurar."""
    db = get_db()
    db.commit()  # garante que nada fica só no WAL/journal antes de copiar
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    # ?banco=pj: o PJ é outro arquivo, e sem esta porta a empresa ficava sem backup.
    if request.args.get("banco") == "pj":
        if not os.path.exists(DB_PJ_PATH):
            return jsonify({"ok": False, "error": "contas da empresa ainda não criadas"}), 404
        return send_file(DB_PJ_PATH, as_attachment=True, download_name=f"financeiro-pj-backup-{ts}.db")
    # Carimbo pro aviso de Configurações ("último backup: há N dias"). Gravado no
    # arquivo PF de verdade, mesmo com demo/PJ ligados: é desse arquivo que se fala.
    con = sqlite3.connect(_caminho_pf())
    try:
        con.execute("INSERT INTO config (chave, valor) VALUES ('ultimo_backup', ?) "
                    "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", (date.today().isoformat(),))
        con.commit()
    finally:
        con.close()
    return send_file(DB_PATH, as_attachment=True, download_name=f"financeiro-backup-{ts}.db")


# ---------------------------------------------------------------------------
# Atualização OTA — Configurações → Atualizações e o aviso no boot do APK
# ---------------------------------------------------------------------------
# A fonte é o último release PÚBLICO do repositório no GitHub: a tag (v1.2.0) diz a
# versão e o .apk anexado é o que o Android baixa e instala (MainActivity.kt,
# instalarAtualizacao). Nada sai daqui além da própria requisição ao GitHub — sem
# id de aparelho, sem versão no cabeçalho, sem nada da conta.
_CACHE_ATUALIZACAO = {"em": 0.0, "dados": None}
ATUALIZACAO_CACHE_S = 6 * 3600


def versao_tupla(v):
    """'v1.10.2' → (1, 10, 2). Comparar texto diria que 1.9 > 1.10."""
    return tuple(int(n) for n in re.findall(r"\d+", v or "")[:3]) or (0,)


@app.route("/api/atualizacao")
def verificar_atualizacao():
    if request.args.get("local"):  # só a versão instalada, sem rede
        return jsonify({"ok": True, "atual": APP_VERSAO, "local": True})
    agora = time.time()
    cache = _CACHE_ATUALIZACAO
    if request.args.get("forcar") or not cache["dados"] or agora - cache["em"] > ATUALIZACAO_CACHE_S:
        try:
            req = urllib.request.Request(
                f"https://api.github.com/repos/{REPO_GITHUB}/releases/latest",
                headers={"Accept": "application/vnd.github+json", "User-Agent": "muquirana"})
            with urllib.request.urlopen(req, timeout=10) as r:
                rel = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            msg = "nenhuma versão publicada ainda" if e.code == 404 else f"GitHub respondeu {e.code}"
            return jsonify({"ok": False, "atual": APP_VERSAO, "error": msg})
        except (urllib.error.URLError, TimeoutError, ValueError):
            return jsonify({"ok": False, "atual": APP_VERSAO, "error": "sem conexão com o GitHub"})
        apk = next((a["browser_download_url"] for a in rel.get("assets", [])
                    if a.get("name", "").endswith(".apk")), None)
        cache["dados"] = {
            "ultima": (rel.get("tag_name") or "").lstrip("v"),
            "url_apk": apk,
            "notas": (rel.get("body") or "")[:4000],
            "publicada": (rel.get("published_at") or "")[:10],
            "pagina": rel.get("html_url"),
        }
        cache["em"] = agora
    d = cache["dados"]
    return jsonify({"ok": True, "atual": APP_VERSAO, **d,
                    "disponivel": bool(d["url_apk"]) and versao_tupla(d["ultima"]) > versao_tupla(APP_VERSAO)})


TABELAS_ESSENCIAIS_RESTORE = {"months", "lancamentos", "ativos", "ativo_mensal", "config"}


def _arquivo_tem_config(path, chave):
    con = sqlite3.connect(path)
    try:
        return con.execute("SELECT 1 FROM config WHERE chave=?", (chave,)).fetchone() is not None
    except sqlite3.DatabaseError:
        return False  # backup anterior à tabela config: nada a dizer sobre ele
    finally:
        con.close()


def _arquivo_parece_pj(path):
    """A marca não existe em backup antigo do PJ, mas nota emitida e DAS só têm tela lá."""
    if _arquivo_tem_config(path, BANCO_E_PJ):
        return True
    con = sqlite3.connect(path)
    try:
        return any(con.execute(f"SELECT 1 FROM {t} LIMIT 1").fetchone() for t in ("notas_fiscais", "das_mei"))
    except sqlite3.DatabaseError:
        return False  # backup anterior a essas tabelas: é do PF
    finally:
        con.close()


def sqlite_valido(path):
    """Confere o cabeçalho mágico do SQLite e a presença das tabelas centrais deste
    app — rejeita um arquivo que não seja um banco de verdade (ou seja de outra coisa)
    antes de deixar ele chegar perto de substituir o banco em uso."""
    with open(path, "rb") as f:
        if f.read(16) != b"SQLite format 3\x00":
            return False, "arquivo não é um banco SQLite válido"
    try:
        con = sqlite3.connect(path)
        tabelas = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        con.close()
    except sqlite3.DatabaseError:
        return False, "arquivo não é um banco SQLite válido"
    faltando = TABELAS_ESSENCIAIS_RESTORE - tabelas
    if faltando:
        return False, f"banco não parece ser do Muquirana (faltam tabelas: {', '.join(sorted(faltando))})"
    return True, None


@app.route("/api/restore", methods=["POST"])
def restore_backup():
    """Restaura o banco a partir de um arquivo .db enviado — substitui TODOS os dados
    financeiros pelos do arquivo, mas preserva usuário/senha/chave de sessão desta
    instância (senão restaurar um backup de outra máquina trocaria quem consegue logar
    aqui). Sempre faz um backup do banco atual antes de sobrescrever."""
    # Com a demonstração ligada, db_path() é o banco falso — restaurar aqui gravaria
    # o backup por cima dele e o arquivo voltaria a ser descartado na próxima demo.
    # Recusar é mais honesto que restaurar no lugar errado sem avisar.
    if demo_ligado():
        return jsonify({"ok": False, "error": "Desligue o modo demonstração antes de restaurar um backup."}), 409
    # ?banco=pj, como em /api/backup: só com o pedido explícito o destino é o PJ. Sem
    # ele o destino é o PF, e dentro das contas da empresa quem toca em Restaurar quer
    # dizer o PJ: gravar por cima do PF seria o erro mais caro.
    banco_pj = request.args.get("banco") == "pj"
    if pj_ligado() and not banco_pj:
        return jsonify({"ok": False, "error": "Volte pras contas PF antes de restaurar um backup."}), 409

    db = get_db()
    senha = request.form.get("senha") or ""
    row_senha = db.execute("SELECT valor FROM config WHERE chave='auth_senha_hash'").fetchone()
    if not row_senha or not check_password_hash(row_senha["valor"], senha):
        return jsonify({"ok": False, "error": "senha incorreta"}), 403

    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400

    tmp_fd, tmp_path = tempfile.mkstemp(suffix=".db")
    os.close(tmp_fd)
    arquivo.save(tmp_path)

    valido, erro = sqlite_valido(tmp_path)
    if not valido:
        os.remove(tmp_path)
        return jsonify({"ok": False, "error": erro}), 400

    # Arquivo trocado substituiria um histórico inteiro pelo outro (aconteceu: um backup
    # do PJ foi parar no PF). Backup do PF anterior a pj_habilitado ainda passa no PJ, e
    # a cópia .bak é a rede.
    if _arquivo_tem_config(tmp_path, PJ_HABILITADO) if banco_pj else _arquivo_parece_pj(tmp_path):
        os.remove(tmp_path)
        erro = "este backup é das contas pessoais (PF), não da empresa" if banco_pj else "este backup é da empresa — use Restaurar backup da empresa"
        return jsonify({"ok": False, "error": erro}), 400

    if banco_pj:
        hash_antes = pin_hash_atual(db)
        db.close()
        g.pop("db", None)
        if os.path.exists(DB_PJ_PATH):
            shutil.copy2(DB_PJ_PATH, f"{DB_PJ_PATH}.bak-pre-restore-{datetime.now().strftime('%Y%m%d-%H%M%S')}")
        shutil.copy2(tmp_path, DB_PJ_PATH)
        os.remove(tmp_path)
        preparar_banco_pj()  # traz o login desta instalação, a marca e as migrações
        _pin_apos_trocar_banco(hash_antes)
        return jsonify({"ok": True})

    # Credenciais desta instância — preservadas independente do que vier no arquivo.
    preservar = {}
    for chave in CHAVES_DA_INSTALACAO:
        r = db.execute("SELECT valor FROM config WHERE chave=?", (chave,)).fetchone()
        if r:
            preservar[chave] = r["valor"]

    # Fecha a conexão desta request antes de mexer no arquivo por baixo dela.
    db.close()
    g.pop("db", None)

    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    shutil.copy2(DB_PATH, f"{DB_PATH}.bak-pre-restore-{ts}")
    shutil.copy2(tmp_path, DB_PATH)
    os.remove(tmp_path)

    con = sqlite3.connect(DB_PATH)
    for chave, valor in preservar.items():
        con.execute(
            "INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
            (chave, valor),
        )
    con.commit()
    con.close()

    init_db()  # aplica migrações de coluna se o backup for de uma versão mais antiga

    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Modo demonstração — Configurações → Demonstração
# ---------------------------------------------------------------------------
# Pra mostrar o app pra outra pessoa sem abrir o extrato de verdade. Ligar troca o
# banco em uso por um segundo arquivo (DB_DEMO_PATH) com dois anos de dados
# inventados; desligar apaga a marca e o app volta ao banco de sempre.
#
# NÃO pede senha, ao contrário do restore, e o motivo é a assimetria entre os
# dois: restaurar destrói o histórico e é irreversível pela tela, enquanto ligar e
# desligar a demonstração não escreve um byte em data/financeiro.db. Pedir senha
# aqui daria a impressão de que algo perigoso está prestes a acontecer, o que
# atrapalha justamente na hora em que se está com alguém do lado esperando.
#
# O banco de demo é REGERADO a cada vez que se liga, e isso é de propósito por
# duas razões: as datas de vencimento são ancoradas em HOJE (senão o sino e a tela
# de Pagamentos abrem vazios bem na hora de mostrar o app — ver o cabeçalho de
# criar_db_demo.py), e o que foi mexido durante a última demonstração some sozinho,
# em vez de aparecer na próxima como se fosse dado.
#
# Os dados saem de criar_db_demo.povoar(), o MESMO gerador do script de linha de
# comando — não uma segunda cópia dele aqui dentro. Ele já popula tudo pelas rotas
# do próprio app em vez de INSERT à mão, que é o que impede o gerador de virar uma
# segunda implementação das regras de negócio.


def copiar_credenciais(origem, destino):
    """Leva usuário, senha e chave de sessão de um banco pro outro.

    É o mesmo cuidado que /api/restore toma, pela mesma razão: quem consegue logar
    aqui é uma propriedade DESTA instalação, não do arquivo. Sem isto, entrar na
    demonstração invalidaria o cookie de sessão (secret_key diferente) e mandaria a
    pessoa pra tela de senha — e, pior, pra uma tela de "criar conta", já que o
    banco de demo não teria usuário nenhum."""
    con_origem = sqlite3.connect(origem)
    con_origem.row_factory = sqlite3.Row
    valores = {
        r["chave"]: r["valor"]
        for r in con_origem.execute(
            "SELECT chave, valor FROM config WHERE chave IN (%s)" % ",".join("?" * len(CHAVES_DA_INSTALACAO)),
            CHAVES_DA_INSTALACAO,
        )
    }
    con_origem.close()
    con_destino = sqlite3.connect(destino)
    for chave, valor in valores.items():
        con_destino.execute(
            "INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
            (chave, valor),
        )
    con_destino.commit()
    con_destino.close()


def gerar_banco_demo():
    """Monta o banco de demonstração num arquivo temporário e só então o move pro
    lugar. Um erro no meio (gerador quebrado, disco cheio) não deixa um
    financeiro-demo.db pela metade esperando pra ser usado."""
    global _db_override
    import criar_db_demo

    # O módulo fica em memória enquanto o servidor viver, e as datas dele são
    # calculadas no import. Sem reancorar, a demo gerada daqui a uma semana ainda
    # estaria presa no dia em que o servidor subiu.
    criar_db_demo.ancorar_em_hoje()

    # A conexão desta request está aberta no banco de verdade; ela sai de cena
    # antes de o gerador começar a escrever, senão as sub-requests reusariam esta
    # mesma conexão (o `g` é compartilhado) e o gerador povoaria o banco errado.
    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()

    tmp_dir = tempfile.mkdtemp(prefix="demo-")
    tmp = os.path.join(tmp_dir, "financeiro-demo.db")
    try:
        _db_override = tmp
        init_db(tmp)
        with app.test_client() as cliente:
            # O gerador fala com as rotas do app, e elas estão atrás do login.
            # Uma sessão forjada aqui é mais honesta que ligar app.testing, que é
            # global: ele derrubaria o guard pra TODA request do servidor, inclusive
            # a de quem estivesse abrindo o app pelo celular nesse instante.
            with cliente.session_transaction() as sessao:
                sessao["logged_in"] = True
                sessao["login_em"] = datetime.now().timestamp()
            criar_db_demo.povoar(cliente, sys.modules[__name__])
        conexao = g.pop("db", None)
        if conexao is not None:
            conexao.commit()
            conexao.close()
        copiar_credenciais(DB_PATH, tmp)
        _db_override = None
        shutil.move(tmp, DB_DEMO_PATH)
    finally:
        _db_override = None
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.route("/api/demo", methods=["GET"])
def estado_demo():
    return jsonify({"ligado": demo_ligado()})


@app.route("/api/demo", methods=["POST"])
def ligar_demo():
    gerar_banco_demo()
    with open(DEMO_FLAG_PATH, "w", encoding="utf-8") as f:
        f.write(datetime.now().isoformat(timespec="seconds") + "\n")
    logger.info("Modo demonstração LIGADO — o app passou a usar %s", DB_DEMO_PATH)
    return jsonify({"ok": True, "ligado": True})


@app.route("/api/demo", methods=["DELETE"])
def desligar_demo():
    # A conexão aberta aponta pro banco de demo, que some logo abaixo.
    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()
    if os.path.exists(DEMO_FLAG_PATH):
        os.remove(DEMO_FLAG_PATH)
    # O arquivo é descartado junto, e não guardado pra "da próxima vez": ele carrega
    # uma cópia da secret_key e do hash da senha desta instalação (ver
    # copiar_credenciais) e não tem nada dentro que valha a pena manter — a próxima
    # demonstração precisa de datas novas de qualquer jeito.
    if os.path.exists(DB_DEMO_PATH):
        os.remove(DB_DEMO_PATH)
    # Enquanto a demonstração esteve no ar, nenhum boot rodou migração no banco de
    # verdade (init_db() segue db_path()). Se o app foi atualizado no meio, é aqui
    # que a coluna nova aparece — antes da primeira tela voltar a ler dele.
    init_db(DB_PATH)
    logger.info("Modo demonstração DESLIGADO — de volta a %s", DB_PATH)
    return jsonify({"ok": True, "ligado": False})


# ---------------------------------------------------------------------------
# Contas da empresa (CNPJ) — Configurações → Empresa, ou a etiqueta "PJ"
# ---------------------------------------------------------------------------
# Ver DB_PJ_PATH. Trocar recarrega a página, pelo mesmo motivo da demo: o banco
# inteiro mudou por baixo do `state` do front.

def preparar_banco_pj():
    """Cria o banco PJ na primeira vez e o migra nas seguintes. As credenciais vão
    ANTES do init_db: ele adota a secret_key que achar no arquivo, e um arquivo novo
    geraria uma chave nova — o cookie de quem está logado morreria no clique."""
    novo = not os.path.exists(DB_PJ_PATH)
    con = sqlite3.connect(DB_PJ_PATH)
    con.execute("CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT)")
    if novo:
        # Nasce já configurado (o primeiro uso é da instalação, não da empresa) e
        # com o mesmo PIN do PF — senão trocar pra PJ seria abrir sem tranca.
        con.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES (?, '1')", (ONBOARDING_CONCLUIDO,))
        pf = sqlite3.connect(_caminho_pf())
        pin = pf.execute("SELECT valor FROM config WHERE chave=?", (PIN_HASH,)).fetchone()
        pf.close()
        if pin:
            con.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES (?, ?)", (PIN_HASH, pin[0]))
    con.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES (?, '1')", (BANCO_E_PJ,))
    con.commit()
    con.close()
    copiar_credenciais(_caminho_pf(), DB_PJ_PATH)
    init_db(DB_PJ_PATH)


PJ_HABILITADO = "pj_habilitado"   # só existe no arquivo PF
BANCO_E_PJ = "banco_pj"           # só existe no arquivo PJ (ver restore_backup)


def _caminho_pf():
    # Nos testes o PF é o arquivo do _db_override; nunca o data/financeiro.db.
    return _db_override or DB_PATH


def pj_habilitado():
    """O CNPJ foi ativado em Configurações → a chave PF/PJ aparece no topo. Mora no
    banco PF (é preferência da pessoa, não da empresa) e por isso é lido direto
    dele: dentro do PJ, get_db() é o outro arquivo."""
    try:
        con = sqlite3.connect(_caminho_pf())
        row = con.execute("SELECT valor FROM config WHERE chave=?", (PJ_HABILITADO,)).fetchone()
        con.close()
    except sqlite3.Error:
        return False
    return bool(row and row[0] == "1")


@app.route("/api/pj", methods=["GET"])
def estado_pj():
    return jsonify({"ligado": pj_ligado(), "habilitado": pj_habilitado()})


@app.route("/api/pj/habilitar", methods=["PUT"])
def habilitar_pj():
    """Configurações → "Tenho CNPJ". Desligar só esconde a chave e volta pro PF:
    o arquivo da empresa fica onde está, com tudo dentro."""
    ligar = bool((request.get_json(force=True) or {}).get("ligado"))
    if ligar and demo_ligado():
        return jsonify({"ok": False, "error": "Desligue o modo demonstração antes."}), 409
    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()
    if ligar:
        preparar_banco_pj()
    else:
        session.pop("pj", None)
    con = sqlite3.connect(_caminho_pf())
    if ligar:
        con.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES (?, '1')", (PJ_HABILITADO,))
    else:
        con.execute("DELETE FROM config WHERE chave=?", (PJ_HABILITADO,))
    con.commit()
    con.close()
    return jsonify({"ok": True, "habilitado": ligar})


def _pin_apos_trocar_banco(hash_antes):
    """O PIN é do arquivo, mas o PJ nasce com o do PF: com o MESMO PIN nos dois, quem
    destrancou um já provou que sabe o do outro. Só um PIN diferente pede de novo."""
    if pin_hash_atual(get_db()) != hash_antes:
        session.pop("pin_ok", None)


@app.route("/api/pj", methods=["POST"])
def ligar_pj():
    if demo_ligado():
        return jsonify({"ok": False, "error": "Desligue o modo demonstração antes de abrir as contas da empresa."}), 409
    if not pj_habilitado():
        return jsonify({"ok": False, "error": "Ative o CNPJ em Configurações primeiro."}), 409
    hash_antes = pin_hash_atual(get_db())
    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()
    preparar_banco_pj()
    session["pj"] = True
    _pin_apos_trocar_banco(hash_antes)
    return jsonify({"ok": True, "ligado": True})


@app.route("/api/pj", methods=["DELETE"])
def desligar_pj():
    hash_antes = pin_hash_atual(get_db())
    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()
    session.pop("pj", None)
    _pin_apos_trocar_banco(hash_antes)
    return jsonify({"ok": True, "ligado": False})


@app.route("/api/pj/transferir_pf", methods=["POST"])
def transferir_pj_pf():
    """Retirada da empresa pra pessoa física: grava os DOIS lados de uma vez — a
    saída no PJ (boleto pago, categoria Pró-labore/Distribuição de lucros) e a
    entrada no PF, no mesmo mês (ano+ordem, porque os ids de months são de cada
    arquivo). Abre os dois arquivos direto, e não por db_path(), porque a request
    só enxerga um deles."""
    d = request.get_json(force=True)
    try:
        valor = round(float(d.get("valor") or 0), 2)
        ano, ordem = int(d["ano"]), int(d["ordem"])
    except (KeyError, TypeError, ValueError):
        return jsonify({"ok": False, "error": "valor, ano e mês são obrigatórios"}), 400
    if valor <= 0 or not 1 <= ordem <= 12:
        return jsonify({"ok": False, "error": "valor ou mês inválido"}), 400
    categoria = d.get("categoria") or "Pró-labore"
    descricao = (d.get("descricao") or "").strip() or categoria
    if not os.path.exists(DB_PJ_PATH):
        return jsonify({"ok": False, "error": "contas da empresa ainda não criadas"}), 409

    def mes_id(con):
        row = con.execute("SELECT id FROM months WHERE ano=? AND ordem=?", (ano, ordem)).fetchone()
        if row:
            return row[0]
        return con.execute("INSERT INTO months (nome, ano, ordem) VALUES (?,?,?)",
                           (MESES[ordem - 1], ano, ordem)).lastrowid

    conexao = g.pop("db", None)
    if conexao is not None:
        conexao.close()
    pj, pf = sqlite3.connect(DB_PJ_PATH), sqlite3.connect(_caminho_pf())
    try:
        saida_id = pj.execute(
            """INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor, pago, pontual, encerrado_apos)
               VALUES (?, 'boleto', ?, ?, ?, 1, 1, 1)""",
            (mes_id(pj), categoria, f"{descricao} → PF", valor)).lastrowid
        pf.execute(
            "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?, 'entrada', ?, ?, ?)",
            (mes_id(pf), categoria, f"{descricao} (empresa)", valor))
        # PJ primeiro, PF depois: se o segundo commit falhar, desfaz o primeiro à mão
        # — uma retirada que só aparece de um lado é dinheiro sumindo dos livros.
        pj.commit()
        try:
            pf.commit()
        except sqlite3.Error:
            pj.execute("DELETE FROM lancamentos WHERE id=?", (saida_id,))
            pj.commit()
            raise
    finally:
        pj.close()
        pf.close()
    return jsonify({"ok": True})


@app.route("/api/pj/transferir_pf/<int:saida_id>", methods=["DELETE"])
def desfazer_transferencia_pf(saida_id):
    """Desfaz os DOIS lados, senão o dinheiro fica entrando no PF sem ter saído da
    empresa. A entrada do PF não tem vínculo gravado: casa por mês+categoria+descrição
    +valor (linhas idênticas são intercambiáveis, então LIMIT 1 serve). A descrição
    vale com ou sem " (empresa)": o histórico migrado de antes desta rota tem "Acme"
    no PF pra "Acme → PF" aqui. Quem saiu daqui com o sufixo tem preferência."""
    if not pj_ligado():
        return jsonify({"ok": False, "error": "abra as contas da empresa"}), 409
    db = get_db()
    s = db.execute("""SELECT l.*, m.ano, m.ordem FROM lancamentos l JOIN months m ON m.id=l.month_id
                      WHERE l.id=? AND l.tipo='boleto' AND l.descricao LIKE '% → PF'""", (saida_id,)).fetchone()
    if not s:
        return jsonify({"ok": False, "error": "transferência não encontrada"}), 404
    nome = s["descricao"][:-len(" → PF")]
    pf = sqlite3.connect(_caminho_pf())
    try:
        alvo = pf.execute(
            """SELECT l.id FROM lancamentos l JOIN months m ON m.id=l.month_id
               WHERE m.ano=? AND m.ordem=? AND l.tipo='entrada' AND l.categoria IS ? AND l.valor=? AND l.descricao IN (?, ?)
               ORDER BY l.descricao = ? DESC LIMIT 1""",
            (s["ano"], s["ordem"], s["categoria"], s["valor"], nome + " (empresa)", nome, nome + " (empresa)")).fetchone()
        if alvo:
            pf.execute("DELETE FROM lancamentos WHERE id=?", (alvo[0],))
            pf.commit()
    finally:
        pf.close()
    db.execute("DELETE FROM lancamentos WHERE id=?", (saida_id,))
    db.commit()
    return jsonify({"ok": True, "pf": "removido" if alvo else "nenhum"})


# ---------------------------------------------------------------------------
# Empresa: notas emitidas, recibos, DAS MEI, DASN-SIMEI e dados do CNPJ
# ---------------------------------------------------------------------------
# Tudo isto vive no banco em uso (o PJ, quando a chave do topo está em PJ). Cada
# coisa que é DINHEIRO vira também um lançamento comum — nota emitida = entrada
# "Faturamento", DAS pago = boleto pago "Impostos" —, porque é assim que ela entra
# no Dashboard, na Busca e nos totais sem nenhuma tela precisar aprender sobre ela.
# Apagar a nota/desmarcar o DAS apaga o lançamento junto.

LIMITE_MEI_ANUAL = 81000.0  # LC 123/2006 art. 18-A; proporcional no ano de abertura (6.750/mês)
DAS_DIA_VENCIMENTO = 20


def _month_id_de(db, ano, ordem):
    row = db.execute("SELECT id FROM months WHERE ano=? AND ordem=?", (ano, ordem)).fetchone()
    if row:
        return row["id"] if isinstance(row, sqlite3.Row) else row[0]
    return db.execute("INSERT INTO months (nome, ano, ordem) VALUES (?,?,?)",
                      (MESES[ordem - 1], ano, ordem)).lastrowid


def _iso_ou_none(txt):
    """'AAAA-MM-DD' validado, ou None."""
    try:
        return date.fromisoformat((txt or "").strip()).isoformat()
    except ValueError:
        return None


def _num_form(nome):
    try:
        return round(float((request.form.get(nome) or "").replace(",", ".")), 2)
    except ValueError:
        return None


def _arquivo_do_form():
    """(nome, mime, dados) do campo `file`, ou None. ValueError se passar de 10 MB."""
    f = request.files.get("file")
    if not f or not f.filename:
        return None
    dados = f.read()
    if len(dados) > ANEXO_MAX_BYTES["nfe"]:
        raise ValueError("arquivo maior que 10 MB")
    return f.filename[:200], f.mimetype or "application/octet-stream", dados


def _gravar_arquivo(db, tabela, item_id, arq):
    if arq:
        db.execute(f"UPDATE {tabela} SET arquivo_nome=?, arquivo_mime=?, arquivo=? WHERE id=?", (*arq, item_id))


def _sem_blob(row):
    d = dict(row)
    d.pop("arquivo", None)
    d["tem_arquivo"] = bool(row["arquivo_nome"])
    return d


ARQUIVOS_PJ = {"notas": "notas_fiscais", "das": "das_mei", "dasn": "dasn_simei"}


@app.route("/api/pj/arquivo/<tipo>/<int:item_id>")
def baixar_arquivo_pj(tipo, item_id):
    tabela = ARQUIVOS_PJ.get(tipo)
    if not tabela:
        return jsonify({"ok": False, "error": "tipo inválido"}), 404
    r = get_db().execute(f"SELECT arquivo_nome, arquivo_mime, arquivo FROM {tabela} WHERE id=?", (item_id,)).fetchone()
    if not r or r["arquivo"] is None:
        return jsonify({"ok": False, "error": "arquivo não encontrado"}), 404
    return send_file(io.BytesIO(r["arquivo"]), mimetype=r["arquivo_mime"] or "application/octet-stream",
                     as_attachment=bool(request.args.get("download")), download_name=r["arquivo_nome"] or "arquivo")


# — Notas fiscais emitidas —

def competencia_padrao(data_emissao):
    """Mês do serviço sugerido pra uma nota: emitida a partir do dia 25 cobra o próprio
    mês; antes disso, o mês anterior (nota de 01/07 é o serviço de junho)."""
    d = date.fromisoformat(data_emissao)
    if d.day >= 25:
        return f"{d.year}-{d.month:02d}"
    return f"{d.year - 1}-12" if d.month == 1 else f"{d.year}-{d.month - 1:02d}"


def _competencia_valida(txt):
    m = re.fullmatch(r"(\d{4})-(\d{2})", (txt or "").strip())
    return m.group(0) if m and 1 <= int(m.group(2)) <= 12 else None


def mes_caixa_da_nota(nota):
    return (nota["data_recebimento"] or "")[:7] or nota["competencia"] or nota["data"][:7]


def _sincronizar_lanc_nota(db, nota):
    """Cria/atualiza a entrada de faturamento da nota, no mês em que o dinheiro
    entrou (data_recebimento) — sem ela, no da competência (o serviço que ela
    cobra), ou no da emissão em nota antiga sem competência."""
    ano, mes = map(int, mes_caixa_da_nota(nota).split("-"))
    mid = _month_id_de(db, ano, mes)
    desc = " · ".join(x for x in (f"NF {nota['numero']}" if nota["numero"] else "Nota fiscal", nota["tag"] or nota["cliente"]) if x)
    if nota["lancamento_id"] and db.execute("SELECT 1 FROM lancamentos WHERE id=?", (nota["lancamento_id"],)).fetchone():
        db.execute("UPDATE lancamentos SET month_id=?, descricao=?, valor=? WHERE id=?",
                   (mid, desc, nota["valor"], nota["lancamento_id"]))
    else:
        lid = db.execute("INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?, 'entrada', 'Faturamento', ?, ?)",
                         (mid, desc, nota["valor"])).lastrowid
        db.execute("UPDATE notas_fiscais SET lancamento_id=? WHERE id=?", (lid, nota["id"]))


@app.route("/api/notas")
def listar_notas():
    ano = request.args.get("ano", type=int)
    # n_extras: os outros arquivos da nota (XML, comprovante) moram em anexos_lancamento,
    # presos à entrada de faturamento dela — o lancamento_id é estável (só é atualizado).
    q, args = """SELECT *, (SELECT COUNT(*) FROM anexos_lancamento a WHERE a.lancamento_id=notas_fiscais.lancamento_id) n_extras
                 FROM notas_fiscais""", []
    if ano:
        # Pela competência, como o Faturamento e a DASN: a nota de jan/27 do serviço de
        # dez/26 é faturamento de 2026.
        q, args = q + " WHERE substr(COALESCE(competencia, data),1,4)=?", [str(ano)]
    return jsonify([_sem_blob(r) for r in get_db().execute(q + " ORDER BY data DESC, id DESC", args)])


@app.route("/api/notas", methods=["POST"])
@app.route("/api/notas/<int:nota_id>", methods=["POST"])
def salvar_nota(nota_id=None):
    """multipart: numero, data, cliente, documento, descricao, valor + `file` opcional
    (PDF/XML da nota). Sem nota_id cria; com, atualiza (POST porque é multipart)."""
    data, valor = _iso_ou_none(request.form.get("data")), _num_form("valor")
    if not data or valor is None or valor <= 0:
        return jsonify({"ok": False, "error": "data e valor são obrigatórios"}), 400
    try:
        arq = _arquivo_do_form()
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 413
    campos = {k: (request.form.get(k) or "").strip()[:200] or None for k in ("numero", "cliente", "documento", "descricao", "tag")}
    db = get_db()
    if nota_id:
        atual = db.execute("SELECT competencia, data_recebimento FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
        if not atual:
            return jsonify({"ok": False, "error": "nota não encontrada"}), 404
        # sem o campo no formulário (cliente antigo), a competência gravada fica
        comp = _competencia_valida(request.form.get("competencia")) if "competencia" in request.form else atual["competencia"]
        receb = _iso_ou_none(request.form.get("data_recebimento")) if "data_recebimento" in request.form else atual["data_recebimento"]
        db.execute("UPDATE notas_fiscais SET numero=?, data=?, cliente=?, documento=?, descricao=?, tag=?, valor=?, competencia=?, data_recebimento=? WHERE id=?",
                   (campos["numero"], data, campos["cliente"], campos["documento"], campos["descricao"], campos["tag"], valor, comp, receb, nota_id))
    else:
        comp = _competencia_valida(request.form.get("competencia")) or competencia_padrao(data)
        nota_id = db.execute(
            "INSERT INTO notas_fiscais (numero, data, cliente, documento, descricao, tag, valor, competencia, data_recebimento, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (campos["numero"], data, campos["cliente"], campos["documento"], campos["descricao"], campos["tag"], valor, comp,
             _iso_ou_none(request.form.get("data_recebimento")),
             datetime.now().isoformat(timespec="seconds"))).lastrowid
    _gravar_arquivo(db, "notas_fiscais", nota_id, arq)
    nota = db.execute("SELECT * FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
    _sincronizar_lanc_nota(db, nota)
    db.commit()
    # A tela diz em que mês entrou: quase nunca é o que está aberto (nota de 01/11 é
    # faturamento de outubro), e sem isso parecia que a nota não tinha entrado.
    return jsonify({"ok": True, "id": nota_id, "lancamento_id": nota["lancamento_id"],
                    "competencia": nota["competencia"] or nota["data"][:7],
                    "mes_caixa": mes_caixa_da_nota(nota)})


@app.route("/api/notas/<int:nota_id>", methods=["DELETE"])
def excluir_nota(nota_id):
    db = get_db()
    n = db.execute("SELECT lancamento_id FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
    if n and n["lancamento_id"]:
        db.execute("DELETE FROM lancamentos WHERE id=?", (n["lancamento_id"],))
    db.execute("DELETE FROM notas_fiscais WHERE id=?", (nota_id,))
    db.commit()
    return jsonify({"ok": True})


@app.route("/api/recibos")
def listar_recibos():
    """Todo arquivo anexado a um lançamento (recibo do Claude, da Adobe, comprovante),
    numa lista só — a aba "Recibos" da tela de Notas."""
    ano = request.args.get("ano", type=int)
    q = """SELECT a.id, a.nome, a.mime, a.tamanho, a.criado_em, l.id lancamento_id, l.tipo, l.descricao,
                  l.valor, m.nome mes_nome, m.ano mes_ano, m.ordem mes_ordem
           FROM anexos_lancamento a JOIN lancamentos l ON l.id=a.lancamento_id JOIN months m ON m.id=l.month_id
           WHERE l.id NOT IN (SELECT lancamento_id FROM notas_fiscais WHERE lancamento_id IS NOT NULL)"""
    args = []  # arquivos de nota emitida aparecem na aba Emitidas, não como recibo
    if ano:
        q, args = q + " AND m.ano=?", [ano]
    return jsonify([dict(r) for r in get_db().execute(q + " ORDER BY m.ano DESC, m.ordem DESC, a.id DESC", args)])


# — Ler a nota emitida (preencher o formulário) —
# Três formatos de XML e o PDF. O que a tela quer é sempre o mesmo: número, data
# de emissão, cliente (o DESTINATÁRIO/TOMADOR — numa nota emitida, o emitente é a
# própria empresa e não interessa), documento do cliente, valor e o serviço.
# O front só preenche campo vazio, como no Inventário: a nota é sugestão.

def _local(el):
    return el.tag.split("}")[-1]


def _primeiro(el, *nomes):
    """Texto do primeiro descendente com algum desses nomes locais (ignora namespace,
    que muda por versão e por prefeitura)."""
    if el is None:
        return None
    for nome in nomes:
        for c in el.iter():
            if _local(c) == nome and c.text and c.text.strip():
                return c.text.strip()
    return None


def _no(el, *nomes):
    if el is None:
        return None
    for nome in nomes:
        for c in el.iter():
            if _local(c) == nome:
                return c
    return None


def _float_xml(txt):
    try:
        return round(float(txt), 2) if txt else None
    except ValueError:
        return None


def ler_nota_emitida_xml(dados):
    import xml.etree.ElementTree as ET
    raiz = ET.fromstring(dados)
    if _no(raiz, "infNFe") is not None:  # NF-e (produto)
        inf = _no(raiz, "infNFe")
        dest = _no(inf, "dest")
        return {"numero": _primeiro(_no(inf, "ide"), "nNF"),
                "data": (_primeiro(_no(inf, "ide"), "dhEmi", "dEmi") or "")[:10] or None,
                "cliente": _primeiro(dest, "xNome"), "documento": _primeiro(dest, "CNPJ", "CPF"),
                "valor": _float_xml(_primeiro(_no(inf, "ICMSTot"), "vNF")),
                "descricao": _primeiro(inf, "xProd")}
    if _no(raiz, "infNFSe") is not None:  # NFS-e padrão nacional (emissor do gov.br, o do MEI)
        inf = _no(raiz, "infNFSe")
        toma = _no(inf, "toma")
        return {"numero": _primeiro(inf, "nNFSe"),
                "data": (_primeiro(inf, "dhEmi", "dhProc") or "")[:10] or None,
                "cliente": _primeiro(toma, "xNome"), "documento": _primeiro(toma, "CNPJ", "CPF"),
                "valor": _float_xml(_primeiro(inf, "vServ") or _primeiro(inf, "vLiq")),
                "descricao": _primeiro(inf, "xDescServ")}
    # ABRASF (NFS-e das prefeituras): CompNfse/Nfse/InfNfse
    inf = _no(raiz, "InfNfse")
    if inf is None:
        raise ValueError("não reconheci uma NF-e nem uma NFS-e nesse XML")
    toma = _no(inf, "TomadorServico", "Tomador")
    return {"numero": _primeiro(inf, "Numero"),
            "data": (_primeiro(inf, "DataEmissao") or "")[:10] or None,
            "cliente": _primeiro(toma, "RazaoSocial", "NomeFantasia"),
            "documento": _primeiro(toma, "Cnpj", "Cpf"),
            "valor": _float_xml(_primeiro(inf, "ValorServicos")),
            "descricao": _primeiro(inf, "Discriminacao")}


RE_DOC = re.compile(r"\d{2}\.?\d{3}\.?\d{3}/?\d{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}")


def _linha_abaixo(linhas, rotulo, inicio=0):
    """(índice, linha) logo abaixo da primeira linha que contém `rotulo`. O DANFSe
    e o recibo da DASN são fichas: o rótulo numa linha, o valor na de baixo."""
    for i in range(inicio, len(linhas) - 1):
        if re.search(rotulo, linhas[i], re.I):
            return i + 1, linhas[i + 1]
    return None, ""


def ler_nota_emitida_texto(texto):
    """PDF (DANFSe do padrão nacional — o que o emissor do gov.br e a prefeitura de
    SP imprimem —, DANFE, prefeituras), por texto. Duas formas por campo: o valor
    na linha de BAIXO do rótulo (a ficha do DANFSe, conferida numa nota real) e o
    valor na mesma linha. O que não for achado volta None — a pessoa completa."""
    linhas = [ln.strip() for ln in texto.splitlines()]
    out = {}

    _, abaixo = _linha_abaixo(linhas, r"N[úu]mero\s+da\s+NFS-?e")
    m = re.match(r"(\d+)\b", abaixo) \
        or re.search(r"N[úu]mero\s+da\s+NFS-?e\s*:?\s*(\d+)", texto, re.I) \
        or re.search(r"(?:NFS-?e|NF-?e|Nota)\s*N[º°o.]*\s*:?\s*(\d[\d.]*)", texto, re.I) \
        or re.search(r"\bN[º°]\.?\s*(\d[\d.]*)", texto)
    out["numero"] = (m.group(1).replace(".", "").lstrip("0") or "0") if m else None

    # Emissão = a data seguida de hora (a competência, na mesma linha, não tem hora).
    m = re.search(r"Emiss[ãa]o[^\n]*\n[^\n]*?(\d{2})/(\d{2})/(\d{4})\s+\d{2}:\d{2}", texto, re.I) \
        or re.search(r"Emiss[ãa]o[^\d]{0,60}(\d{2})/(\d{2})/(\d{4})", texto, re.I) \
        or re.search(r"(\d{2})/(\d{2})/(\d{4})", texto)
    out["data"] = f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None

    # Líquido primeiro (é o que entra na conta), depois o valor do serviço.
    out["valor"] = None
    for rotulo in (r"Valor\s+L[íi]quido", r"Valor\s+(?:Total|do\s+Servi[çc]o|dos\s+Servi[çc]os|da\s+Nota)"):
        m = re.search(rotulo + r"[^\d\n]{0,40}(?:R\$\s*)?([\d.]+,\d{2})", texto, re.I)
        if m and _num_br(m.group(1)):
            out["valor"] = _num_br(m.group(1))
            break
        # Ficha: o valor está na linha de baixo, uma coluna por rótulo. O primeiro
        # valor NÃO-zero dessa linha — no v1 é "- - R$ 3.000,00", no v2 é
        # "- R$ 5.000,00 R$ 0,00 R$ 0,00" (as colunas zeradas do IBS/CBS vêm depois).
        # shortcut: nota com retenção preenchida antes do líquido pegaria a retenção;
        # MEI não tem retenção. Se aparecer, ler por posição (pdfplumber extract_words).
        i, abaixo = _linha_abaixo(linhas, rotulo)
        valores = [_num_br(v) for v in re.findall(r"([\d.]+,\d{2})", abaixo)] if i else []
        valores = [v for v in valores if v]
        if valores:
            out["valor"] = valores[0]
            break

    ini = next((i for i, ln in enumerate(linhas) if re.search(r"TOMADOR|DESTINAT[ÁA]RIO", ln, re.I)), None)
    out["documento"] = out["cliente"] = None
    if ini is not None:
        bloco = linhas[ini:ini + 8]
        d = RE_DOC.search("\n".join(bloco))
        out["documento"] = re.sub(r"\D", "", d.group(0)) if d else None
        for j, ln in enumerate(bloco):
            m = re.search(r"(?:Nome\s*/\s*Nome\s+Empresarial|Raz[ãa]o\s+Social|Nome)\s*:?\s*(.*)", ln, re.I)
            if not m:
                continue
            resto = re.sub(r"\bE-?mail\b", "", m.group(1), flags=re.I).strip()
            # No v2 a linha do rótulo continua com OUTROS rótulos ("Município / Sigla
            # UF Código IBGE / CEP") — aí o nome é a linha de baixo.
            if re.search(r"Munic[íi]pio|Sigla|CEP|Telefone", resto, re.I):
                resto = ""
            nome = resto or (bloco[j + 1] if j + 1 < len(bloco) else "")
            # v2: "AGENCIA ... LTDA São Bernardo do Campo / SP 35.48708 / 09.710-201".
            # O nome vem em caixa alta e o município não: corta no primeiro pedaço
            # com minúscula, só quando a linha tem "/ UF".
            if re.search(r"/\s*[A-Z]{2}\b", nome):
                partes = []
                for tok in nome.split():
                    if re.search(r"[a-zà-ú]", tok):
                        break
                    partes.append(tok)
                nome = " ".join(partes) or nome
            # Na linha de baixo o e-mail vem colado no fim ("EMPRESA LTDA CONTATO@...").
            nome = re.split(r"\s{2,}|\s+\S+@\S+|\s+(?:CNPJ|CPF|Telefone)\b", nome, flags=re.I)[0].strip(" :-")
            out["cliente"] = nome if nome and not RE_DOC.fullmatch(nome) else None
            break

    _, abaixo = _linha_abaixo(linhas, r"^Descri[çc][ãa]o\s+do\s+Servi[çc]o\s*$")
    m = re.search(r"(?:Descri[çc][ãa]o\s+do\s+Servi[çc]o|Discrimina[çc][ãa]o(?:\s+dos\s+Servi[çc]os)?)\s*:?\s*([^\n]{3,200})", texto, re.I)
    out["descricao"] = abaixo or (m.group(1).strip() if m else None)
    return out


def ler_dasn_texto(texto):
    """Recibo de entrega da DASN-SIMEI (PDF do Simples Nacional), conferido num real."""
    m = re.search(r"Per[íi]odo abrangido[^\n]*?(\d{2}/\d{2}/(\d{4}))\s*a\s*\d{2}/\d{2}/\d{4}", texto, re.I)
    if not m or "SIMEI" not in texto.upper():
        raise ValueError("não parece um recibo da DASN-SIMEI")
    linhas = [ln.strip() for ln in texto.splitlines()]
    out = {"ano": int(m.group(2))}
    m = re.search(r"Receita\s+Bruta\s+Total\s+R\$\s*([\d.]+,\d{2})", texto, re.I)
    out["faturamento_declarado"] = _num_br(m.group(1)) if m else None
    _, abaixo = _linha_abaixo(linhas, r"Data e Hor[áa]rio da Transmiss[ãa]o")
    d = re.search(r"(\d{2})/(\d{2})/(\d{4})", abaixo)
    out["data_entrega"] = f"{d.group(3)}-{d.group(2)}-{d.group(1)}" if d else None
    _, abaixo = _linha_abaixo(linhas, r"N[úu]mero do Recibo")
    out["recibo"] = abaixo.strip() or None
    out["retificadora"] = "RETIFICADORA" in texto.upper()
    _, abaixo = _linha_abaixo(linhas, r"Data da Abertura")
    d = re.match(r"(\d{2})/(\d{2})/(\d{4})", abaixo)
    out["abertura"] = f"{d.group(3)}-{d.group(2)}-{d.group(1)}" if d else None
    # "04/2019 Não 49,90 - 5,00 54,90 54,90": o último número é o Valor Pago. Mês
    # sem pagamento termina em "-" e não entra.
    out["das"] = [{"competencia": f"{a}-{mm}", "valor_pago": _num_br(v)}
                  for mm, a, v in re.findall(r"^(\d{2})/(\d{4})\s+(?:Sim|N[ãa]o)\b.*?\s([\d.]+,\d{2})\s*$", texto, re.M | re.I)]
    return out


def _texto_do_pdf(dados):
    # x_tolerance=1: com o padrão o pdfplumber cola as palavras do DANFSe
    # ("NúmerodaNFS-e"), e nenhum rótulo casa.
    with pdfplumber.open(io.BytesIO(dados)) as pdf:
        texto = "\n".join((pg.extract_text(x_tolerance=1) or "") for pg in pdf.pages)
    if not texto.strip():
        raise ValueError("esse PDF é uma imagem da nota, sem texto pra ler")
    return texto


# — Quanto dá pra pagar ao PF —
_PERIODO_MESES = {"anual": 12, "bienal": 24}


def custo_fixo_mensal(db, month_id):
    """O que a empresa gasta todo mês sem fazer nada: assinaturas (anual/bienal rateada
    por mês), contas fixas (boleto recorrente) e o DAS. Cada série vale pelo seu último
    lançamento até o mês pedido (`_chave_recorrente`, a mesma identidade do gerar
    fixos); série encerrada, cancelada ou — no caso de conta mensal — sem lançamento
    no mês ou no anterior não conta. Retirada pro PF não é custo, fica fora."""
    alvo = db.execute("SELECT ano, ordem FROM months WHERE id=?", (month_id,)).fetchone()
    if not alvo:
        return None
    idx_alvo = alvo["ano"] * 12 + alvo["ordem"]
    ultimas = {}
    for r in db.execute("""SELECT l.*, m.ano * 12 + m.ordem idx FROM lancamentos l JOIN months m ON m.id=l.month_id
                           WHERE l.tipo IN ('assinatura','boleto') AND m.ano * 12 + m.ordem <= ?
                           ORDER BY m.ano, m.ordem, l.id""", (idx_alvo,)):
        # O DAS é gravado como boleto avulso (pontual), mas se repete todo mês.
        das_mei = (r["descricao"] or "").startswith("DAS MEI ")
        if r["tipo"] == "boleto" and ((r["pontual"] and not das_mei) or (r["descricao"] or "").endswith(" → PF")):
            continue
        if das_mei:
            ultimas[("das", "")] = r
            continue
        ultimas[_chave_recorrente(r["tipo"], r["descricao"])] = r
    assinaturas, contas, das = [], [], None
    r = ultimas.pop(("das", ""), None)
    if r and r["idx"] >= idx_alvo - 3:  # avulso por natureza: vale o último dos 3 meses
        das = {"descricao": "DAS MEI", "valor": r["valor"], "periodicidade": "mensal", "por_mes": round(r["valor"] or 0, 2)}
    for r in ultimas.values():
        if r["cancelado"] or (r["encerrado_apos"] and r["idx"] < idx_alvo):
            continue
        meses = _PERIODO_MESES.get(r["periodicidade"] or "", 1)
        if meses == 1 and r["idx"] < idx_alvo - 1:
            continue  # mensal que parou de aparecer
        item = {"descricao": r["descricao"], "valor": r["valor"], "periodicidade": r["periodicidade"] or "mensal",
                "por_mes": round((r["valor"] or 0) / meses, 2)}
        if r["tipo"] == "assinatura":
            assinaturas.append(item)
        else:
            contas.append(item)
    soma = lambda xs: round(sum(x["por_mes"] for x in xs), 2)
    return {"assinaturas": sorted(assinaturas, key=lambda x: -x["por_mes"]),
            "contas": sorted(contas, key=lambda x: -x["por_mes"]),
            "das": das, "total_assinaturas": soma(assinaturas), "total_contas": soma(contas),
            "total": round(soma(assinaturas) + soma(contas) + (das["por_mes"] if das else 0), 2)}


@app.route("/api/pj/custo_fixo")
def api_custo_fixo():
    """Custo fixo do mês + faturamento médio dos 12 meses fechados antes dele (só a
    partir do primeiro com faturamento, senão um MEI novo teria média diluída por
    meses em que a empresa nem existia) e a sobra: uma régua pro salário, não regra."""
    db = get_db()
    month_id = request.args.get("month_id", type=int)
    fixo = custo_fixo_mensal(db, month_id)
    if fixo is None:
        return jsonify({"ok": False, "error": "mês não encontrado"}), 404
    alvo = db.execute("SELECT ano, ordem FROM months WHERE id=?", (month_id,)).fetchone()
    idx = alvo["ano"] * 12 + alvo["ordem"]
    janela = db.execute("SELECT id FROM months WHERE ano * 12 + ordem BETWEEN ? AND ? ORDER BY ano, ordem",
                        (idx - 12, idx - 1)).fetchall()
    entradas = [somas_do_mes(db, m["id"])["entrada"] for m in janela]
    while entradas and not entradas[0]:
        entradas.pop(0)
    media = round(sum(entradas) / len(entradas), 2) if entradas else 0
    return jsonify(dict(fixo, faturamento_medio=media, meses_media=len(entradas),
                        sobra=round(media - fixo["total"], 2)))


@app.route("/api/dasn/ler", methods=["POST"])
def ler_dasn():
    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    try:
        lido = ler_dasn_texto(_texto_do_pdf(arquivo.read()))
    except Exception as e:  # noqa: BLE001 — falha de leitura vira aviso, nunca 500
        return jsonify({"ok": False, "error": f"não consegui ler o recibo ({e})"}), 400
    return jsonify({"ok": True, **lido})


@app.route("/api/notas/ler", methods=["POST"])
def ler_nota_emitida():
    arquivo = request.files.get("file")
    if not arquivo or not arquivo.filename:
        return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
    dados = arquivo.read()
    try:
        if arquivo.filename.lower().endswith(".xml") or dados.lstrip()[:1] == b"<":
            lido = ler_nota_emitida_xml(dados)
        elif arquivo.filename.lower().endswith(".pdf") or dados[:5] == b"%PDF-":
            lido = ler_nota_emitida_texto(_texto_do_pdf(dados))
            # Sem número nem valor, o texto que existe é só cabeçalho/rodapé de uma
            # impressão do navegador (as notas antigas da prefeitura de SP): a nota
            # em si é uma IMAGEM. Preencher só a "data" tirada do rodapé seria pior
            # que não preencher nada.
            if not lido.get("numero") and not lido.get("valor"):
                raise ValueError("esse PDF é uma imagem da nota, sem texto pra ler")
        else:
            return jsonify({"ok": False, "error": "só leio nota em XML ou PDF — imagem fica só anexada"}), 400
    except Exception as e:  # noqa: BLE001 — falha de leitura vira aviso, nunca 500
        app.logger.warning("ler nota emitida falhou: %s", e)
        return jsonify({"ok": False, "error": f"não consegui ler a nota ({e})"}), 400
    lido = {k: v for k, v in lido.items() if v not in (None, "", 0)}
    if not lido:
        return jsonify({"ok": False, "error": "não achei os dados da nota nesse arquivo"}), 400
    return jsonify({"ok": True, **lido})


# — DAS MEI —

def _vencimento_das(ano, mes):
    a, m = (ano + 1, 1) if mes == 12 else (ano, mes + 1)
    return date(a, m, DAS_DIA_VENCIMENTO)


@app.route("/api/das")
def listar_das():
    """As 12 competências do ano, com ou sem registro: a pergunta da tela é "qual
    falta pagar", e um mês sem linha nenhuma é justamente o que falta."""
    ano = request.args.get("ano", type=int) or date.today().year
    db = get_db()
    rows = {r["competencia"]: r for r in db.execute("SELECT * FROM das_mei WHERE competencia LIKE ?", (f"{ano}-%",))}
    ultimo = db.execute("SELECT valor FROM das_mei WHERE valor IS NOT NULL ORDER BY competencia DESC LIMIT 1").fetchone()
    hoje = date.today()
    # Antes da abertura do CNPJ não existe DAS — sem isto o primeiro ano aparecia
    # inteiro "atrasado".
    abertura = (_abertura_empresa(db) or "")[:7]
    out = []
    for mes in range(1, 13):
        comp = f"{ano}-{mes:02d}"
        r = rows.get(comp)
        if not r and comp < abertura:
            continue
        venc = _vencimento_das(ano, mes)
        if r and r["data_pagamento"]:
            status = "pago"
        elif (ano, mes) >= (hoje.year, hoje.month):
            status = "futuro"
        else:
            status = "atrasado" if hoje > venc else "pendente"
        item = _sem_blob(r) if r else {"id": None, "competencia": comp, "valor": None, "data_pagamento": None,
                                        "tem_arquivo": False, "arquivo_nome": None}
        item.update({"mes": mes, "vencimento": venc.isoformat(), "status": status,
                     "valor_sugerido": ultimo["valor"] if ultimo else None})
        out.append(item)
    return jsonify(out)


@app.route("/api/das/<competencia>", methods=["POST"])
def salvar_das(competencia):
    """multipart: valor, data_pagamento (vazio = não pago) + `file` (guia/comprovante).
    Pago gera um boleto já pago em Pagamentos, no mês do pagamento."""
    m = re.fullmatch(r"(\d{4})-(\d{2})", competencia)
    if not m or not 1 <= int(m.group(2)) <= 12:
        return jsonify({"ok": False, "error": "competência inválida"}), 400
    valor, pago_em = _num_form("valor"), _iso_ou_none(request.form.get("data_pagamento"))
    if pago_em and not valor:
        return jsonify({"ok": False, "error": "informe o valor pago"}), 400
    try:
        arq = _arquivo_do_form()
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 413
    db = get_db()
    das_id = _gravar_das(db, competencia, valor, pago_em, arq)
    db.commit()
    return jsonify({"ok": True, "id": das_id})


def _gravar_das(db, competencia, valor, pago_em, arq=None):
    """Grava o DAS e mantém o boleto pago em Despesas em sincronia (sem commit)."""
    ano, mes = competencia.split("-")
    r = db.execute("SELECT * FROM das_mei WHERE competencia=?", (competencia,)).fetchone()
    if r:
        das_id, lanc_id = r["id"], r["lancamento_id"]
        db.execute("UPDATE das_mei SET valor=?, data_pagamento=? WHERE id=?", (valor, pago_em, das_id))
    else:
        das_id, lanc_id = db.execute("INSERT INTO das_mei (competencia, valor, data_pagamento) VALUES (?,?,?)",
                                     (competencia, valor, pago_em)).lastrowid, None
    _gravar_arquivo(db, "das_mei", das_id, arq)
    if lanc_id:
        db.execute("DELETE FROM lancamentos WHERE id=?", (lanc_id,))
        lanc_id = None
    if pago_em:
        d = date.fromisoformat(pago_em)
        lanc_id = db.execute(
            """INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor, pago, pontual, encerrado_apos, dia_vencimento)
               VALUES (?, 'boleto', 'Impostos', ?, ?, 1, 1, 1, ?)""",
            (_month_id_de(db, d.year, d.month), f"DAS MEI {mes}/{ano}", valor, d.day)).lastrowid
    db.execute("UPDATE das_mei SET lancamento_id=? WHERE id=?", (lanc_id, das_id))
    return das_id


# — DASN-SIMEI —

def _empresa_dados(db):
    row = db.execute("SELECT valor FROM config WHERE chave='empresa_dados'").fetchone()
    try:
        return json.loads(row["valor"]) if row and row["valor"] else {}
    except ValueError:
        return {}


def _abertura_empresa(db):
    """Data de abertura do CNPJ: a da consulta à Receita, ou a lida de um recibo da
    DASN (quem nunca consultou o CNPJ também sabe quando abriu)."""
    a = _iso_ou_none(_empresa_dados(db).get("data_inicio_atividade"))
    if a:
        return a
    row = db.execute("SELECT valor FROM config WHERE chave='empresa_abertura'").fetchone()
    return _iso_ou_none(row["valor"]) if row else None


def limite_mei(ano, abertura=None):
    """R$ 81 mil, ou R$ 6.750 por mês a partir do mês de abertura no primeiro ano."""
    a = _iso_ou_none(abertura)
    if a and int(a[:4]) == ano:
        return 6750.0 * (13 - int(a[5:7]))
    return LIMITE_MEI_ANUAL


@app.route("/api/dasn")
def listar_dasn():
    """Uma linha por ano-calendário, do primeiro ano com dado (nota, entrada ou
    abertura do CNPJ) até o corrente. Prazo de entrega: 31 de maio do ano seguinte."""
    db = get_db()
    hoje = date.today()
    abertura = _abertura_empresa(db)
    anos = {hoje.year}
    anos |= {int(r[0]) for r in db.execute("SELECT DISTINCT substr(data,1,4) FROM notas_fiscais") if r[0]}
    anos |= {r[0] for r in db.execute("SELECT DISTINCT m.ano FROM lancamentos l JOIN months m ON m.id=l.month_id WHERE l.tipo='entrada'")}
    if _iso_ou_none(abertura):
        anos.add(int(abertura[:4]))
    regs = {r["ano"]: r for r in db.execute("SELECT * FROM dasn_simei")}
    anos |= set(regs)
    # Todo ano desde o primeiro, sem buraco: um ano sem lançamento nenhum também
    # tinha declaração a entregar (MEI sem faturamento declara zero).
    anos = set(range(min(anos), max(anos) + 1))
    out = []
    for ano in sorted(anos, reverse=True):
        notas = db.execute("SELECT COALESCE(SUM(valor),0) FROM notas_fiscais WHERE substr(COALESCE(competencia, data),1,4)=?",
                           (str(ano),)).fetchone()[0]
        entradas = db.execute("""SELECT COALESCE(SUM(l.valor),0) FROM lancamentos l JOIN months m ON m.id=l.month_id
                                 WHERE l.tipo='entrada' AND l.cancelado=0 AND m.ano=?
                                   AND """ + SQL_SEM_TRANSFERENCIA.replace("categoria", "l.categoria"), (ano,)).fetchone()[0]
        prazo = date(ano + 1, 5, 31)
        r = regs.get(ano)
        if r and r["data_entrega"]:
            status = "entregue"
        elif ano >= hoje.year:
            status = "em_andamento"
        else:
            status = "atrasada" if hoje > prazo else "pendente"
        item = _sem_blob(r) if r else {"id": None, "data_entrega": None, "faturamento_declarado": None,
                                        "tem_arquivo": False, "arquivo_nome": None}
        item.update({"ano": ano, "prazo": prazo.isoformat(), "status": status, "notas": round(notas, 2),
                     "entradas": round(entradas, 2), "limite": limite_mei(ano, abertura)})
        out.append(item)
    return jsonify(out)


@app.route("/api/dasn/<int:ano>", methods=["POST"])
def salvar_dasn(ano):
    """multipart: data_entrega, faturamento_declarado + `file` (recibo/certificado)."""
    try:
        arq = _arquivo_do_form()
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 413
    db = get_db()
    db.execute("""INSERT INTO dasn_simei (ano, data_entrega, faturamento_declarado) VALUES (?,?,?)
                  ON CONFLICT(ano) DO UPDATE SET data_entrega=excluded.data_entrega,
                  faturamento_declarado=excluded.faturamento_declarado""",
               (ano, _iso_ou_none(request.form.get("data_entrega")), _num_form("faturamento_declarado")))
    dasn_id = db.execute("SELECT id FROM dasn_simei WHERE ano=?", (ano,)).fetchone()["id"]
    _gravar_arquivo(db, "dasn_simei", dasn_id, arq)
    db.commit()
    return jsonify({"ok": True, "id": dasn_id})


@app.route("/api/dasn/importar", methods=["POST"])
def importar_dasn():
    """Recibo da DASN inteiro de uma vez: grava a declaração no ano que o recibo diz,
    com o PDF anexado, e marca como pagos os DAS que ele lista com valor pago.

    O recibo não traz a DATA de cada pagamento, então ela entra como o vencimento
    (dia 20 do mês seguinte) — aproximada, mas no mês certo pro Dashboard. DAS que
    já tem pagamento registrado não é tocado: o que a pessoa lançou à mão vale mais."""
    try:
        arq = _arquivo_do_form()
        if not arq:
            return jsonify({"ok": False, "error": "nenhum arquivo enviado"}), 400
        lido = ler_dasn_texto(_texto_do_pdf(arq[2]))
    except Exception as e:  # noqa: BLE001 — falha de leitura vira aviso, nunca 500
        return jsonify({"ok": False, "error": f"não consegui ler o recibo ({e})"}), 400
    db = get_db()
    db.execute("""INSERT INTO dasn_simei (ano, data_entrega, faturamento_declarado) VALUES (?,?,?)
                  ON CONFLICT(ano) DO UPDATE SET data_entrega=excluded.data_entrega,
                  faturamento_declarado=excluded.faturamento_declarado""",
               (lido["ano"], lido["data_entrega"], lido["faturamento_declarado"]))
    dasn_id = db.execute("SELECT id FROM dasn_simei WHERE ano=?", (lido["ano"],)).fetchone()["id"]
    _gravar_arquivo(db, "dasn_simei", dasn_id, arq)
    if lido.get("abertura"):
        db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES ('empresa_abertura', ?)", (lido["abertura"],))
    marcados = 0
    for das in lido["das"]:
        atual = db.execute("SELECT data_pagamento FROM das_mei WHERE competencia=?", (das["competencia"],)).fetchone()
        if atual and atual["data_pagamento"]:
            continue
        a, m = map(int, das["competencia"].split("-"))
        _gravar_das(db, das["competencia"], das["valor_pago"], _vencimento_das(a, m).isoformat())
        marcados += 1
    db.commit()
    return jsonify({"ok": True, "ano": lido["ano"], "das_marcados": marcados, "das_no_recibo": len(lido["das"])})


# — Dados do CNPJ —

def cnpj_valido(cnpj):
    d = re.sub(r"\D", "", cnpj or "")
    if len(d) != 14 or d == d[0] * 14:
        return False
    for n in (12, 13):
        pesos = list(range(n - 7, 1, -1)) + list(range(9, 1, -1))
        resto = sum(int(x) * p for x, p in zip(d[:n], pesos)) % 11
        if int(d[n]) != (0 if resto < 2 else 11 - resto):
            return False
    return True


@app.route("/api/empresa")
def dados_empresa():
    db = get_db()
    cnpj = db.execute("SELECT valor FROM config WHERE chave='empresa_cnpj'").fetchone()
    quando = db.execute("SELECT valor FROM config WHERE chave='empresa_consultado_em'").fetchone()
    return jsonify({"cnpj": cnpj["valor"] if cnpj else None, "dados": _empresa_dados(db),
                    "consultado_em": quando["valor"] if quando else None,
                    "abertura": _abertura_empresa(db)})


@app.route("/api/empresa/consultar", methods=["POST"])
def consultar_empresa():
    """Situação cadastral na Receita via BrasilAPI (pública, sem token). O CNPJ fica
    gravado mesmo se a consulta falhar — sem internet a tela ainda sabe qual é."""
    cnpj = re.sub(r"\D", "", (request.get_json(force=True) or {}).get("cnpj") or "")
    if not cnpj_valido(cnpj):
        return jsonify({"ok": False, "error": "CNPJ inválido"}), 400
    db = get_db()
    db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES ('empresa_cnpj', ?)", (cnpj,))
    db.commit()
    try:
        req = urllib.request.Request(f"https://brasilapi.com.br/api/cnpj/v1/{cnpj}",
                                     headers={"User-Agent": "ControleFinanceiro/1.0"})
        with urllib.request.urlopen(req, timeout=12) as r:
            dados = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        msg = "CNPJ não encontrado na Receita" if e.code == 404 else f"consulta falhou (HTTP {e.code})"
        return jsonify({"ok": False, "error": msg}), 502
    except (urllib.error.URLError, TimeoutError, ValueError):
        return jsonify({"ok": False, "error": "sem conexão com a consulta de CNPJ — tente de novo"}), 502
    db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES ('empresa_dados', ?)", (json.dumps(dados, ensure_ascii=False),))
    db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES ('empresa_consultado_em', ?)",
               (datetime.now().isoformat(timespec="seconds"),))
    db.commit()
    return jsonify({"ok": True, "dados": dados})


@app.route("/api/export/lancamentos.csv")
def export_lancamentos_csv():
    """Exporta lançamentos (entrada/boleto/cartão/assinatura) em CSV — abre direto no Excel.
    Filtra por ano se ?ano= vier, senão exporta tudo. Útil pra IR/conferência externa."""
    ano = request.args.get("ano", type=int)
    db = get_db()
    query = """SELECT m.ano, m.nome as mes, l.tipo, l.categoria, l.descricao, l.valor,
                      l.data_vencimento, l.dia_vencimento, l.mes_vencimento, l.ano_vencimento
               FROM lancamentos l JOIN months m ON m.id = l.month_id"""
    params = []
    if ano:
        query += " WHERE m.ano=?"
        params.append(ano)
    query += " ORDER BY m.ano, m.ordem, l.tipo, l.id"
    rows = db.execute(query, params).fetchall()

    output = io.StringIO()
    writer = csv.writer(output, delimiter=";")  # ; abre certo no Excel em pt-BR
    writer.writerow(["Ano", "Mês", "Tipo", "Categoria", "Descrição", "Valor", "Vencimento"])
    for r in rows:
        valor_str = f"{r['valor']:.2f}".replace(".", ",")
        # Assinatura anual: "dia D de Mês" (sem ano, repete todo ano). Bienal: mesma
        # coisa + "/AAAA" (ano explícito, ver ano_vencimento). Boleto/assinatura
        # mensal: só o dia. Legado sem nenhum dos dois: data_vencimento como já era.
        if r["mes_vencimento"] and r["ano_vencimento"]:
            vencimento = f"dia {r['dia_vencimento']} de {MESES[r['mes_vencimento'] - 1]}/{r['ano_vencimento']}"
        elif r["mes_vencimento"]:
            vencimento = f"dia {r['dia_vencimento']} de {MESES[r['mes_vencimento'] - 1]}"
        elif r["dia_vencimento"]:
            vencimento = f"dia {r['dia_vencimento']}"
        else:
            vencimento = r["data_vencimento"] or ""
        writer.writerow([r["ano"], r["mes"], r["tipo"], r["categoria"] or "", r["descricao"], valor_str, vencimento])

    filename = f"lancamentos-{ano}.csv" if ano else "lancamentos-todos-os-anos.csv"
    resp = Response("﻿" + output.getvalue(), mimetype="text/csv")  # BOM: Excel detecta UTF-8 certo
    resp.headers["Content-Disposition"] = f"attachment; filename={filename}"
    return resp


@app.route("/api/config/<chave>", methods=["PUT"])
def set_config(chave):
    # Credenciais de login não passam por aqui — só pela troca de senha dedicada
    # (/api/auth/senha, que confere a senha atual e faz o hash certo) ou pelo
    # primeiro acesso em /login, senão dava pra sobrescrever a senha em texto puro.
    # O PIN também não: ele só entra por /api/pin, que confere a senha (ou o PIN
    # atual) e grava hash — por aqui daria pra escrevê-lo em claro.
    if chave in CHAVES_DA_INSTALACAO or chave == PIN_HASH:
        return jsonify({"ok": False, "error": "chave protegida"}), 403
    data = request.get_json(force=True)
    valor = data.get("valor", "")
    db = get_db()
    db.execute(
        "INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
        (chave, valor),
    )
    db.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Alerta de vencimento via Telegram — chamado por um systemd timer diário
# (deploy/controle-financeiro-telegram.timer), não pelo navegador. Credenciais
# (telegram_bot_token/telegram_chat_id) ficam em `config`, mesmo padrão do
# brapi_token. Sem "resumo diário" fixo de propósito (decisão do usuário) — só
# manda mensagem quando existe algo vencendo/atrasado pra não virar spam diário
# sem conteúdo relevante.
# ---------------------------------------------------------------------------
def enviar_telegram(bot_token, chat_id, texto):
    token_mascarado = f"{bot_token[:6]}…" if bot_token else "(vazio)"
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    body = json.dumps({"chat_id": chat_id, "text": texto, "parse_mode": "HTML"}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    logger.info("Telegram: enviando pra chat_id=%s (token=%s)", chat_id, token_mascarado)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        # urlopen levanta HTTPError pra qualquer resposta 4xx/5xx (token inválido =
        # 401, chat_id inválido = 400 etc.) em vez de retornar normalmente — sem
        # tratar isso à parte, o erro real (payload.description da API do Telegram,
        # ex: "chat not found") se perdia, e só sobrava o genérico "HTTP Error 400".
        corpo = e.read().decode(errors="replace")
        try:
            descricao = json.loads(corpo).get("description")
        except json.JSONDecodeError:
            descricao = None
        msg = descricao or f"HTTP {e.code}: {e.reason}"
        logger.error("Telegram: falha ao enviar (chat_id=%s): %s — corpo: %s", chat_id, msg, corpo[:500])
        raise ValueError(msg) from e
    except urllib.error.URLError as e:
        logger.error("Telegram: falha de rede ao tentar enviar (chat_id=%s): %s", chat_id, e)
        raise ValueError(f"falha de rede: {e.reason}") from e
    if not payload.get("ok"):
        descricao = payload.get("description", "erro desconhecido da API do Telegram")
        logger.error("Telegram: API respondeu ok=false (chat_id=%s): %s", chat_id, descricao)
        raise ValueError(descricao)
    logger.info("Telegram: mensagem enviada com sucesso (chat_id=%s, message_id=%s)", chat_id, payload.get("result", {}).get("message_id"))


def montar_mensagem_vencimentos(itens, ativos, dias_max):
    """Separa por urgência em vez de uma lista só — atrasado / vence hoje-amanhã
    (o 'aviso 1 dia antes' pedido) / resto da janela — pra bater o olho e saber o
    que precisa de ação HOJE sem ler item por item. `itens` = lançamentos
    (buscar_lancamentos_vencendo), `ativos` = renda fixa vencendo
    (buscar_ativos_vencendo) — seções independentes, cada uma só aparece se tiver
    algo dentro."""
    if not itens and not ativos:
        return None
    atrasados = [i for i in itens if i["dias_vencimento"] < 0]
    hoje_amanha = [i for i in itens if 0 <= i["dias_vencimento"] <= 1]
    resto = [i for i in itens if i["dias_vencimento"] > 1]

    linhas = []
    if atrasados:
        linhas.append("<b>⚠️ Atrasado(s)</b>")
        for i in atrasados:
            linhas.append(f"• {i['descricao']} — R$ {fmt_brl(i['valor'])} (ATRASADO {-i['dias_vencimento']}d)")
    if hoje_amanha:
        linhas.append("<b>🚨 Vence hoje/amanhã</b>")
        for i in hoje_amanha:
            quando = "hoje" if i["dias_vencimento"] == 0 else "amanhã"
            linhas.append(f"• {i['descricao']} — R$ {fmt_brl(i['valor'])} (vence {quando})")
    if resto:
        linhas.append(f"<b>📅 Vence nos próximos {dias_max} dias</b>")
        for i in resto:
            linhas.append(f"• {i['descricao']} — R$ {fmt_brl(i['valor'])} (vence em {i['dias_vencimento']}d)")
    if ativos:
        linhas.append("<b>📈 Investimento vencendo</b>")
        for a in ativos:
            quando = "hoje" if a["dias_vencimento"] == 0 else ("amanhã" if a["dias_vencimento"] == 1 else f"em {a['dias_vencimento']}d")
            linhas.append(f"• {a['nome']} — vence {quando}")
    return "\n".join(linhas)


@app.route("/api/notificacoes/telegram/vencimentos", methods=["POST"])
def notificar_telegram_vencimentos():
    """Rota chamada pelo timer (curl -X POST), não pela UI. dias_max opcional via
    JSON body, default 3 (mais curto que o painel de notificação in-app, que usa 7 —
    aqui é alerta ativo por push, então fica mais restrito pra não incomodar cedo demais).
    Ativos de renda fixa vencendo usam uma janela própria mais curta (7 dias, ver
    buscar_ativos_vencendo) — diferente do radar de 30 dias do painel in-app, senão
    o mesmo ativo apareceria em toda mensagem diária por quase um mês seguido."""
    db = get_db()
    if not canal_ativo(db, "telegram"):
        return jsonify({"ok": True, "enviado": False, "motivo": "canal Telegram desligado nas Configurações"})
    bot_token = db.execute("SELECT valor FROM config WHERE chave='telegram_bot_token'").fetchone()
    chat_id = db.execute("SELECT valor FROM config WHERE chave='telegram_chat_id'").fetchone()
    if not bot_token or not bot_token["valor"] or not chat_id or not chat_id["valor"]:
        return jsonify({"ok": False, "error": "Telegram não configurado (bot token/chat id ausentes)"}), 400

    dias_max = (request.get_json(silent=True) or {}).get("dias_max", 3)
    itens = buscar_lancamentos_vencendo(dias_max=dias_max)
    ativos_vencendo = buscar_ativos_vencendo(dias_max=7)
    mensagem = montar_mensagem_vencimentos(itens, ativos_vencendo, dias_max)
    if not mensagem:
        logger.info("Telegram: rotina de vencimentos rodou, nada vencendo nos próximos %s dias", dias_max)
        return jsonify({"ok": True, "enviado": False, "motivo": "nada vencendo nesse período"})
    try:
        enviar_telegram(bot_token["valor"], chat_id["valor"], mensagem)
    except Exception as e:
        logger.exception("Telegram: rotina de vencimentos falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True, "enviado": True, "itens": len(itens), "ativos": len(ativos_vencendo)})


def montar_resumo_quinzenal():
    """Resumo geral do mês corrente até hoje (entradas, saídas, saldo, patrimônio
    investido) — usa resumo_financeiro_mes(), mesma conta de api_dashboard(). Devolve
    None se o mês atual (calendário) ainda não estiver cadastrado em `months`."""
    db = get_db()
    hoje = date.today()
    m = db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (hoje.year, hoje.month)).fetchone()
    if not m:
        return None
    r = resumo_financeiro_mes(db, m)
    linhas = [
        f"<b>📊 Resumo quinzenal — {m['nome']}/{m['ano']}</b>",
        f"Entradas até hoje: R$ {fmt_brl(r['entradas'])}",
        f"Saídas até hoje: R$ {fmt_brl(r['saidas'])}",
        f"Saldo: R$ {fmt_brl(r['saldo'])}",
        f"Patrimônio investido: R$ {fmt_brl(r['total_investido'])}",
    ]
    return "\n".join(linhas)


@app.route("/api/notificacoes/telegram/resumo_quinzenal", methods=["POST"])
def notificar_telegram_resumo_quinzenal():
    """Chamada todo dia pelo timer (deploy/controle-financeiro-resumo-quinzenal.timer)
    — só manda mensagem nos dias 1 e 15; nos outros dias é um no-op silencioso. Decidir
    isso aqui (em vez de no systemd) evita depender de sintaxe de calendário systemd
    pra 'a cada 15 dias', e mantém a mesma filosofia das outras rotas de notificação:
    o timer só dispara, a rota decide se há algo a enviar."""
    if date.today().day not in (1, 15):
        return jsonify({"ok": True, "enviado": False, "motivo": "hoje não é dia de resumo quinzenal"})
    db = get_db()
    if not canal_ativo(db, "telegram"):
        return jsonify({"ok": True, "enviado": False, "motivo": "canal Telegram desligado nas Configurações"})
    creds = credenciais_telegram_ou_erro(db)
    if not creds:
        return jsonify({"ok": False, "error": "Telegram não configurado (bot token/chat id ausentes)"}), 400
    mensagem = montar_resumo_quinzenal()
    if not mensagem:
        return jsonify({"ok": True, "enviado": False, "motivo": "mês atual (calendário) ainda não cadastrado"})
    try:
        enviar_telegram(creds[0], creds[1], mensagem)
    except Exception as e:
        logger.exception("Telegram: resumo quinzenal falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True, "enviado": True})


def montar_resumo_mensal():
    """Fechamento do mês corrente (mesmos totais do resumo quinzenal, mas do mês
    inteiro já fechado) + lista de boletos/assinaturas mensais que vão vencer no mês
    seguinte. Antes de listar o mês seguinte, garante que ele existe em `months`
    (inclusive na virada de ano) e que os fixos foram encadeados pra ele — reaproveita
    _garantir_ano_seedado e _gerar_fixos_do_mes_core em vez de duplicar essa lógica.
    Devolve None se o mês atual (calendário) ainda não estiver cadastrado."""
    db = get_db()
    hoje = date.today()
    mes_atual = db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (hoje.year, hoje.month)).fetchone()
    if not mes_atual:
        return None

    r = resumo_financeiro_mes(db, mes_atual)
    linhas = [
        f"<b>🗓️ Fechamento do mês — {mes_atual['nome']}/{mes_atual['ano']}</b>",
        f"Entradas: R$ {fmt_brl(r['entradas'])}",
        f"Saídas: R$ {fmt_brl(r['saidas'])}",
        f"Saldo: R$ {fmt_brl(r['saldo'])}",
        f"Patrimônio investido: R$ {fmt_brl(r['total_investido'])}",
    ]

    proximo_ordem = mes_atual["ordem"] + 1
    proximo_ano = mes_atual["ano"]
    if proximo_ordem > 12:
        proximo_ordem = 1
        proximo_ano += 1
    _garantir_ano_seedado(db, proximo_ano)
    proximo_mes = db.execute(
        "SELECT * FROM months WHERE ano=? AND ordem=?", (proximo_ano, proximo_ordem)
    ).fetchone()
    if proximo_mes:
        _gerar_fixos_do_mes_core(db, proximo_mes["id"])
        contas = db.execute(
            """SELECT descricao, valor FROM lancamentos
               WHERE month_id=? AND cancelado=0
               AND (tipo='boleto' OR (tipo='assinatura' AND periodicidade='mensal'))
               ORDER BY dia_vencimento IS NULL, dia_vencimento, valor DESC""",
            (proximo_mes["id"],),
        ).fetchall()
        if contas:
            linhas.append(f"<b>📋 Contas que vêm — {proximo_mes['nome']}/{proximo_mes['ano']}</b>")
            for c in contas:
                linhas.append(f"• {c['descricao']} — R$ {fmt_brl(c['valor'])}")

    return "\n".join(linhas)


@app.route("/api/notificacoes/telegram/resumo_mensal", methods=["POST"])
def notificar_telegram_resumo_mensal():
    """Chamada todo dia pelo timer (deploy/controle-financeiro-resumo-mensal.timer) —
    só manda mensagem no último dia do mês corrente; nos outros dias é um no-op
    silencioso, mesma filosofia do resumo quinzenal (a rota decide, o timer só chama)."""
    hoje = date.today()
    ultimo_dia_do_mes = calendar.monthrange(hoje.year, hoje.month)[1]
    if hoje.day != ultimo_dia_do_mes:
        return jsonify({"ok": True, "enviado": False, "motivo": "hoje não é o último dia do mês"})
    db = get_db()
    if not canal_ativo(db, "telegram"):
        return jsonify({"ok": True, "enviado": False, "motivo": "canal Telegram desligado nas Configurações"})
    creds = credenciais_telegram_ou_erro(db)
    if not creds:
        return jsonify({"ok": False, "error": "Telegram não configurado (bot token/chat id ausentes)"}), 400
    mensagem = montar_resumo_mensal()
    if not mensagem:
        return jsonify({"ok": True, "enviado": False, "motivo": "mês atual (calendário) ainda não cadastrado"})
    try:
        enviar_telegram(creds[0], creds[1], mensagem)
    except Exception as e:
        logger.exception("Telegram: resumo mensal falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True, "enviado": True})


@app.route("/api/notificacoes/telegram/testar", methods=["POST"])
def testar_telegram():
    db = get_db()
    bot_token = db.execute("SELECT valor FROM config WHERE chave='telegram_bot_token'").fetchone()
    chat_id = db.execute("SELECT valor FROM config WHERE chave='telegram_chat_id'").fetchone()
    if not bot_token or not bot_token["valor"] or not chat_id or not chat_id["valor"]:
        return jsonify({"ok": False, "error": "Preencha bot token e chat id antes de testar"}), 400
    try:
        enviar_telegram(bot_token["valor"], chat_id["valor"], "✅ Muquirana conectado! Você vai receber alertas de vencimento por aqui.")
    except Exception as e:
        logger.exception("Telegram: teste manual (botão Configurações) falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True})


def credenciais_telegram_ou_erro(db):
    """Helper comum às rotas de teste abaixo — devolve (bot_token, chat_id) ou
    levanta com a resposta de erro pronta se Telegram não estiver configurado."""
    bot_token = db.execute("SELECT valor FROM config WHERE chave='telegram_bot_token'").fetchone()
    chat_id = db.execute("SELECT valor FROM config WHERE chave='telegram_chat_id'").fetchone()
    if not bot_token or not bot_token["valor"] or not chat_id or not chat_id["valor"]:
        return None
    return bot_token["valor"], chat_id["valor"]


@app.route("/api/notificacoes/telegram/testar_exemplo", methods=["POST"])
def testar_telegram_exemplo():
    """Manda um exemplo com dados FICTÍCIOS (prefixado '🧪 EXEMPLO' pra nunca ser
    confundido com um alerta de verdade) — reaproveita montar_mensagem_vencimentos()
    de propósito, pra garantir que o exemplo bate exatamente com o formato real,
    mesmo se o usuário não tiver nada vencendo agora pra testar com dado de verdade."""
    db = get_db()
    creds = credenciais_telegram_ou_erro(db)
    if not creds:
        return jsonify({"ok": False, "error": "Preencha bot token e chat id antes de testar"}), 400
    itens_exemplo = [
        {"descricao": "Conta de luz (exemplo)", "valor": 189.90, "dias_vencimento": -1},
        {"descricao": "Internet (exemplo)", "valor": 99.90, "dias_vencimento": 0},
        {"descricao": "Fatura do cartão (exemplo)", "valor": 450.00, "dias_vencimento": 1},
        {"descricao": "Aluguel (exemplo)", "valor": 1800.00, "dias_vencimento": 3},
    ]
    ativos_exemplo = [{"nome": "CDB Exemplo", "dias_vencimento": 2}]
    corpo = montar_mensagem_vencimentos(itens_exemplo, ativos_exemplo, dias_max=3)
    mensagem = "🧪 <b>EXEMPLO</b> — os itens abaixo são fictícios, só pra mostrar o formato:\n\n" + corpo
    try:
        enviar_telegram(creds[0], creds[1], mensagem)
    except Exception as e:
        logger.exception("Telegram: teste de exemplo (vencimentos) falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True})


@app.route("/api/notificacoes/telegram/testar_backup", methods=["POST"])
def testar_telegram_backup():
    """Mesmo texto que deploy/backup_to_drive.sh manda de verdade se o backup pro
    Drive falhar — aqui só pra conferir o formato, sem mexer no backup real."""
    db = get_db()
    creds = credenciais_telegram_ou_erro(db)
    if not creds:
        return jsonify({"ok": False, "error": "Preencha bot token e chat id antes de testar"}), 400
    mensagem = "🧪 EXEMPLO — isso é só um teste.\n🔴 Backup do Muquirana falhou: pasta do Drive não montada (exemplo)"
    try:
        enviar_telegram(creds[0], creds[1], mensagem)
    except Exception as e:
        logger.exception("Telegram: teste de exemplo (backup) falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True})


@app.route("/api/notificacoes/telegram/backup_falhou", methods=["POST"])
def notificar_telegram_backup_falhou():
    """Chamada por deploy/backup.sh (via cron_token) quando a cópia local diária do
    banco falha (ex: disco cheio) — mesmo texto/formato de testar_telegram_backup
    acima, mas em cima de um motivo real em vez de exemplo fixo."""
    db = get_db()
    if not canal_ativo(db, "telegram"):
        return jsonify({"ok": True, "enviado": False, "motivo": "canal Telegram desligado nas Configurações"})
    creds = credenciais_telegram_ou_erro(db)
    if not creds:
        return jsonify({"ok": False, "error": "Telegram não configurado"}), 400
    motivo = (request.get_json(silent=True) or {}).get("motivo", "motivo desconhecido")
    mensagem = f"🔴 Backup do Muquirana falhou: {motivo}"
    try:
        enviar_telegram(creds[0], creds[1], mensagem)
    except Exception as e:
        logger.exception("Telegram: aviso de backup falhou (envio do aviso) também falhou")
        return jsonify({"ok": False, "error": str(e)}), 502
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Assistente por IA via Telegram (OpenRouter, tool calling) — usuário manda
# mensagem em português (via telegram_bot.py, que só encaminha o texto de
# quem já é o chat_id configurado), um modelo decide qual das ferramentas
# abaixo chamar, ou responde direto se não for algo que precise mexer em
# dado nenhum. Sem histórico de conversa entre mensagens (cada uma é
# isolada) e sem um segundo round-trip pra "lapidar" a resposta final — o
# resultado da ferramenta já sai formatado em texto aqui mesmo, pra gastar
# só 1 chamada à API por mensagem (o free tier da OpenRouter é limitado a
# ~50/dia).
# ---------------------------------------------------------------------------
def resolver_mes_atual(db):
    hoje = date.today()
    return db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (hoje.year, hoje.month)).fetchone()


def _normalizar_texto(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn").lower()


def resolver_mes_pedido(db, args):
    """Resolve o mês que a ferramenta deve consultar: usa 'mes' (nome ou número,
    ex: 'julho' ou '7') e 'ano' (opcional, padrão o ano do mês atual) vindos dos
    args da IA, e cai no mês atual (resolver_mes_atual) quando 'mes' não vier —
    sem isso, toda pergunta tipo 'rendimento de julho' respondia com o mês atual."""
    mes_arg = (args.get("mes") or "").strip()
    if not mes_arg:
        return resolver_mes_atual(db)
    hoje = date.today()
    ano_arg = args.get("ano")
    ano = int(ano_arg) if ano_arg else hoje.year
    if mes_arg.isdigit():
        ordem = int(mes_arg)
    else:
        alvo = _normalizar_texto(mes_arg)
        ordem = next((i for i, nome in enumerate(MESES, start=1) if _normalizar_texto(nome).startswith(alvo)), None)
    if not ordem:
        return None
    return db.execute("SELECT * FROM months WHERE ano=? AND ordem=?", (ano, ordem)).fetchone()


def fmt_brl(valor):
    """Formata em real: separador de milhar '.', decimal ',' — igual ao fmtBRL() do
    frontend (app.js). As respostas do assistente iam pro Telegram com R$ no padrão
    americano (223191.75), difícil de ler num número grande."""
    texto = f"{valor:,.2f}"
    return texto.replace(",", "_").replace(".", ",").replace("_", ".")


def _somas_lancamentos_do_mes(db, month_id):
    return somas_do_mes(db, month_id)


def _mes_nao_encontrado(args):
    mes_arg = args.get("mes")
    return f'Não encontrei "{mes_arg}" cadastrado no app.' if mes_arg else "Não encontrei o mês atual cadastrado no app."


def ferr_saldo_do_mes(db, args):
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    r = resumo_financeiro_mes(db, mes)
    entradas, saidas = r["entradas"], r["saidas"]
    return (
        f"💰 Saldo de {mes['nome']}/{mes['ano']}: R$ {fmt_brl(entradas - saidas)} "
        f"(entradas R$ {fmt_brl(entradas)}, saídas R$ {fmt_brl(saidas)})"
    )


def ferr_resumo_do_mes(db, args):
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    somas = _somas_lancamentos_do_mes(db, mes["id"])
    boletos, cartao, assinatura = somas.get("boleto", 0), somas.get("cartao", 0), somas.get("assinatura", 0)
    # Totais pela MESMA conta da home (inclui as parcelas do cartão) — antes o
    # assistente somava só os três tipos e reportava um saldo maior que o Dashboard.
    r = resumo_financeiro_mes(db, mes)
    entradas, saidas = r["entradas"], r["saidas"]
    cartao += saidas - (boletos + cartao + assinatura)
    pct = (saidas / entradas * 100) if entradas else 0
    return (
        f"📊 <b>Resumo de {mes['nome']}/{mes['ano']}</b>\n"
        f"Entradas: R$ {fmt_brl(entradas)}\n"
        f"Pagamentos: R$ {fmt_brl(boletos)} · Cartão: R$ {fmt_brl(cartao)} · Assinaturas: R$ {fmt_brl(assinatura)}\n"
        f"Total saídas: R$ {fmt_brl(saidas)} ({pct:.0f}% das entradas)"
    )


def ferr_proximos_vencimentos(db, args):
    dias_max = int(args.get("dias_max") or 7)
    itens = buscar_lancamentos_vencendo(dias_max=dias_max)
    ativos = buscar_ativos_vencendo(dias_max=dias_max)
    if not itens and not ativos:
        return f"Nada vencendo nos próximos {dias_max} dias. 🎉"
    linhas = []
    for i in itens:
        tag = f"ATRASADO {-i['dias_vencimento']}d" if i["dias_vencimento"] < 0 else f"{i['dias_vencimento']}d"
        linhas.append(f"• {i['descricao']} — R$ {fmt_brl(i['valor'])} ({tag})")
    for a in ativos:
        linhas.append(f"• {a['nome']} (investimento) — vence em {a['dias_vencimento']}d")
    return "📅 <b>Vencendo</b>\n" + "\n".join(linhas)


def ferr_gasto_por_categoria(db, args):
    categoria = (args.get("categoria") or "").strip()
    if not categoria:
        return "Preciso saber a categoria pra consultar."
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    row = db.execute(
        "SELECT SUM(valor) total, COUNT(*) qtd FROM lancamentos WHERE month_id=? AND cancelado=0 AND categoria LIKE ?",
        (mes["id"], f"%{categoria}%"),
    ).fetchone()
    total = row["total"] or 0
    if not total:
        return f'Não achei nenhum gasto em "{categoria}" em {mes["nome"]}/{mes["ano"]}.'
    return f'💳 "{categoria}" em {mes["nome"]}/{mes["ano"]}: R$ {fmt_brl(total)} ({row["qtd"]} lançamento(s))'


def ferr_buscar_lancamento(db, args):
    termo = (args.get("termo") or "").strip()
    if not termo:
        return "Preciso de um termo pra buscar."
    rows = db.execute(
        """SELECT l.*, m.nome as mes_nome, m.ano as mes_ano FROM lancamentos l JOIN months m ON m.id = l.month_id
           WHERE l.descricao LIKE ? ORDER BY m.ano DESC, m.ordem DESC LIMIT 10""",
        (f"%{termo}%",),
    ).fetchall()
    if not rows:
        return f'Não encontrei nada com "{termo}".'
    linhas = [f"• {r['descricao']} — R$ {fmt_brl(r['valor'])} ({r['mes_nome']}/{r['mes_ano']})" for r in rows]
    return f'🔍 Encontrei {len(rows)} resultado(s) pra "{termo}":\n' + "\n".join(linhas)


def ferr_listar_assinaturas(db, args):
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    rows = db.execute(
        """SELECT * FROM lancamentos WHERE month_id=? AND tipo='assinatura' AND cancelado=0
           ORDER BY valor DESC""",
        (mes["id"],),
    ).fetchall()
    if not rows:
        return f"Não encontrei nenhuma assinatura cadastrada em {mes['nome']}/{mes['ano']}."
    total = sum(r["valor"] or 0 for r in rows)
    linhas = [f"• {r['descricao']} — R$ {fmt_brl(r['valor'])}" + (" (paga)" if r["pago"] else "") for r in rows]
    return (
        f"📋 <b>Assinaturas de {mes['nome']}/{mes['ano']}</b> ({len(rows)}, total R$ {fmt_brl(total)}):\n"
        + "\n".join(linhas)
    )


def _valor_investido_com_estimativa(comp):
    """Valor investido do ativo no mês. Virou um apelido de `valor_efetivo`: o
    fallback pro saldo de abertura que morava aqui passou pra dentro de
    compute_ativo_mensal, onde vale pra todo mundo de uma vez. Fica pelo nome, que é
    o que os resumos do Telegram leem."""
    return comp.get("valor_efetivo") or 0


def ferr_posicao_investimentos(db, args):
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    # Sem filtro por `status`: a pergunta é sobre UM mês, e um ativo encerrado depois
    # dele ainda tinha posição lá. Quem zera o que já tinha sido resgatado até o mês
    # pedido é compute_ativo_mensal (encerrado_month_id), e aí o ativo entra valendo
    # 0 e não aparece no resumo.
    ativos = db.execute("SELECT * FROM ativos").fetchall()
    totais, total_geral = {}, 0
    for a in ativos:
        am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (a["id"], mes["id"])).fetchone()
        valor = _valor_investido_com_estimativa(compute_ativo_mensal(db, a, mes, am))
        grupo = grupo_do_ativo(a)
        totais[grupo] = totais.get(grupo, 0) + valor
        total_geral += valor
    if not total_geral:
        return "Não encontrei nenhum investimento com saldo."
    linhas = [
        f"• {g} — R$ {fmt_brl(v)} ({v / total_geral * 100:.0f}%)"
        for g, v in sorted(totais.items(), key=lambda x: -x[1])
    ]
    return f"📈 <b>Total investido: R$ {fmt_brl(total_geral)}</b>\n\n" + "\n".join(linhas)


def ferr_rendimento_do_mes(db, args):
    mes = resolver_mes_pedido(db, args)
    if not mes:
        return _mes_nao_encontrado(args)
    # Idem ferr_posicao_investimentos: o corte certo é por mês, não pela coluna.
    ativos = db.execute("SELECT * FROM ativos").fetchall()
    renda_total = 0
    valorizacao_total = 0
    for a in ativos:
        am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (a["id"], mes["id"])).fetchone()
        comp = compute_ativo_mensal(db, a, mes, am)
        renda_total += renda_do_mes(comp)
        valorizacao_total += valorizacao_do_mes(comp)
    cdi_mes = (mes["cdi"] or 0) * 100
    texto = f"📈 Renda de {mes['nome']}/{mes['ano']}: R$ {fmt_brl(renda_total)} (juros líquidos + proventos; CDI do mês: {cdi_mes:.2f}%)"
    if valorizacao_total:
        sinal = "+" if valorizacao_total >= 0 else "-"
        texto += f"\nValorização da renda variável no mês: {sinal}R$ {fmt_brl(abs(valorizacao_total))} (não realizada)"
    return texto


def ferr_registrar_gasto(db, args):
    descricao = (args.get("descricao") or "").strip()
    valor = args.get("valor")
    categoria = (args.get("categoria") or "").strip() or None
    tipo = (args.get("tipo") or "cartao").strip()
    if tipo not in ("cartao", "boleto"):
        tipo = "cartao"
    if not descricao or not valor:
        return "Preciso de uma descrição e um valor pra registrar o gasto."
    mes = resolver_mes_atual(db)
    if not mes:
        return "Não encontrei o mês atual cadastrado no app."
    db.execute(
        "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
        (mes["id"], tipo, categoria, descricao, float(valor)),
    )
    db.commit()
    rotulo = "Pagamento" if tipo == "boleto" else "Cartão"
    return f"✅ Registrado: {descricao} — R$ {fmt_brl(float(valor))} ({rotulo})"


def ferr_registrar_compra_parcelada(db, args):
    item = (args.get("item") or "").strip()
    valor_total = args.get("valor_total")
    parcelas = int(args.get("parcelas") or 1)
    categoria = (args.get("categoria") or "").strip() or None
    if not item or not valor_total:
        return "Preciso do nome do item e do valor total pra registrar a compra parcelada."
    mes = resolver_mes_atual(db)
    if not mes:
        return "Não encontrei o mês atual cadastrado no app."
    db.execute(
        """INSERT INTO compras_vendas (tipo, item, categoria, qtd, valor_unit, parcelas, month_id, status)
           VALUES ('compra',?,?,1,?,?,?,'Pendente')""",
        (item, categoria, float(valor_total), parcelas, mes["id"]),
    )
    db.commit()
    valor_parcela = float(valor_total) / parcelas if parcelas else float(valor_total)
    return f"✅ Registrado: {item} — {parcelas}x de R$ {fmt_brl(valor_parcela)} (total R$ {fmt_brl(float(valor_total))})"


def ferr_registrar_entrada(db, args):
    descricao = (args.get("descricao") or "").strip()
    valor = args.get("valor")
    categoria = (args.get("categoria") or "").strip() or None
    if not descricao or not valor:
        return "Preciso de uma descrição e um valor pra registrar a entrada."
    mes = resolver_mes_atual(db)
    if not mes:
        return "Não encontrei o mês atual cadastrado no app."
    db.execute(
        "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?, 'entrada', ?, ?, ?)",
        (mes["id"], categoria, descricao, float(valor)),
    )
    db.commit()
    return f"✅ Registrado: entrada de {descricao} — R$ {fmt_brl(float(valor))}"


def ferr_marcar_pago(db, args):
    termo = (args.get("descricao") or "").strip()
    if not termo:
        return "Preciso saber qual conta marcar como paga."
    mes = resolver_mes_atual(db)
    if not mes:
        return "Não encontrei o mês atual cadastrado no app."
    rows = db.execute(
        """SELECT * FROM lancamentos WHERE month_id=? AND cancelado=0 AND pago=0
           AND (tipo='boleto' OR tipo='assinatura') AND descricao LIKE ?""",
        (mes["id"], f"%{termo}%"),
    ).fetchall()
    if not rows:
        return f'Não encontrei nenhuma conta pendente com "{termo}" esse mês.'
    if len(rows) > 1:
        nomes = ", ".join(r["descricao"] for r in rows)
        return f'Encontrei mais de uma conta com "{termo}" ({nomes}) — seja mais específico.'
    db.execute("UPDATE lancamentos SET pago=1 WHERE id=?", (rows[0]["id"],))
    db.commit()
    return f"✅ Marcado como pago: {rows[0]['descricao']} — R$ {fmt_brl(rows[0]['valor'])}"


FERRAMENTAS_ASSISTENTE = {
    "saldo_do_mes": ferr_saldo_do_mes,
    "resumo_do_mes": ferr_resumo_do_mes,
    "proximos_vencimentos": ferr_proximos_vencimentos,
    "gasto_por_categoria": ferr_gasto_por_categoria,
    "buscar_lancamento": ferr_buscar_lancamento,
    "listar_assinaturas": ferr_listar_assinaturas,
    "posicao_investimentos": ferr_posicao_investimentos,
    "rendimento_do_mes": ferr_rendimento_do_mes,
    "registrar_gasto": ferr_registrar_gasto,
    "registrar_compra_parcelada": ferr_registrar_compra_parcelada,
    "registrar_entrada": ferr_registrar_entrada,
    "marcar_pago": ferr_marcar_pago,
}

FERRAMENTAS_SCHEMA = [
    {"type": "function", "function": {
        "name": "saldo_do_mes",
        "description": "Consulta o saldo de um mês (entradas menos saídas). Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "resumo_do_mes",
        "description": "Resumo de um mês: entradas, pagamentos, cartão, assinaturas e total de saídas. Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "proximos_vencimentos",
        "description": "Lista contas e investimentos vencendo em breve.",
        "parameters": {"type": "object", "properties": {
            "dias_max": {"type": "integer", "description": "Quantos dias pra frente checar (padrão 7)."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "gasto_por_categoria",
        "description": "Quanto foi gasto numa categoria específica num mês. Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "categoria": {"type": "string", "description": "Nome da categoria, ex: Mercado, Lazer, Transporte."},
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": ["categoria"]},
    }},
    {"type": "function", "function": {
        "name": "buscar_lancamento",
        "description": "Busca lançamentos (qualquer mês) por parte da descrição.",
        "parameters": {"type": "object", "properties": {
            "termo": {"type": "string", "description": "Palavra ou trecho da descrição a buscar."},
        }, "required": ["termo"]},
    }},
    {"type": "function", "function": {
        "name": "listar_assinaturas",
        "description": "Lista as assinaturas (streaming, apps, etc.) cadastradas num mês, com valores. Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "posicao_investimentos",
        "description": "Total investido num mês, agrupado por categoria (CDI, IPCA, Tesouro, Fundos, Renda Variável). Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "rendimento_do_mes",
        "description": "Renda dos investimentos num mês (juros líquidos + proventos), comparada ao CDI, e à parte a valorização de preço da renda variável. Padrão: mês atual.",
        "parameters": {"type": "object", "properties": {
            "mes": {"type": "string", "description": "Mês a consultar, nome ou número (ex: 'julho' ou '7'). Omitir = mês atual."},
            "ano": {"type": "integer", "description": "Ano a consultar, se mencionado. Padrão: ano atual."},
        }, "required": []},
    }},
    {"type": "function", "function": {
        "name": "registrar_gasto",
        "description": "Registra um gasto simples (não parcelado) no mês atual — cartão ou pagamento avulso.",
        "parameters": {"type": "object", "properties": {
            "descricao": {"type": "string", "description": "O que foi comprado/pago."},
            "valor": {"type": "number", "description": "Valor em reais."},
            "categoria": {"type": "string", "description": "Categoria do gasto, se souber."},
            "tipo": {"type": "string", "enum": ["cartao", "boleto"], "description": "cartao (padrão) ou boleto/pagamento."},
        }, "required": ["descricao", "valor"]},
    }},
    {"type": "function", "function": {
        "name": "registrar_compra_parcelada",
        "description": "Registra uma compra parcelada no cartão.",
        "parameters": {"type": "object", "properties": {
            "item": {"type": "string", "description": "Nome do item comprado."},
            "valor_total": {"type": "number", "description": "Valor TOTAL da compra (não o valor da parcela)."},
            "parcelas": {"type": "integer", "description": "Número de parcelas."},
            "categoria": {"type": "string", "description": "Categoria da compra, se souber."},
        }, "required": ["item", "valor_total", "parcelas"]},
    }},
    {"type": "function", "function": {
        "name": "registrar_entrada",
        "description": "Registra uma entrada de dinheiro (salário, freelance, venda etc.) no mês atual.",
        "parameters": {"type": "object", "properties": {
            "descricao": {"type": "string", "description": "Origem da entrada."},
            "valor": {"type": "number", "description": "Valor em reais."},
            "categoria": {"type": "string", "description": "Categoria, se souber."},
        }, "required": ["descricao", "valor"]},
    }},
    {"type": "function", "function": {
        "name": "marcar_pago",
        "description": "Marca uma conta (pagamento ou assinatura) do mês atual como paga.",
        "parameters": {"type": "object", "properties": {
            "descricao": {"type": "string", "description": "Nome/trecho da descrição da conta a marcar como paga."},
        }, "required": ["descricao"]},
    }},
]


def chamar_openrouter(api_key, model, texto_usuario):
    url = "https://openrouter.ai/api/v1/chat/completions"
    corpo = {
        "model": model,
        "messages": [
            {"role": "system", "content": (
                "Você é um assistente financeiro pessoal em português do Brasil, direto e sem "
                "rodeios. Use as ferramentas disponíveis pra consultar ou registrar dados no app "
                "do usuário sempre que a mensagem pedir isso. Se a mensagem não tiver nada a ver "
                "com finanças pessoais, responda educadamente que você só ajuda com isso."
            )},
            {"role": "user", "content": texto_usuario},
        ],
        "tools": FERRAMENTAS_SCHEMA,
        "tool_choice": "auto",
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(corpo).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode())
    return payload["choices"][0]["message"]


def processar_mensagem_assistente(db, texto_usuario):
    """Ponto de entrada único: manda a mensagem pra OpenRouter, executa a
    ferramenta se o modelo pedir uma, e devolve o texto de resposta já pronto
    pra mandar de volta no Telegram."""
    api_key_row = db.execute("SELECT valor FROM config WHERE chave='openrouter_api_key'").fetchone()
    modelo_row = db.execute("SELECT valor FROM config WHERE chave='openrouter_model'").fetchone()
    if not api_key_row or not api_key_row["valor"]:
        return "Assistente por IA ainda não configurado (falta o token da OpenRouter em Configurações)."
    modelo = modelo_row["valor"] if modelo_row and modelo_row["valor"] else "openrouter/free"

    try:
        mensagem = chamar_openrouter(api_key_row["valor"], modelo, texto_usuario)
    except Exception as e:
        logger.exception("Assistente: falha ao chamar OpenRouter")
        return f"Erro ao falar com a IA: {e}"

    tool_calls = mensagem.get("tool_calls") or []
    if not tool_calls:
        return mensagem.get("content") or "Não entendi — pode reformular?"

    # O modelo pode pedir mais de uma ferramenta na mesma resposta (ex: "saldo e
    # rendimento desse mês" costuma virar 2 tool_calls) — rodar só a primeira
    # (tool_calls[0]) descartava as outras em silêncio, então "só aparecia uma
    # coisa" mesmo quando a pergunta pedia várias. Executa todas e junta as respostas.
    respostas = []
    for chamada in tool_calls:
        nome_ferramenta = chamada["function"]["name"]
        try:
            argumentos = json.loads(chamada["function"]["arguments"] or "{}")
        except json.JSONDecodeError:
            argumentos = {}

        funcao = FERRAMENTAS_ASSISTENTE.get(nome_ferramenta)
        if not funcao:
            logger.warning("Assistente: modelo pediu ferramenta desconhecida: %s", nome_ferramenta)
            respostas.append("A IA tentou usar uma função que não existe — tente reformular.")
            continue

        try:
            respostas.append(funcao(db, argumentos))
        except Exception as e:
            logger.exception("Assistente: ferramenta '%s' falhou", nome_ferramenta)
            respostas.append(f"Erro ao executar '{nome_ferramenta}': {e}")

    return "\n\n".join(respostas)


@app.route("/api/assistente/mensagem", methods=["POST"])
def executar_assistente():
    """Chamada pelo telegram_bot.py (via cron_token) toda vez que o usuário manda
    uma mensagem — o script só encaminha o texto de quem já é o chat_id
    configurado, essa rota processa e manda a resposta de volta pro Telegram
    ela mesma (o script não precisa saber como enviar mensagem nenhuma)."""
    data = request.get_json(force=True)
    texto = (data.get("texto") or "").strip()
    if not texto:
        return jsonify({"ok": False, "error": "mensagem vazia"}), 400
    db = get_db()
    resposta = processar_mensagem_assistente(db, texto)

    bot_token = db.execute("SELECT valor FROM config WHERE chave='telegram_bot_token'").fetchone()
    chat_id = db.execute("SELECT valor FROM config WHERE chave='telegram_chat_id'").fetchone()
    if bot_token and bot_token["valor"] and chat_id and chat_id["valor"]:
        try:
            enviar_telegram(bot_token["valor"], chat_id["valor"], resposta)
        except Exception:
            logger.exception("Assistente: falha ao mandar resposta pro Telegram")

    return jsonify({"ok": True, "resposta": resposta})


@app.route("/api/auth/senha", methods=["PUT"])
def trocar_senha():
    data = request.get_json(force=True)
    senha_atual = data.get("senha_atual") or ""
    senha_nova = data.get("senha_nova") or ""
    db = get_db()
    row = db.execute("SELECT valor FROM config WHERE chave='auth_senha_hash'").fetchone()
    if not row or not check_password_hash(row["valor"], senha_atual):
        return jsonify({"ok": False, "error": "senha atual incorreta"}), 403
    if len(senha_nova) < 4:
        return jsonify({"ok": False, "error": "senha muito curta (mínimo 4 caracteres)"}), 400
    db.execute(
        "INSERT INTO config (chave, valor) VALUES ('auth_senha_hash', ?) "
        "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", (hash_senha(senha_nova),),
    )
    db.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Cotações automáticas via brapi.dev (último dia útil do mês)
# ---------------------------------------------------------------------------
def ultimo_dia_util(ano, mes):
    if mes == 12:
        proximo = date(ano + 1, 1, 1)
    else:
        proximo = date(ano, mes + 1, 1)
    d = proximo - timedelta(days=1)
    while d.weekday() >= 5:  # sábado=5, domingo=6
        d -= timedelta(days=1)
    return d


# O plano gratuito da brapi.dev só tem "histórico de até 3 meses". Pedir range
# maior volta 403 e conta como chamada bloqueada na conta (chegou e-mail da brapi:
# 127 num mês). E pedir 3mo pra um mês mais antigo que isso cai no fallback de
# "cotação atual", gravando o preço de HOJE num mês fechado — por isso mês fora da
# janela nem é consultado (ver atualizar_cotacoes).
BRAPI_HISTORICO_DIAS = 80


def fetch_cotacao_brapi(ticker, alvo_date, token):
    url = f"https://brapi.dev/api/quote/{ticker}?range=3mo&interval=1d"
    if token:
        url += f"&token={token}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        payload = json.loads(resp.read().decode())
    results = payload.get("results") or []
    if not results or payload.get("error"):
        msg = results[0].get("message") if results else payload.get("message", "sem resultado")
        raise ValueError(msg or "ticker não encontrado")
    hist = results[0].get("historicalDataPrice") or []
    candidatos = []
    for h in hist:
        try:
            d = datetime.utcfromtimestamp(h["date"]).date()
        except Exception:
            continue
        if d <= alvo_date and h.get("close") is not None:
            candidatos.append((d, h["close"]))
    if not candidatos:
        # fallback: usa a cotação "atual" retornada mesmo sem bater exatamente na data alvo
        preco_atual = results[0].get("regularMarketPrice")
        if preco_atual is not None:
            return preco_atual, None
        raise ValueError("sem preço histórico disponível pra esse período")
    candidatos.sort(key=lambda x: x[0])
    d_encontrada, preco = candidatos[-1]
    return preco, d_encontrada


# ---------------------------------------------------------------------------
# Cotação de câmbio automática via AwesomeAPI (sem necessidade de token)
# ---------------------------------------------------------------------------
def fetch_cambio_awesomeapi_uma(sigla):
    """Busca 1 moeda por vez — a AwesomeAPI falha o lote inteiro se UMA sigla do
    grupo for inválida, então uma moeda com erro não pode derrubar as demais."""
    url = f"https://economia.awesomeapi.com.br/json/last/{sigla}-BRL"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        payload = json.loads(resp.read().decode())
    chave = f"{sigla}BRL"
    if chave not in payload:
        raise ValueError("moeda não encontrada")
    return float(payload[chave]["bid"])


# ---------------------------------------------------------------------------
# CDI/IPCA do mês automáticos via SGS do Banco Central (sem necessidade de token)
# ---------------------------------------------------------------------------
SGS_CDI = 4391    # Taxa CDI acumulada no mês (% a.m.)
SGS_IPCA = 433    # IPCA — variação mensal (% a.m.)
TAXAS_ULTIMA_BUSCA = "taxas_ultima_busca"


def fetch_bcb_sgs_periodo(serie, primeiro_dia, ultimo_dia):
    """Busca uma série MENSAL do SGS/BCB (4391=CDI acumulado no mês, 433=IPCA variação
    mensal) num intervalo e devolve {(ano, mes): fração} — ex: {(2026, 3): 0.0088}.

    Um request cobre o intervalo inteiro: pedir o ano de uma vez é 12x menos round-trip que
    pedir mês a mês, e encurta muito a janela em que o app fica esperando rede.

    Mês não publicado simplesmente não aparece no dict (não é erro): o IPCA de um mês só sai
    pelo IBGE por volta do dia 10 do mês seguinte, e o BCB responde 404 — não uma lista
    vazia — quando o intervalo pedido não tem nenhum dado. Distinguir isso de uma falha de
    rede é o que deixa o chamador PRESERVAR o valor que já está no banco em vez de zerar o
    mês, e zerar aqui zeraria o rendimento de todo ativo indexado àquele mês."""
    url = (
        f"https://api.bcb.gov.br/dados/serie/bcdata.sgs.{serie}/dados"
        f"?formato=json&dataInicial={primeiro_dia.strftime('%d/%m/%Y')}&dataFinal={ultimo_dia.strftime('%d/%m/%Y')}"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {}
        raise
    if isinstance(payload, dict):
        # Mesmo caso do 404 acima (intervalo pedido sem nenhum dado publicado), só que o
        # BCB às vezes devolve 200 com um corpo de erro em vez de 404 — visto numa janela de
        # 1 mês só (atualizar_taxas_mes_corrente pedindo o IPCA do mês corrente, que nunca
        # está publicado), diferente da janela do ano inteiro, que aí sim vem 404. Sem isso
        # o `for item in payload` explodia tentando iterar chave de dict como se fosse item.
        return {}
    fora = {}
    for item in payload or []:
        d = datetime.strptime(item["data"], "%d/%m/%Y").date()
        fora[(d.year, d.month)] = float(item["valor"].replace(",", ".")) / 100
    return fora


def fetch_bcb_sgs_mensal(serie, ano, ordem):
    """Um mês só, em fração (ex: 1.12% -> 0.0112). None quando ainda não publicado."""
    ultimo_dia = date(ano, ordem, calendar.monthrange(ano, ordem)[1])
    return fetch_bcb_sgs_periodo(serie, date(ano, ordem, 1), ultimo_dia).get((ano, ordem))


def mes_fechado(ano, ordem, hoje=None):
    """Um mês só está 'fechado' depois de virar. Só mês fechado tem número definitivo pra
    sobrescrever o que está no banco: no mês corrente o CDI da série 4391 vem PARCIAL (vai
    acumulando até o último dia útil) e o IPCA nem foi publicado ainda."""
    hoje = hoje or date.today()
    return (ano, ordem) < (hoje.year, hoje.month)


def ipca_projetado(db, month):
    """IPCA a usar pra indexar um mês: o do mês ANTERIOR (ver abaixo). Mês fechado usa o valor gravado (é dado real —
    fetch só sobrescreve mês fechado, ver mes_fechado()/_atualizar_taxas_do_ano). Mês corrente
    ou futuro NUNCA tem IPCA real ainda — o IBGE só publica por volta do dia 10 do mês
    seguinte — então usar o número gravado nele (que hoje é só um placeholder repetido nos
    meses futuros) inflava a projeção. Em vez disso usa o IPCA do mês fechado mais recente,
    que é a melhor estimativa disponível — e vai se atualizando sozinha conforme os meses
    seguintes fecham e ganham dado real, sem precisar mexer aqui de novo."""
    # Corretora e Tesouro corrigem o mês m pelo IPCA de m−1 (o de m só sai no dia
    # ~10 do mês seguinte, quando o mês já rendeu) — DEFASADO, não pelo do próprio
    # mês. Conferido na LCA IPCA: ago/26 rendeu R$ 110,52; com o IPCA de agosto
    # (−0,32%) a projeção dava R$ 39,82, com o de julho (0,07%) dá R$ 110,6. Pro mês
    # em aberto as duas regras coincidem (o último fechado É m−1); a diferença
    # aparece num mês fechado sem saldo informado, que é projetado.
    ano, ordem = (month["ano"], month["ordem"] - 1) if month["ordem"] > 1 else (month["ano"] - 1, 12)
    if mes_fechado(ano, ordem):
        row = db.execute("SELECT ipca FROM months WHERE ano=? AND ordem=?", (ano, ordem)).fetchone()
        if row is not None:
            return row["ipca"] or 0
    for row in db.execute("SELECT ano, ordem, ipca FROM months ORDER BY ano DESC, ordem DESC"):
        if mes_fechado(row["ano"], row["ordem"]):
            return row["ipca"] or 0
    return 0


def ipca_12m(db):
    """IPCA acumulado dos últimos 12 meses FECHADOS (fração), pro gross-up de LCA/LCI
    IPCA+ — o IPCA de um mês só, anualizado, vira −3,8% a.a. num mês de deflação e
    o "CDB equivalente" sai absurdo."""
    fator = 1.0
    n = 0
    for row in db.execute("SELECT ano, ordem, ipca FROM months ORDER BY ano DESC, ordem DESC"):
        if not mes_fechado(row["ano"], row["ordem"]):
            continue
        if row["ipca"] is None:
            return None
        fator *= 1 + row["ipca"]
        n += 1
        if n == 12:
            return fator - 1
    # Menos de 12 meses fechados: um acumulado curto passaria por anual.
    return None


def _diff_taxas(month, series):
    """Compara um mês do banco com o que o BCB devolveu. Retorna (novo, mudancas)."""
    atual = {"cdi": month["cdi"] or 0, "ipca": month["ipca"] or 0}
    novo = dict(atual)
    mudancas = []
    for campo in ("cdi", "ipca"):
        valor = series.get(campo, {}).get((month["ano"], month["ordem"]))
        if valor is None:
            continue  # não publicado ou série que falhou — mantém o valor atual
        if abs(valor - atual[campo]) > 1e-9:
            novo[campo] = valor
            mudancas.append({"mes": month["nome"], "ano": month["ano"], "campo": campo,
                             "de": atual[campo], "para": valor})
    return novo, mudancas


def _buscar_series(primeiro_dia, ultimo_dia):
    """Baixa CDI e IPCA do intervalo. Uma série que falha vira {} + uma entrada em `falhas`,
    sem derrubar a outra."""
    series, falhas = {}, []
    for campo, serie in (("cdi", SGS_CDI), ("ipca", SGS_IPCA)):
        try:
            series[campo] = fetch_bcb_sgs_periodo(serie, primeiro_dia, ultimo_dia)
        except Exception as e:
            logger.warning("BCB SGS: falha ao buscar %s de %s a %s: %s",
                           campo.upper(), primeiro_dia, ultimo_dia, e)
            series[campo] = {}
            falhas.append({"campo": campo, "erro": str(e)})
    return series, falhas


def _aplicar_taxas(db, meses, series):
    """Grava só o que mudou. TODA a rede tem que ter acontecido antes desta função: segurar
    uma transação de escrita aberta durante chamadas HTTP lentas trava o banco pro resto do
    app e faz um único timeout derrubar o lote inteiro."""
    mudancas, escritas = [], []
    for month in meses:
        novo, m = _diff_taxas(month, series)
        if m:
            mudancas.extend(m)
            escritas.append((novo["cdi"], novo["ipca"], month["id"]))
    for cdi, ipca, month_id in escritas:
        db.execute("UPDATE months SET cdi=?, ipca=? WHERE id=?", (cdi, ipca, month_id))
    return mudancas


def _atualizar_taxas_do_ano(db, ano, somente_fechados=True):
    meses = db.execute("SELECT * FROM months WHERE ano=? ORDER BY ordem", (ano,)).fetchall()
    if somente_fechados:
        meses = [m for m in meses if mes_fechado(m["ano"], m["ordem"])]
    if not meses:
        return [], [], 0
    series, falhas = _buscar_series(date(ano, 1, 1), date(ano, 12, 31))
    return _aplicar_taxas(db, meses, series), falhas, len(meses)


def _marcar_taxas_buscadas(db):
    db.execute(
        "INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
        (TAXAS_ULTIMA_BUSCA, datetime.now().isoformat(timespec="seconds")),
    )


@app.route("/api/months/<int:month_id>/atualizar_taxas", methods=["POST"])
def atualizar_taxas_mes(month_id):
    db = get_db()
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "erro": "mês não encontrado"}), 404
    ultimo_dia = date(month["ano"], month["ordem"], calendar.monthrange(month["ano"], month["ordem"])[1])
    series, falhas = _buscar_series(date(month["ano"], month["ordem"], 1), ultimo_dia)
    mudancas = _aplicar_taxas(db, [month], series)
    db.commit()
    novo = db.execute("SELECT cdi, ipca FROM months WHERE id=?", (month_id,)).fetchone()
    return jsonify({"ok": True, "mudancas": mudancas, "falhas": falhas,
                    "cdi": novo["cdi"], "ipca": novo["ipca"]})


@app.route("/api/months/atualizar_taxas_mes_corrente", methods=["POST"])
def atualizar_taxas_mes_corrente():
    """Igual a atualizar_taxas_mes, mas resolve o mês sozinho (sem precisar de month_id) e é
    chamada por cron (ver deploy/atualizar_taxas.sh + controle-financeiro-taxas.timer), várias
    vezes ao dia. Existe porque o CDI acumulado do mês (série 4391 do BCB) vai publicando ao
    longo do próprio mês — tipicamente só depois das 10h no horário de Brasília — então rodar
    só uma vez no boot do app (ver atualizar_taxas_auto) deixava o mês corrente estagnado no
    valor parcial de qualquer hora que o app tivesse sido aberto pela primeira vez no dia.
    Não passa por mes_fechado(): o mês corrente é justamente o único que essa rota mexe."""
    db = get_db()
    month = resolver_mes_atual(db)
    if not month:
        return jsonify({"ok": False, "erro": "mês corrente não cadastrado"}), 404
    ultimo_dia = date(month["ano"], month["ordem"], calendar.monthrange(month["ano"], month["ordem"])[1])
    series, falhas = _buscar_series(date(month["ano"], month["ordem"], 1), ultimo_dia)
    mudancas = _aplicar_taxas(db, [month], series)
    db.commit()
    novo = db.execute("SELECT cdi, ipca FROM months WHERE id=?", (month["id"],)).fetchone()
    return jsonify({"ok": True, "mudancas": mudancas, "falhas": falhas,
                    "cdi": novo["cdi"], "ipca": novo["ipca"]})


@app.route("/api/months/atualizar_taxas", methods=["POST"])
def atualizar_taxas_ano():
    """Atualiza CDI/IPCA de um ano inteiro a partir do SGS/BCB.

    Por padrão mexe SÓ em mês fechado (ver mes_fechado()): o mês corrente ainda está
    acumulando e os meses futuros guardam projeção digitada à mão / vinda da planilha —
    sobrescrever qualquer um dos dois com o que o BCB devolve hoje destruiria informação.
    Passe somente_fechados=false pra forçar (inclui o mês corrente, com CDI parcial)."""
    data = request.get_json(silent=True) or {}
    ano = int(data.get("ano") or date.today().year)
    somente_fechados = data.get("somente_fechados", True)
    db = get_db()
    mudancas, falhas, verificados = _atualizar_taxas_do_ano(db, ano, somente_fechados)
    _marcar_taxas_buscadas(db)
    db.commit()
    return jsonify({"ok": True, "ano": ano, "verificados": verificados,
                    "mudancas": mudancas, "falhas": falhas})


@app.route("/api/months/atualizar_taxas_auto", methods=["POST"])
def atualizar_taxas_auto():
    """Disparado pelo front no boot, fire-and-forget. Roda no máximo 1x por dia: a janela de
    publicação do BCB é diária, então bater a cada carregamento de página só geraria
    requisição à toa e deixaria o boot mais lento.

    Cobre o ano corrente e, em janeiro/fevereiro, também o anterior — dezembro só é publicado
    em janeiro, então sem isso o último mês do ano nunca fecharia sozinho."""
    db = get_db()
    row = db.execute("SELECT valor FROM config WHERE chave=?", (TAXAS_ULTIMA_BUSCA,)).fetchone()
    hoje = date.today()
    if row and row["valor"] and row["valor"][:10] == hoje.isoformat():
        return jsonify({"ok": True, "pulado": True, "ultima_busca": row["valor"]})
    anos = [hoje.year] + ([hoje.year - 1] if hoje.month <= 2 else [])
    mudancas, falhas = [], []
    for ano in anos:
        m, f, _ = _atualizar_taxas_do_ano(db, ano, somente_fechados=True)
        mudancas.extend(m)
        falhas.extend(f)
    _marcar_taxas_buscadas(db)
    db.commit()
    return jsonify({"ok": True, "pulado": False, "anos": anos,
                    "mudancas": mudancas, "falhas": falhas})


@app.route("/api/cambio/atualizar", methods=["POST"])
def atualizar_cambio():
    db = get_db()
    moedas = db.execute("SELECT * FROM cambio").fetchall()
    resultados = []
    for m in moedas:
        try:
            valor = fetch_cambio_awesomeapi_uma(m["sigla"])
            db.execute("UPDATE cambio SET valor_brl=? WHERE id=?", (valor, m["id"]))
            resultados.append({"sigla": m["sigla"], "ok": True, "valor_brl": valor})
        except Exception as e:
            logger.warning("AwesomeAPI: falha ao buscar cotação de %s: %s", m["sigla"], e)
            resultados.append({"sigla": m["sigla"], "ok": False, "erro": str(e)})
    db.commit()
    return jsonify({"ok": True, "resultados": resultados})


@app.route("/api/ativos/atualizar_cotacoes", methods=["POST"])
def atualizar_cotacoes():
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    db = get_db()
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês não encontrado"}), 404

    token_row = db.execute("SELECT valor FROM config WHERE chave='brapi_token'").fetchone()
    token = token_row["valor"] if token_row else None

    alvo = ultimo_dia_util(month["ano"], month["ordem"])
    if (date.today() - alvo).days > BRAPI_HISTORICO_DIAS:
        return jsonify({"ok": False, "error": "A brapi.dev gratuita só tem os últimos 3 meses de cotação. "
                                              "Pra este mês, informe a cotação à mão no ativo."}), 400
    ativos = db.execute(
        "SELECT * FROM ativos WHERE tipo='renda_variavel' AND status='Ativo' AND ticker IS NOT NULL AND ticker != ''"
    ).fetchall()

    resultados = []
    for ativo in ativos:
        ticker = ativo["ticker"].strip()
        try:
            preco, d_encontrada = fetch_cotacao_brapi(ticker, alvo, token)
        except urllib.error.HTTPError as e:
            logger.warning("brapi.dev: HTTP %s ao buscar cotação de %s", e.code, ticker)
            resultados.append({"ticker": ticker, "ok": False, "erro": f"HTTP {e.code} (token necessário para esse ativo?)"})
            continue
        except Exception as e:
            logger.warning("brapi.dev: falha ao buscar cotação de %s: %s", ticker, e)
            resultados.append({"ticker": ticker, "ok": False, "erro": str(e)})
            continue

        existing = db.execute(
            "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo["id"], month_id)
        ).fetchone()
        if existing:
            campos = {"cotacao": preco}
            # Só mexe em qtd se ainda não tem uma própria, pra não sobrescrever uma
            # quantidade que você já ajustou à mão.
            if not existing["qtd"]:
                if existing["valor"] and preco:
                    # Deriva a quantidade a partir do saldo total que o import do
                    # Relatório Consolidado guardou em "valor" (a Posição detalhada só
                    # dá o saldo em R$, nunca a quantidade de cotas/ações).
                    campos["qtd"] = existing["valor"] / preco
                else:
                    # Mês sem relatório importado (ex: o mês corrente, ainda aberto —
                    # nunca vai ter relatório até fechar) — não tem saldo pra derivar
                    # qtd, então herda a quantidade do último mês que tinha uma
                    # (assumindo que não mudou, já que o relatório nunca informa
                    # compra/venda separado do saldo total).
                    anterior = get_snapshot_anterior(db, ativo["id"], month_id)
                    if anterior and anterior["qtd"]:
                        campos["qtd"] = anterior["qtd"]
            set_clause = ",".join(f"{c}=?" for c in campos)
            db.execute(f"UPDATE ativo_mensal SET {set_clause} WHERE id=?", (*campos.values(), existing["id"]))
        else:
            db.execute(
                "INSERT INTO ativo_mensal (ativo_id, month_id, cotacao) VALUES (?,?,?)",
                (ativo["id"], month_id, preco),
            )
        db.commit()
        resultados.append({
            "ticker": ticker, "ok": True, "cotacao": preco,
            "data": str(d_encontrada) if d_encontrada else "cotação atual (sem histórico exato)",
        })

    return jsonify({"ok": True, "data_alvo": str(alvo), "resultados": resultados})


@app.route("/api/mercado/cotacao/<ticker>")
def cotacao_mercado(ticker):
    """Prévia de preço/nome de um ticker de renda variável, usada pelo formulário
    de Adicionar Investimento antes de salvar — só consulta, não grava nada."""
    db = get_db()
    token_row = db.execute("SELECT valor FROM config WHERE chave='brapi_token'").fetchone()
    token = token_row["valor"] if token_row else None
    ticker = ticker.strip().upper()
    url = f"https://brapi.dev/api/quote/{ticker}?range=1d&interval=1d"
    if token:
        url += f"&token={token}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        logger.warning("brapi.dev: HTTP %s ao buscar prévia de cotação de %s", e.code, ticker)
        return jsonify({"ok": False, "error": f"HTTP {e.code} (token necessário para esse ativo?)"}), 502
    except Exception as e:
        logger.warning("brapi.dev: falha ao buscar prévia de cotação de %s: %s", ticker, e)
        return jsonify({"ok": False, "error": str(e)}), 502
    results = payload.get("results") or []
    if not results or payload.get("error"):
        msg = results[0].get("message") if results else payload.get("message", "ticker não encontrado")
        return jsonify({"ok": False, "error": msg or "ticker não encontrado"}), 404
    r = results[0]
    preco = r.get("regularMarketPrice")
    if preco is None:
        return jsonify({"ok": False, "error": "sem preço disponível pra esse ticker"}), 404
    nome = r.get("longName") or r.get("shortName") or ticker
    return jsonify({"ok": True, "ticker": ticker, "preco": preco, "nome": nome})


# ---------------------------------------------------------------------------
# Ativos — carteira de investimentos (cadastro único, specs fixas)
# ---------------------------------------------------------------------------
ATIVO_FIELDS = [
    "tipo", "nome", "categoria", "indexador", "percentual",
    "ticker", "tipo_rv", "preco_medio", "data_vencimento", "observacoes", "status", "ordem",
    "instituicao", "data_aplicacao", "liquidez_diaria", "data_carencia",
    "valor_cota_compra", "prazo_cotizacao", "prazo_liquidacao", "tipo_fundo", "custos_operacionais",
]

# Categorias de renda_fixa isentas de IR por lei (LCI/LCA). Tudo que não estiver
# aqui (CDB e os subtipos de Tesouro Direto) é tributado pela TABELA REGRESSIVA
# (ver aliquota_ir_regressiva). `months.imposto` (23,5% fixo) não é mais lido:
# não é alíquota de tabela nenhuma e nunca teve tela pra ser editado.
CATEGORIAS_ISENTAS_IR = {"LCI", "LCA"}

# IR regressivo da renda fixa: (prazo máximo em dias, alíquota). Acima do último
# degrau vale IR_ALIQUOTA_MINIMA. IOF (< 30 dias) fica de fora de propósito: só
# pegaria o primeiro mês de um ativo aplicado depois do dia 1º, e o valor é centavos.
TABELA_IR_REGRESSIVA = ((180, 0.225), (360, 0.20), (720, 0.175))
IR_ALIQUOTA_MINIMA = 0.15


def aliquota_ir_regressiva(dias):
    """Alíquota de IR da renda fixa pelo prazo em dias desde a aplicação."""
    for teto, aliquota in TABELA_IR_REGRESSIVA:
        if dias <= teto:
            return aliquota
    return IR_ALIQUOTA_MINIMA


def ativo_isento_ir(ativo):
    """LCI/LCA não paga IR. Olha a categoria E o nome (palavra inteira "LCI"/"LCA"),
    porque a categoria vem de cadastro à mão e já saiu errada uma vez — uma LCA
    gravada como CDB estava pagando IR projetado que nunca vai existir."""
    if (ativo["categoria"] or "").strip().upper() in CATEGORIAS_ISENTAS_IR:
        return True
    return re.search(r"\bLC[IA]\b", (ativo["nome"] or "").upper()) is not None


def inicio_do_ativo(db, ativo):
    """Data a partir da qual o prazo do IR conta. `data_aplicacao` quando preenchida;
    senão o dia 1º do primeiro mês em que o ativo teve posição — um PISO do prazo real
    (o ativo pode ser mais antigo que o primeiro mês lançado), então o IR estimado
    sai igual ou MAIOR que o devido, nunca menor. Devolve (date|None, estimada)."""
    if ativo["data_aplicacao"]:
        try:
            return datetime.strptime(ativo["data_aplicacao"], "%Y-%m-%d").date(), False
        except ValueError:
            pass
    row = db.execute(
        f"""SELECT mo.ano, mo.ordem FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
            WHERE am.ativo_id=? AND {SNAP_COM_POSICAO}
            ORDER BY mo.ano, mo.ordem LIMIT 1""",
        (ativo["id"],),
    ).fetchone()
    if not row:
        return None, True
    return date(row["ano"], row["ordem"], 1), True


def _data_ou(txt, padrao):
    try:
        return datetime.strptime(txt, "%Y-%m-%d").date() if txt else padrao
    except ValueError:
        return padrao


def lotes_do_ativo(db, ativo, ate):
    """Cada aporte tem o PRÓPRIO prazo de IR (o relógio da tabela regressiva corre
    por aplicação, não por ativo). Devolve [(data, principal)] vivos em `ate`, com
    os saques consumindo do lote mais antigo (FIFO) — ou None quando o ativo não tem
    aporte registrado até ali, e aí vale a regra de sempre (um prazo só).
    O lote-base é a posição do primeiro mês, datada por inicio_do_ativo(); mês de
    abertura com aporte registrado abre com zero (mesma regra de compute_ativo_mensal)."""
    mes_de = lambda r, campo: _data_ou(r[campo], date(r["ano"], r["ordem"], 1))
    aportes = [(mes_de(r, "data_aporte"), r["valor_total"] or 0) for r in db.execute(
        """SELECT ap.data_aporte, ap.valor_total, mo.ano, mo.ordem FROM ativo_aportes ap
           JOIN months mo ON mo.id = ap.month_id WHERE ap.ativo_id=?""", (ativo["id"],))]
    aportes = [(d, v) for d, v in aportes if d <= ate and v > 0]
    if not aportes:
        return None
    inicio, _ = inicio_do_ativo(db, ativo)
    primeiro = db.execute(
        f"""SELECT am.valor, am.month_id FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
            WHERE am.ativo_id=? AND {SNAP_COM_POSICAO} ORDER BY mo.ano, mo.ordem LIMIT 1""",
        (ativo["id"],)).fetchone()
    base = 0.0
    if primeiro and inicio and not db.execute(
            "SELECT 1 FROM ativo_aportes WHERE ativo_id=? AND month_id=?", (ativo["id"], primeiro["month_id"])).fetchone():
        base = primeiro["valor"] or 0
    lotes = sorted(([(inicio, base)] if base > 0 else []) + aportes)
    total_saque = sum(r["valor_total"] or 0 for r in db.execute(
        """SELECT sq.data_saque, sq.valor_total, mo.ano, mo.ordem FROM ativo_saques sq
           JOIN months mo ON mo.id = sq.month_id WHERE sq.ativo_id=?""", (ativo["id"],))
        if mes_de(r, "data_saque") <= ate)
    vivos = []
    for d, v in lotes:
        consumido = min(v, total_saque)
        total_saque -= consumido
        if v - consumido > 0:
            vivos.append((d, v - consumido))
    return vivos or None


def aliquota_dos_lotes(lotes, em):
    """Alíquota regressiva média dos lotes, ponderada pelo principal de cada um."""
    total = sum(v for _, v in lotes)
    return sum(v * aliquota_ir_regressiva(max((em - d).days, 0)) for d, v in lotes) / total


def aliquota_ir_do_mes(db, ativo, month):
    """Alíquota de IR que valeria se o ativo fosse resgatado no ÚLTIMO dia deste mês —
    é com ela que o rendimento do mês é provisionado. Devolve (aliquota, estimada,
    dias): isento = (0, False, None); sem nenhuma referência de data = alíquota máxima
    da tabela, marcada como estimada."""
    if ativo_isento_ir(ativo):
        return 0.0, False, None
    inicio, estimada = inicio_do_ativo(db, ativo)
    if inicio is None:
        return TABELA_IR_REGRESSIVA[0][1], True, None
    fim_do_mes = date(month["ano"], month["ordem"], calendar.monthrange(month["ano"], month["ordem"])[1])
    dias = max((fim_do_mes - inicio).days, 0)
    lotes = lotes_do_ativo(db, ativo, fim_do_mes)
    if lotes:
        return aliquota_dos_lotes(lotes, fim_do_mes), estimada, dias
    return aliquota_ir_regressiva(dias), estimada, dias


@app.route("/api/ativos", methods=["GET"])
def list_ativos():
    db = get_db()
    tipo = request.args.get("tipo")
    status = request.args.get("status")
    q = "SELECT * FROM ativos WHERE 1=1"
    params = []
    if tipo:
        q += " AND tipo=?"
        params.append(tipo)
    if status:
        q += " AND status=?"
        params.append(status)
    q += " ORDER BY ordem, nome"
    rows = db.execute(q, params).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route("/api/ativos", methods=["POST"])
def create_ativo():
    data = request.get_json(force=True)
    cols = [f for f in ATIVO_FIELDS if f in data]
    placeholders = ",".join("?" for _ in cols)
    values = [data.get(c) for c in cols]
    db = get_db()
    cur = db.execute(f"INSERT INTO ativos ({','.join(cols)}) VALUES ({placeholders})", values)
    db.commit()
    return jsonify({"id": cur.lastrowid, "ok": True})


@app.route("/api/ativos/<int:ativo_id>", methods=["PUT"])
def update_ativo(ativo_id):
    data = request.get_json(force=True)
    cols = [f for f in ATIVO_FIELDS if f in data]
    if not cols:
        return jsonify({"ok": True})
    set_clause = ",".join(f"{c}=?" for c in cols)
    values = [data.get(c) for c in cols] + [ativo_id]
    db = get_db()
    db.execute(f"UPDATE ativos SET {set_clause} WHERE id=?", values)
    db.commit()
    return jsonify({"ok": True})


@app.route("/api/ativos/<int:ativo_id>", methods=["DELETE"])
def delete_ativo(ativo_id):
    """Remove o ativo. Se ele já tem histórico mensal, preserva os meses ANTERIORES ao
    informado e só zera a partir dali em diante (evita apagar meses passados do dashboard).
    Se nunca teve nenhum lançamento, apaga de vez (não há histórico a perder)."""
    month_id = request.args.get("month_id", type=int)
    db = get_db()

    tem_historico = db.execute(
        "SELECT COUNT(*) c FROM ativo_mensal WHERE ativo_id=?", (ativo_id,)
    ).fetchone()["c"] > 0

    if not tem_historico or not month_id:
        db.execute("DELETE FROM ativos WHERE id=?", (ativo_id,))
        db.commit()
        return jsonify({"ok": True})

    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês inválido"}), 400

    db.execute(
        """DELETE FROM ativo_mensal WHERE ativo_id=? AND month_id IN (
             SELECT id FROM months WHERE ano > ? OR (ano = ? AND ordem >= ?)
           )""",
        (ativo_id, month["ano"], month["ano"], month["ordem"]),
    )
    # Snapshot zerado no mês de corte: o histórico do ativo passa a mostrar
    # explicitamente que ele foi a zero ali, em vez de só parar de existir.
    db.execute(
        "INSERT INTO ativo_mensal (ativo_id, month_id, valor, valor_aplicado, ir_iof, qtd, cotacao, dividendos) VALUES (?,?,0,0,0,0,0,0)",
        (ativo_id, month_id),
    )
    # É esta coluna, e não o snapshot zerado, que faz o ativo sumir daqui pra frente
    # (ver ativo_encerrado_ate / list_ativo_mensal) — os meses anteriores ficam
    # intactos, com o saldo que tinham.
    db.execute("UPDATE ativos SET status='Encerrado', encerrado_month_id=? WHERE id=?", (month_id, ativo_id))
    db.commit()
    return jsonify({"ok": True})


# IR sobre ganho de capital na renda variável, do jeito que a pessoa apura pro DARF:
# FII 20%, ação/ETF/BDR 15% — e ação tem a isenção de R$ 20 mil de VENDAS no mês
# (soma de todas as vendas de ações do mês, não desta venda). Prejuízo não paga
# nada (e compensa lucro futuro, o que o app não acompanha). Devolve dict pra
# entrar direto na resposta/linha da movimentação.
IR_VENDA_RV = {"FII": 0.20}
IR_VENDA_RV_PADRAO = 0.15
ISENCAO_ACOES_MES = 20000.0


def imposto_venda_rv(db, ativo, month, lucro):
    tipo_rv = (ativo["tipo_rv"] or ativo["categoria"] or "").strip()
    aliquota = IR_VENDA_RV.get(tipo_rv.upper(), IR_VENDA_RV_PADRAO)
    isento = False
    if tipo_rv.lower() in ("ação", "acao", "ações", "acoes"):
        vendas_mes = db.execute(
            # Valor de ALIENAÇÃO (bruto, qtd × preço), não o líquido de custos: é a base
            # da lei e a mesma de apuracao_rv — as duas divergiam bem no limite dos 20 mil.
            """SELECT COALESCE(SUM(v.qtd * v.preco_venda),0) s FROM ativo_vendas v JOIN ativos a ON a.id = v.ativo_id
               WHERE v.month_id=? AND a.tipo='renda_variavel'
                 AND LOWER(COALESCE(a.tipo_rv, a.categoria, '')) IN ('ação','acao','ações','acoes')""",
            (month["id"],),
        ).fetchone()["s"] or 0
        isento = vendas_mes <= ISENCAO_ACOES_MES
    if lucro is None or lucro <= 0 or isento:
        return {"ir_venda": 0.0, "aliquota_venda": aliquota, "isento_venda": isento}
    return {"ir_venda": lucro * aliquota, "aliquota_venda": aliquota, "isento_venda": False}


DARF_MINIMO = 10.0
# IRRF "dedo-duro": 0,005% do valor de venda, retido pela corretora e abatido do DARF.
# Retenção ≤ R$ 1 é dispensada (IN RFB 1.585/2015).
IRRF_VENDA_RV = 0.00005
IRRF_MINIMO = 1.0


def bucket_rv(ativo):
    """Em qual "cesta" de apuração o ativo cai: FII (20%, sem isenção) ou comum
    (ações/ETF/BDR, 15%) — prejuízo compensa lucro dentro da mesma cesta. Devolve
    (cesta, é_ação): a isenção dos R$ 20 mil só vale pra AÇÃO, e ETF/BDR moram na
    mesma cesta sem ela."""
    tipo_rv = (ativo["tipo_rv"] or ativo["categoria"] or "").strip().lower()
    if tipo_rv == "fii":
        return "fii", False
    return "comum", tipo_rv in ("ação", "acao", "ações", "acoes")


@app.route("/api/ativos/apuracao_rv")
def apuracao_rv():
    """Apuração mensal do IR de renda variável, do jeito que se preenche o DARF
    (código 6015): por mês e por cesta (comum 15% / FII 20%), resultado líquido das
    vendas, prejuízo acumulado compensado, base, IR — e o DARF do mês somando as
    cestas, com a regra dos R$ 10 (abaixo disso não se recolhe: acumula pro mês
    seguinte) e o vencimento no último dia útil do mês seguinte. O prejuízo
    acumulado atravessa anos, então a conta começa na primeira venda do banco
    mesmo quando só um ano é pedido. Ação em mês com vendas de ações ≤ R$ 20 mil:
    o lucro é isento (fica fora da base), o prejuízo ainda é compensável."""
    db = get_db()
    ano = request.args.get("ano", type=int)
    vendas = db.execute(
        """SELECT v.*, a.nome, a.ticker, a.tipo_rv, a.categoria, a.preco_medio AS pm_atual,
                  mo.nome AS mes, mo.ano AS m_ano, mo.ordem AS ordem
           FROM ativo_vendas v JOIN ativos a ON a.id = v.ativo_id JOIN months mo ON mo.id = v.month_id
           WHERE a.tipo = 'renda_variavel' AND v.qtd > 0
           ORDER BY mo.ano, mo.ordem, v.data_venda, v.id"""
    ).fetchall()
    por_mes = {}
    for v in vendas:
        por_mes.setdefault((v["m_ano"], v["ordem"], v["mes"], v["month_id"]), []).append(v)

    carry = {"comum": 0.0, "fii": 0.0}
    darf_pendente = 0.0
    meses = []
    for (m_ano, ordem, mes_nome, month_id), lista in sorted(por_mes.items()):
        cestas = {c: {"vendas": 0.0, "vendas_acoes": 0.0, "resultado": 0.0, "lucro_isento": 0.0, "itens": []}
                  for c in ("comum", "fii")}
        for v in lista:
            cesta, eh_acao = bucket_rv(v)
            pm = v["preco_medio"] if v["preco_medio"] else (v["pm_atual"] or 0)
            lucro = ((v["preco_venda"] or 0) - pm) * (v["qtd"] or 0) - (v["custos"] or 0)
            c = cestas[cesta]
            c["vendas"] += (v["qtd"] or 0) * (v["preco_venda"] or 0)
            if eh_acao:
                c["vendas_acoes"] += (v["qtd"] or 0) * (v["preco_venda"] or 0)
            c["itens"].append({"ativo": v["ticker"] or v["nome"], "qtd": v["qtd"], "preco": v["preco_venda"],
                               "preco_medio": pm, "lucro": lucro, "acao": eh_acao, "data": v["data_venda"] or ""})
        saida = {"mes": mes_nome, "ano": m_ano, "ordem": ordem, "month_id": month_id, "cestas": {}}
        ir_mes = 0.0
        for nome, c in cestas.items():
            if not c["itens"]:
                continue
            aliquota = IR_VENDA_RV["FII"] if nome == "fii" else IR_VENDA_RV_PADRAO
            isento_acoes = nome == "comum" and c["vendas_acoes"] <= ISENCAO_ACOES_MES
            resultado = 0.0
            for it in c["itens"]:
                if it["acao"] and isento_acoes and it["lucro"] > 0:
                    c["lucro_isento"] += it["lucro"]
                    continue
                resultado += it["lucro"]
            compensado = 0.0
            base = 0.0
            if resultado < 0:
                carry[nome] += -resultado
            else:
                compensado = min(carry[nome], resultado)
                carry[nome] -= compensado
                base = resultado - compensado
            ir = base * aliquota
            ir_mes += ir
            saida["cestas"][nome] = {
                "vendas": c["vendas"], "vendas_acoes": c["vendas_acoes"], "isento_acoes": isento_acoes,
                "lucro_isento": c["lucro_isento"], "resultado": resultado, "compensado": compensado,
                "base": base, "aliquota": aliquota, "ir": ir, "prejuizo_a_compensar": carry[nome],
                "itens": c["itens"],
            }
        # shortcut: dedo-duro somado no mês (a retenção real é por dia de operação) e o
        # que sobra sem IR pra abater não é levado pros meses seguintes; afinar se
        # aparecer mês com muitas vendas pequenas.
        irrf = sum(c["vendas"] for c in cestas.values()) * IRRF_VENDA_RV
        irrf = irrf if irrf > IRRF_MINIMO else 0.0
        irrf_abatido = min(irrf, ir_mes)
        ir_mes -= irrf_abatido
        saida.update(irrf_retido=irrf, irrf_abatido=irrf_abatido)
        total = ir_mes + darf_pendente
        if total >= DARF_MINIMO:
            saida.update(darf=total, darf_acumulado_de_antes=darf_pendente, darf_adiado=0.0)
            darf_pendente = 0.0
        else:
            saida.update(darf=0.0, darf_acumulado_de_antes=darf_pendente, darf_adiado=total)
            darf_pendente = total
        prox_ano, prox_mes = (m_ano + 1, 1) if ordem == 12 else (m_ano, ordem + 1)
        saida["vencimento"] = ultimo_dia_util(prox_ano, prox_mes).isoformat()
        meses.append(saida)
    if ano:
        meses = [m for m in meses if m["ano"] == ano]
    return jsonify({"ok": True, "meses": meses, "prejuizo_a_compensar": carry, "darf_pendente": darf_pendente})


@app.route("/api/ativos/<int:ativo_id>/vender", methods=["POST"])
def vender_ativo(ativo_id):
    """Registra a venda de N unidades de um ativo de renda variável: reduz a
    quantidade a partir do mês informado, lança o valor em Entradas e guarda
    o histórico da venda."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    qtd_vendida = float(data.get("qtd") or 0)
    preco_venda = float(data.get("preco_venda") or 0)
    data_venda = data.get("data_venda") or ""
    custos = float(data.get("custos") or 0)
    if custos < 0:
        return jsonify({"ok": False, "error": "custos inválidos"}), 400

    db = get_db()
    ativo = db.execute("SELECT * FROM ativos WHERE id=? AND tipo='renda_variavel'", (ativo_id,)).fetchone()
    if not ativo:
        return jsonify({"ok": False, "error": "ativo não encontrado"}), 404
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês inválido"}), 400
    if qtd_vendida <= 0:
        return jsonify({"ok": False, "error": "quantidade inválida"}), 400

    am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id)).fetchone()
    if am:
        qtd_atual = am["qtd"] or 0
        cotacao_atual = am["cotacao"] or 0
    else:
        anterior = get_snapshot_anterior(db, ativo_id, month_id)
        qtd_atual = anterior["qtd"] if anterior else 0
        cotacao_atual = anterior["cotacao"] if anterior else 0

    if qtd_vendida > qtd_atual:
        return jsonify({"ok": False, "error": f"quantidade maior que a posição atual ({qtd_atual})"}), 400

    qtd_nova = qtd_atual - qtd_vendida
    if am:
        db.execute("UPDATE ativo_mensal SET qtd=?, cotacao=? WHERE id=?", (qtd_nova, cotacao_atual, am["id"]))
    else:
        db.execute(
            "INSERT INTO ativo_mensal (ativo_id, month_id, qtd, cotacao) VALUES (?,?,?,?)",
            (ativo_id, month_id, qtd_nova, cotacao_atual),
        )

    # Meses SEGUINTES que já têm snapshot próprio (ex: ano importado de uma vez) não
    # herdam a redução por rollover — precisam ter a quantidade abatida manualmente aqui.
    posteriores = db.execute(
        """SELECT am.id, am.qtd FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
           WHERE am.ativo_id=? AND (mo.ano > ? OR (mo.ano = ? AND mo.ordem > ?))""",
        (ativo_id, month["ano"], month["ano"], month["ordem"]),
    ).fetchall()
    for row in posteriores:
        db.execute("UPDATE ativo_mensal SET qtd=? WHERE id=?", (max((row["qtd"] or 0) - qtd_vendida, 0), row["id"]))

    # valor_total é o que ENTRA na conta: cotas × preço − custos. É ele que vira a
    # entrada e que a valorização do mês soma de volta à carteira.
    valor_total = qtd_vendida * preco_venda - custos
    preco_medio = ativo["preco_medio"] or 0
    db.execute(
        "INSERT INTO ativo_vendas (ativo_id, month_id, data_venda, qtd, preco_venda, valor_total, preco_medio, custos) VALUES (?,?,?,?,?,?,?,?)",
        (ativo_id, month_id, data_venda, qtd_vendida, preco_venda, valor_total, preco_medio, custos),
    )
    db.execute(
        "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
        (month_id, "entrada", "Venda de Ativo", ativo["nome"], valor_total),
    )
    if qtd_nova <= 0:
        # Vendeu tudo: é daqui pra frente que o ativo some das telas mensais (os meses
        # anteriores continuam mostrando a posição que existia neles).
        db.execute("UPDATE ativos SET status='Encerrado', encerrado_month_id=? WHERE id=?", (month_id, ativo_id))
    db.commit()
    lucro = (preco_venda - preco_medio) * qtd_vendida - custos if preco_medio else None
    return jsonify({"ok": True, "qtd_restante": qtd_nova, "valor_total": valor_total,
                    "lucro": lucro, **imposto_venda_rv(db, ativo, month, lucro)})


@app.route("/api/ativos/<int:ativo_id>/investir", methods=["POST"])
def investir_ativo(ativo_id):
    """Aporte (dinheiro ENTRANDO num ativo já cadastrado) — o inverso de resgatar/vender.
    Soma ao saldo do mês em vez de pedir pra recalcular o total à mão (mesma folga que
    Resgatar já dá do lado de saída), e por padrão lança a saída em Boletos/Investimento,
    senão o dinheiro sumiria da conta corrente sem deixar rastro em lugar nenhum.

    Passa por upsert_ativo_mensal_db pra herdar de graça o "reabrir ativo encerrado"
    (_reabrir_se_lancou_posicao) — um aporte novo num ativo antigo ressuscita ele, mesmo
    comportamento que Lançar posição já dá pros outros campos."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    data_aporte = (data.get("data") or "").strip()
    lancar_saida = data.get("lancar_saida", True)
    # Registro RETROATIVO: o aporte já está dentro do saldo de fechamento que você
    # digitou pra este mês (é como todo movimento era registrado antes de ativo_aportes
    # existir — e é por isso que o histórico antigo mostrava aporte como rendimento).
    # Aqui só a movimentação é gravada, pra compute_ativo_mensal descontá-la; somar de
    # novo no snapshot dobraria o saldo. Só faz sentido com fechamento INFORMADO no mês
    # (saldo derivado/rolado não "inclui" nada), e é essa a mesma condição sob a qual
    # excluir_aporte deixa o snapshot em paz — desfazer continua simétrico.
    saldo_ja_inclui = bool(data.get("saldo_ja_inclui"))

    db = get_db()
    ativo = db.execute("SELECT * FROM ativos WHERE id=?", (ativo_id,)).fetchone()
    if not ativo:
        return jsonify({"ok": False, "error": "ativo não encontrado"}), 404
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês inválido"}), 400

    am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id)).fetchone()
    comp = compute_ativo_mensal(db, ativo, month, am)
    if saldo_ja_inclui:
        if ativo["tipo"] == "renda_variavel":
            return jsonify({"ok": False, "error": "registro retroativo só vale pra renda fixa e fundo — em renda variável o aporte é a compra de cotas"}), 400
        if not (am and (am["valor"] or 0) and valor_e_confirmado(am)):
            return jsonify({"ok": False, "error": f"{month['nome']} não tem saldo de fechamento informado pra este ativo — desmarque a opção pra somar o aporte ao saldo"}), 400
    # Precisa vir ANTES do upsert (que cria a linha deste mês se ainda não existir) —
    # é o que distingue "primeiro aporte de um ativo novo" de "primeiro aporte SEM data
    # registrada, mas com meses de histórico atrás". Só o primeiro caso deve alimentar
    # o prorrateio por dias (ver ipca_projetado/compute_ativo_mensal) — gravar a data
    # num ativo já estabelecido faria a posição inteira ser tratada como se tivesse
    # acabado de abrir neste mês, subestimando o rendimento dela.
    eh_primeiro_aporte = db.execute(
        "SELECT COUNT(*) c FROM ativo_mensal WHERE ativo_id=?", (ativo_id,)
    ).fetchone()["c"] == 0

    if ativo["tipo"] == "renda_variavel":
        qtd_comprada = float(data.get("qtd") or 0)
        preco_compra = float(data.get("preco") or 0)
        if qtd_comprada <= 0:
            return jsonify({"ok": False, "error": "quantidade inválida"}), 400
        qtd_atual = comp.get("qtd") or 0
        qtd_nova = qtd_atual + qtd_comprada
        preco_medio_atual = ativo["preco_medio"] or 0
        # Corretagem + emolumentos da compra, em R$. Entram no preço médio (é assim
        # que a Receita manda calcular o custo de aquisição) — sem eles o lucro da
        # venda sai maior que o real e o DARF também.
        custos = float(data.get("custos") or 0)
        if custos < 0:
            return jsonify({"ok": False, "error": "custos inválidos"}), 400
        # Preço médio pondera a posição antiga com a compra nova — é o mesmo cálculo que
        # qualquer corretora faz ao registrar uma compra adicional.
        preco_medio_novo = ((preco_medio_atual * qtd_atual) + (preco_compra * qtd_comprada) + custos) / qtd_nova
        campos = {"qtd": qtd_nova}
        if not (comp.get("cotacao") or 0):
            campos["cotacao"] = preco_compra
        upsert_ativo_mensal_db(db, ativo_id, month_id, campos)
        # Meses SEGUINTES que já têm snapshot próprio não herdam a compra por rolagem —
        # mesma ressalva de vender_ativo, só que somando em vez de subtraindo.
        posteriores = db.execute(
            """SELECT am.id, am.qtd FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
               WHERE am.ativo_id=? AND (mo.ano > ? OR (mo.ano = ? AND mo.ordem > ?))""",
            (ativo_id, month["ano"], month["ano"], month["ordem"]),
        ).fetchall()
        for row in posteriores:
            db.execute("UPDATE ativo_mensal SET qtd=? WHERE id=?", ((row["qtd"] or 0) + qtd_comprada, row["id"]))
        db.execute("UPDATE ativos SET preco_medio=? WHERE id=?", (preco_medio_novo, ativo_id))
        # valor_total é o que SAIU da conta (cotas + custos) — é ele que vira a saída
        # em Boletos e que a valorização do mês desconta da carteira.
        valor_total = qtd_comprada * preco_compra + custos
        aporte_id = db.execute(
            "INSERT INTO ativo_aportes (ativo_id, month_id, data_aporte, qtd, preco_compra, valor_total, custos) VALUES (?,?,?,?,?,?,?)",
            (ativo_id, month_id, data_aporte, qtd_comprada, preco_compra, valor_total, custos),
        ).lastrowid
    elif ativo["tipo"] in ("renda_fixa", "fundo"):
        valor_total = float(data.get("valor") or 0)
        if valor_total <= 0:
            return jsonify({"ok": False, "error": "valor inválido"}), 400
        campos = {"valor": (comp.get("valor_efetivo") or 0) + valor_total}
        if ativo["tipo"] == "fundo":
            # Custo de aporte sobe junto com o saldo — senão o aporte aparecia como
            # "valorização" (valor - valor_aplicado), inflando o rendimento do mês.
            campos["valor_aplicado"] = (comp.get("valor_aplicado") or 0) + valor_total
        # O aporte NÃO fecha o mês. Se o saldo deste mês ainda não tinha sido informado
        # por você, o que gravamos aqui segue sendo derivado (valor_confirmado=0) — senão
        # o mês passaria a valer como conferido, o rendimento projetado dele sumiria e a
        # etiqueta "início do mês" cairia só neste ativo. Mês que JÁ tinha fechamento
        # informado continua informado: ali o movimento só soma/subtrai do que você digitou.
        campos["valor_confirmado"] = 1 if (am and (am["valor"] or 0) and valor_e_confirmado(am)) else 0
        if not saldo_ja_inclui:
            upsert_ativo_mensal_db(db, ativo_id, month_id, campos)
        elif ativo["tipo"] == "fundo":
            # "O saldo já inclui" fala do SALDO. O custo de aporte não está em saldo
            # nenhum — é um número que só este registro escreve —, então ele sobe de
            # qualquer jeito. Pular o upsert inteiro aqui deixou um fundo com R$ 401,10
            # de aporte contados como "valorização desde a compra".
            upsert_ativo_mensal_db(db, ativo_id, month_id, {"valor_aplicado": campos["valor_aplicado"]})
        aporte_id = db.execute(
            "INSERT INTO ativo_aportes (ativo_id, month_id, data_aporte, valor_total) VALUES (?,?,?,?)",
            (ativo_id, month_id, data_aporte, valor_total),
        ).lastrowid
    else:
        return jsonify({"ok": False, "error": "tipo de ativo inválido"}), 400

    if eh_primeiro_aporte and not ativo["data_aplicacao"] and data_aporte:
        db.execute("UPDATE ativos SET data_aplicacao=? WHERE id=?", (data_aporte, ativo_id))

    lancamento_id = None
    if lancar_saida and valor_total > 0:
        # Avulso e encerrado: um aporte acontece uma vez. Sem isso gerar_fixos_do_mes o
        # copiava como boleto mensal pra todo mês seguinte.
        cur = db.execute(
            "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor, pontual, encerrado_apos) VALUES (?,?,?,?,?,1,1)",
            (month_id, "boleto", "Investimento", ativo["nome"], valor_total),
        )
        lancamento_id = cur.lastrowid
        db.execute("UPDATE ativo_aportes SET lancamento_id=? WHERE id=?", (lancamento_id, aporte_id))

    db.commit()
    return jsonify({"ok": True, "valor_total": valor_total, "lancamento_id": lancamento_id})


@app.route("/api/ativos/<int:ativo_id>/aportes/<int:aporte_id>", methods=["DELETE"])
def excluir_aporte(ativo_id, aporte_id):
    """Desfaz um aporte — o inverso de investir_ativo, pra aporte lançado errado (valor
    trocado, ativo errado, clique repetido).

    TRÊS coisas nascem de um aporte e as três precisam voltar juntas: a linha em
    ativo_aportes (que o rendimento do mês desconta da variação de saldo), o saldo que
    ele somou no snapshot do mês, e a saída lançada em Boletos/Investimento. Apagar só
    a primeira faria o rendimento do mês PULAR pro valor do aporte — exatamente o erro
    que ativo_aportes existe pra evitar; apagar só as duas primeiras deixaria o dinheiro
    de volta no ativo e saindo da conta corrente ao mesmo tempo.

    O saldo do mês só é revertido enquanto ele é derivado (valor_confirmado=0, ver a
    migração em init_db). Se você já informou o fechamento do mês à mão, aquele número
    é um saldo que você LEU na corretora, e não algo que o aporte sustenta — mexer nele
    seria o app corrigir um extrato que ele não viu. O rendimento do mês se acerta
    sozinho nesse caso, porque ele desconta os aportes e agora há um a menos."""
    db = get_db()
    ap = db.execute("SELECT * FROM ativo_aportes WHERE id=? AND ativo_id=?", (aporte_id, ativo_id)).fetchone()
    if not ap:
        return jsonify({"ok": False, "error": "aporte não encontrado"}), 404
    ativo = db.execute("SELECT * FROM ativos WHERE id=?", (ativo_id,)).fetchone()
    month = db.execute("SELECT * FROM months WHERE id=?", (ap["month_id"],)).fetchone()
    if not ativo or not month:
        return jsonify({"ok": False, "error": "ativo ou mês não encontrado"}), 404
    am = db.execute(
        "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, ap["month_id"])
    ).fetchone()
    comp = compute_ativo_mensal(db, ativo, month, am)

    saldo_ajustado = False
    if ativo["tipo"] == "renda_variavel":
        # Preço médio é média ponderada: dá pra inverter exatamente, mas só do último
        # aporte pra trás — desfazer um do meio deixaria os posteriores calculados em
        # cima de um número que deixou de existir. Melhor recusar do que devolver um
        # preço médio errado com cara de certo.
        ultimo = db.execute("SELECT MAX(id) m FROM ativo_aportes WHERE ativo_id=?", (ativo_id,)).fetchone()["m"]
        if ultimo != aporte_id:
            return jsonify({"ok": False, "error": "só o aporte mais recente deste ativo pode ser desfeito — o preço médio dos seguintes foi calculado em cima dele"}), 400
        qtd_comprada = ap["qtd"] or 0
        qtd_atual = comp.get("qtd") or 0
        qtd_anterior = max(qtd_atual - qtd_comprada, 0)
        pm_atual = ativo["preco_medio"] or 0
        custos = (ap["custos"] or 0) if "custos" in ap.keys() else 0
        pm_anterior = (((pm_atual * qtd_atual) - (ap["preco_compra"] or 0) * qtd_comprada - custos) / qtd_anterior
                       if qtd_anterior > 0 else 0)
        db.execute("UPDATE ativos SET preco_medio=? WHERE id=?", (max(pm_anterior, 0), ativo_id))
        upsert_ativo_mensal_db(db, ativo_id, ap["month_id"], {"qtd": qtd_anterior})
        # Meses seguintes com snapshot próprio receberam a compra na hora (ver
        # investir_ativo) — sem devolver aqui, a quantidade ficaria inflada pra sempre
        # daquele mês em diante.
        posteriores = db.execute(
            """SELECT am.id, am.qtd FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
               WHERE am.ativo_id=? AND (mo.ano > ? OR (mo.ano = ? AND mo.ordem > ?))""",
            (ativo_id, month["ano"], month["ano"], month["ordem"]),
        ).fetchall()
        for row in posteriores:
            db.execute("UPDATE ativo_mensal SET qtd=? WHERE id=?", (max((row["qtd"] or 0) - qtd_comprada, 0), row["id"]))
        saldo_ajustado = True
    else:
        if am and (am["valor"] or 0) and not valor_e_confirmado(am):
            upsert_ativo_mensal_db(db, ativo_id, ap["month_id"],
                                   {"valor": max((am["valor"] or 0) - (ap["valor_total"] or 0), 0), "valor_confirmado": 0})
            saldo_ajustado = True
        # O custo do fundo volta SEMPRE, informado ou derivado o saldo: é o espelho
        # do que investir_ativo grava nos dois casos (ver o ramo saldo_ja_inclui lá).
        if ativo["tipo"] == "fundo" and am and (am["valor_aplicado"] or 0):
            upsert_ativo_mensal_db(db, ativo_id, ap["month_id"],
                                   {"valor_aplicado": max((am["valor_aplicado"] or 0) - (ap["valor_total"] or 0), 0)})

    # Três desfechos, não dois: "nenhum" (o aporte foi lançado sem saída, ou ela já foi
    # apagada à mão) é tão normal quanto "removido", e avisar "confira em Pagamentos"
    # nesses casos manda a pessoa procurar o que nunca existiu. Só "ambiguo" — dois
    # lançamentos idênticos, sem vínculo gravado — merece aviso.
    lancamento = "nenhum"
    if ap["lancamento_id"]:
        if db.execute("DELETE FROM lancamentos WHERE id=?", (ap["lancamento_id"],)).rowcount > 0:
            lancamento = "removido"
    else:
        # Aporte anterior à coluna lancamento_id (ou lançado sem saída): casa pelo que
        # investir_ativo escrevia — mês + boleto + categoria Investimento + nome do
        # ativo + valor — e só apaga se o candidato for ÚNICO. Entre dois lançamentos
        # iguais, apagar o errado é pior que deixar a limpeza pra pessoa.
        cands = db.execute(
            """SELECT id FROM lancamentos WHERE month_id=? AND tipo='boleto' AND categoria='Investimento'
               AND descricao=? AND ROUND(valor, 2) = ROUND(?, 2)""",
            (ap["month_id"], ativo["nome"], ap["valor_total"]),
        ).fetchall()
        if len(cands) == 1:
            db.execute("DELETE FROM lancamentos WHERE id=?", (cands[0]["id"],))
            lancamento = "removido"
        elif len(cands) > 1:
            lancamento = "ambiguo"

    db.execute("DELETE FROM ativo_aportes WHERE id=?", (aporte_id,))
    db.commit()
    return jsonify({"ok": True, "valor_total": ap["valor_total"] or 0,
                    "saldo_ajustado": saldo_ajustado, "lancamento": lancamento})


@app.route("/api/ativos/<int:ativo_id>/sacar", methods=["POST"])
def sacar_ativo(ativo_id):
    """Saque PARCIAL de renda fixa/fundo — o inverso de investir_ativo. Reduz o saldo do
    mês sem fechar a posição (diferente de Resgatar, que é saque TOTAL e encerra o ativo
    via encerrado_month_id). Renda variável já tem o equivalente em vender_ativo (reduz
    qtd, lança entrada) — não passa por aqui.

    Sem rastrear isto numa tabela própria, um saque parcial feito só editando "valor
    final" à mão vira rendimento NEGATIVO em compute_ativo_mensal — não tem como
    distinguir "perdeu dinheiro" de "tirou dinheiro" olhando só a variação de saldo.
    ativo_saques é essa distinção."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    valor_total = float(data.get("valor") or 0)
    data_saque = (data.get("data") or "").strip()
    lancar_entrada = data.get("lancar_entrada", True)
    # Mesmo registro retroativo de investir_ativo, pro lado de saída: o saque já foi
    # descontado do saldo de fechamento digitado, então só ativo_saques é gravado.
    saldo_ja_inclui = bool(data.get("saldo_ja_inclui"))

    db = get_db()
    ativo = db.execute(
        "SELECT * FROM ativos WHERE id=? AND tipo IN ('renda_fixa','fundo')", (ativo_id,)
    ).fetchone()
    if not ativo:
        return jsonify({"ok": False, "error": "ativo não encontrado (ou é renda variável: use Vender)"}), 404
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês inválido"}), 400
    if valor_total <= 0:
        return jsonify({"ok": False, "error": "valor inválido"}), 400

    am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id)).fetchone()
    comp = compute_ativo_mensal(db, ativo, month, am)
    if saldo_ja_inclui:
        if not (am and (am["valor"] or 0) and valor_e_confirmado(am)):
            return jsonify({"ok": False, "error": f"{month['nome']} não tem saldo de fechamento informado pra este ativo — desmarque a opção pra descontar o saque do saldo"}), 400
        # O saldo atual já está sem o dinheiro; o teto que faz sentido é o que havia
        # ANTES do saque (abertura + aportes do mês), e o "zeraria o saldo" não se aplica —
        # o saldo digitado é o que sobrou, e ele não é zero (senão lancou_final seria falso).
        havia = (comp.get("valor_inicio") if ativo["tipo"] == "renda_fixa" else comp.get("valor_mes_anterior")) or 0
        havia += comp.get("aportes_mes") or 0
        if havia and valor_total > havia:
            return jsonify({"ok": False, "error": f"valor maior do que havia no ativo antes do saque ({havia:.2f})"}), 400
        db.execute(
            "INSERT INTO ativo_saques (ativo_id, month_id, data_saque, valor_total) VALUES (?,?,?,?)",
            (ativo_id, month_id, data_saque, valor_total),
        )
        lancamento_id = None
        if lancar_entrada:
            cur = db.execute(
                "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
                (month_id, "entrada", "Saque de Investimento", ativo["nome"], valor_total),
            )
            lancamento_id = cur.lastrowid
        db.commit()
        return jsonify({"ok": True, "valor_total": valor_total, "lancamento_id": lancamento_id})
    saldo_atual = comp.get("valor_efetivo") or 0
    if valor_total > saldo_atual:
        return jsonify({"ok": False, "error": f"valor maior que o saldo atual ({saldo_atual})"}), 400
    # Zerar o saldo por aqui colide com a regra de "zero = ainda não preenchi" (ver
    # compute_ativo_mensal/lancou_final): no mês seguinte o saldo rolaria de volta como
    # se o saque nunca tivesse acontecido. Saque de tudo é Resgatar, que fecha o ativo
    # de verdade (encerrado_month_id) em vez de só zerar um campo.
    if valor_total == saldo_atual:
        return jsonify({"ok": False, "error": "isso zeraria o saldo — escolha resgate Total pra encerrar de vez"}), 400

    campos = {"valor": saldo_atual - valor_total}
    if ativo["tipo"] == "fundo":
        # Custo de aporte desce junto com o saldo, mesma simetria de investir_ativo —
        # senão o saque aparecia como desvalorização (valor caiu, valor_aplicado não).
        campos["valor_aplicado"] = max((comp.get("valor_aplicado") or 0) - valor_total, 0)
    # O saque NÃO fecha o mês. Se o saldo deste mês ainda não tinha sido informado
    # por você, o que gravamos aqui segue sendo derivado (valor_confirmado=0) — senão
    # o mês passaria a valer como conferido, o rendimento projetado dele sumiria e a
    # etiqueta "início do mês" cairia só neste ativo. Mês que JÁ tinha fechamento
    # informado continua informado: ali o movimento só soma/subtrai do que você digitou.
    campos["valor_confirmado"] = 1 if (am and (am["valor"] or 0) and valor_e_confirmado(am)) else 0
    upsert_ativo_mensal_db(db, ativo_id, month_id, campos)
    db.execute(
        "INSERT INTO ativo_saques (ativo_id, month_id, data_saque, valor_total) VALUES (?,?,?,?)",
        (ativo_id, month_id, data_saque, valor_total),
    )

    lancamento_id = None
    if lancar_entrada:
        cur = db.execute(
            "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
            (month_id, "entrada", "Saque de Investimento", ativo["nome"], valor_total),
        )
        lancamento_id = cur.lastrowid

    db.commit()
    return jsonify({"ok": True, "valor_total": valor_total, "lancamento_id": lancamento_id})


@app.route("/api/ativos/<int:ativo_id>/resgatar", methods=["POST"])
def resgatar_ativo(ativo_id):
    """Resgate TOTAL de um ativo de renda fixa ou fundo — o equivalente do
    /vender da renda variável, que não existia pra esses dois tipos.

    Sem isso, a única forma de tirar um CDB da carteira era "Excluir", que fecha a
    posição mas não conta pra lugar nenhum onde o dinheiro foi parar: R$ 34 mil
    saíam do total investido e não entravam em nada. Aqui o resgate fecha o ativo a
    partir do mês (mesma coluna `encerrado_month_id` do Encerrar/Vender) E lança o
    valor em Entradas, que é onde ele de fato está depois do resgate.

    Resgate PARCIAL não passa por aqui — é só editar o valor final do mês no
    formulário do ativo, que a corrente do mês seguinte já acompanha."""
    data = request.get_json(force=True)
    month_id = data.get("month_id")
    valor = float(data.get("valor") or 0)
    data_resgate = (data.get("data") or "").strip()
    lancar_entrada = data.get("lancar_entrada", True)

    db = get_db()
    ativo = db.execute(
        "SELECT * FROM ativos WHERE id=? AND tipo IN ('renda_fixa','fundo')", (ativo_id,)
    ).fetchone()
    if not ativo:
        return jsonify({"ok": False, "error": "ativo não encontrado (ou é renda variável: use Vender)"}), 404
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    if not month:
        return jsonify({"ok": False, "error": "mês inválido"}), 400
    if valor < 0:
        return jsonify({"ok": False, "error": "valor inválido"}), 400

    # Snapshot zerado no mês do resgate: o histórico do ativo mostra que ele foi a
    # zero ali, em vez de simplesmente parar. Mesma coisa que delete_ativo faz.
    db.execute("DELETE FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id))
    db.execute(
        "INSERT INTO ativo_mensal (ativo_id, month_id, valor, valor_aplicado, ir_iof, qtd, cotacao, dividendos) VALUES (?,?,0,0,0,0,0,0)",
        (ativo_id, month_id),
    )
    # Meses posteriores que já tenham snapshot próprio ficariam ressuscitando a
    # posição (o filtro por encerrado_month_id os esconde, mas a linha continuaria
    # lá pra confundir um import futuro).
    db.execute(
        """DELETE FROM ativo_mensal WHERE ativo_id=? AND month_id IN (
             SELECT id FROM months WHERE ano > ? OR (ano = ? AND ordem > ?)
           )""",
        (ativo_id, month["ano"], month["ano"], month["ordem"]),
    )
    db.execute(
        "INSERT INTO ativo_vendas (ativo_id, month_id, data_venda, qtd, preco_venda, valor_total) VALUES (?,?,?,0,0,?)",
        (ativo_id, month_id, data_resgate, valor),
    )
    db.execute(
        "UPDATE ativos SET status='Encerrado', encerrado_month_id=? WHERE id=?", (month_id, ativo_id)
    )
    lancamento_id = None
    if lancar_entrada and valor > 0:
        cur = db.execute(
            "INSERT INTO lancamentos (month_id, tipo, categoria, descricao, valor) VALUES (?,?,?,?,?)",
            (month_id, "entrada", "Resgate de Investimento", ativo["nome"], valor),
        )
        lancamento_id = cur.lastrowid
    db.commit()
    return jsonify({"ok": True, "valor": valor, "lancamento_id": lancamento_id})


@app.route("/api/ativos/<int:ativo_id>/historico")
def historico_ativo(ativo_id):
    """Série mensal de valor_efetivo/valor_inicio de UM ativo, do primeiro mês com
    snapshot em diante — usada pelo mini-gráfico de histórico no modal de editar
    investimento. Reaproveita compute_ativo_mensal() (mesma função que já alimenta
    /api/ativo_mensal), só que passeando por todos os meses de um único ativo em
    vez de todos os ativos de um único mês."""
    db = get_db()
    ativo = db.execute("SELECT * FROM ativos WHERE id=?", (ativo_id,)).fetchone()
    if not ativo:
        return jsonify({"ok": False, "error": "ativo não encontrado"}), 404

    primeiro = db.execute(
        """SELECT mo.ano, mo.ordem FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
           WHERE am.ativo_id=? ORDER BY mo.ano, mo.ordem LIMIT 1""",
        (ativo_id,),
    ).fetchone()
    if not primeiro:
        return jsonify({"ok": True, "pontos": []})

    # Para no mês corrente: `months` é semeado meses à frente, e como o saldo agora
    # rola pra frente sozinho, sem esse teto o gráfico ganhava um rabo reto de mais
    # de um ano — uma projeção desenhada com cara de histórico.
    hoje = date.today()
    meses = db.execute(
        """SELECT * FROM months
           WHERE (ano > ? OR (ano = ? AND ordem >= ?))
             AND (ano < ? OR (ano = ? AND ordem <= ?))
           ORDER BY ano, ordem""",
        (primeiro["ano"], primeiro["ano"], primeiro["ordem"], hoje.year, hoje.year, hoje.month),
    ).fetchall()

    pontos = []
    for month in meses:
        am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month["id"])).fetchone()
        comp = compute_ativo_mensal(db, ativo, month, am)
        pontos.append({
            "mes": month["nome"], "ano": month["ano"], "month_id": month["id"],
            "valor_efetivo": comp.get("valor_efetivo") or 0,
            "valor_inicio": comp.get("valor_inicio"),
            "valor_estimado": bool(comp.get("valor_estimado")),
            "aportes_mes": comp.get("aportes_mes") or 0,
            "saques_mes": comp.get("saques_mes") or 0,
            "rendimento": renda_do_mes(comp),
            "valorizacao": valorizacao_do_mes(comp),
        })

    # Movimentações = o dinheiro que ENTROU e SAIU do ativo por ato explícito
    # (Investir/Sacar/Vender/Resgatar), que é justamente o que não dá pra ler na
    # curva do saldo: um aporte e um mês de alta boa desenham a mesma subida. Vem
    # junto do histórico porque quem abre o ativo quer as duas coisas, e uma
    # requisição a mais só pra isso deixaria a folha piscando em duas etapas.
    # Resgate total mora em ativo_vendas (é o que resgatar_ativo/vender_ativo
    # gravam), então a mesma linha vira "Venda" na renda variável e "Resgate" nos
    # outros dois tipos — a tabela é uma, a palavra é a do tipo do ativo.
    movs = db.execute(
        """SELECT 'aporte' AS mov, ap.id AS mov_id, ap.data_aporte AS data, ap.valor_total AS valor,
                  ap.qtd AS qtd, ap.preco_compra AS preco, mo.nome AS mes, mo.ano AS ano, mo.ordem AS ordem
             FROM ativo_aportes ap JOIN months mo ON mo.id = ap.month_id WHERE ap.ativo_id = ?
           UNION ALL
           SELECT 'saque', sq.id, sq.data_saque, sq.valor_total, 0, 0, mo.nome, mo.ano, mo.ordem
             FROM ativo_saques sq JOIN months mo ON mo.id = sq.month_id WHERE sq.ativo_id = ?
           UNION ALL
           SELECT 'venda', vd.id, vd.data_venda, vd.valor_total, vd.qtd, vd.preco_venda, mo.nome, mo.ano, mo.ordem
             FROM ativo_vendas vd JOIN months mo ON mo.id = vd.month_id WHERE vd.ativo_id = ?
           ORDER BY ano DESC, ordem DESC, data DESC""",
        (ativo_id, ativo_id, ativo_id),
    ).fetchall()
    # Lucro da venda (renda variável): (preço de venda − preço médio) × qtd, com o PM
    # carimbado na venda (vendas antigas caem no PM atual) e o IR que a Receita
    # cobraria — é o número que o import de relatório gravou no lugar do PREÇO uma
    # vez (HGRE11: "lucro de R$39,38" virou 11 cotas a R$ 39,38) e ninguém viu, porque
    # a tela não mostrava lucro nenhum pra bater.
    pm_por_venda = {}
    if ativo["tipo"] == "renda_variavel":
        for v in db.execute("SELECT id, month_id, preco_medio, custos FROM ativo_vendas WHERE ativo_id=?", (ativo_id,)):
            pm_por_venda[v["id"]] = (v["preco_medio"] if v["preco_medio"] else (ativo["preco_medio"] or 0), v["month_id"], v["custos"] or 0)
    rotulos = {"aporte": "Aporte", "saque": "Saque",
               "venda": "Venda" if ativo["tipo"] == "renda_variavel" else "Resgate"}
    movimentacoes = []
    for m in movs:
        item = {
            "id": m["mov_id"],
            "tipo": m["mov"],
            "rotulo": rotulos[m["mov"]],
            "entrada": m["mov"] == "aporte",
            "data": m["data"] or "",
            "mes": m["mes"], "ano": m["ano"],
            "valor": m["valor"] or 0,
            "qtd": m["qtd"] or 0,
            "preco": m["preco"] or 0,
        }
        if m["mov"] == "venda" and m["mov_id"] in pm_por_venda and (m["qtd"] or 0):
            pm, mid, custos_venda = pm_por_venda[m["mov_id"]]
            if pm:
                lucro = ((m["preco"] or 0) - pm) * (m["qtd"] or 0) - custos_venda
                mes_venda = db.execute("SELECT * FROM months WHERE id=?", (mid,)).fetchone()
                item.update(lucro=lucro, preco_medio=pm, **imposto_venda_rv(db, ativo, mes_venda, lucro))
        movimentacoes.append(item)

    return jsonify({"ok": True, "pontos": pontos, "movimentacoes": movimentacoes,
                    "ir": ir_acumulado_ativo(db, ativo, meses, pontos)})


def proximo_degrau_ir(inicio, a_partir_de):
    """Primeira data DEPOIS de `a_partir_de` em que a alíquota regressiva cai —
    (data, alíquota nova) ou None quando já está no piso de 15%."""
    for teto, _ in TABELA_IR_REGRESSIVA:
        virada = inicio + timedelta(days=teto + 1)
        if virada > a_partir_de:
            return virada, aliquota_ir_regressiva(teto + 1)
    return None


def ir_acumulado_ativo(db, ativo, meses, pontos):
    """"Quanto de IR eu pago se resgatar hoje, e vale esperar?" — só renda fixa
    tributada. O IR do resgate é ganho acumulado × alíquota DO DIA (não a soma do
    que foi provisionado mês a mês, que mistura alíquotas de prazos diferentes); a
    economia de esperar o próximo degrau é o mesmo ganho × a diferença de alíquota
    — sem contar o que ainda vai render até lá, então é um piso.

    O ganho sai da conta EXATA, não da soma dos brutos mensais: saldo do último
    fechamento − abertura do primeiro mês − aportes + saques. Somar os meses dobra
    quando o histórico é esparso (aplicado em março, nada lançado até dezembro: os
    meses do meio projetam pela taxa E dezembro mede a diferença inteira de novo),
    e é justamente assim que um ativo antigo é lançado pra trás. Ativo mais antigo
    que o primeiro mês lançado tem ganho anterior que o app não viu — o número sai
    menor que o da corretora até a abertura de verdade ser lançada."""
    if ativo["tipo"] != "renda_fixa" or ativo_isento_ir(ativo) or not meses:
        return None
    primeiro = ultimo = None
    for month in meses:
        am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo["id"], month["id"])).fetchone()
        comp = compute_ativo_mensal(db, ativo, month, am)
        if comp.get("encerrado"):
            break
        if primeiro is None and comp.get("valor_inicio") is not None:
            primeiro = comp
        ultimo = comp
    if primeiro is None or ultimo is None:
        return None
    movs = db.execute(
        """SELECT (SELECT COALESCE(SUM(valor_total),0) FROM ativo_aportes WHERE ativo_id=?) AS ap,
                  (SELECT COALESCE(SUM(valor_total),0) FROM ativo_saques WHERE ativo_id=?) AS sq""",
        (ativo["id"], ativo["id"]),
    ).fetchone()
    bruto = (ultimo.get("valor_efetivo") or 0) - (primeiro.get("valor_inicio") or 0) - (movs["ap"] or 0) + (movs["sq"] or 0)
    inicio, estimada = inicio_do_ativo(db, ativo)
    if inicio is None:
        return None
    hoje = date.today()
    lotes = lotes_do_ativo(db, ativo, hoje) or [(inicio, 1.0)]
    aliquota = aliquota_dos_lotes(lotes, hoje)
    ir_hoje = max(bruto, 0) * aliquota
    # O próximo degrau é o do lote que vira primeiro; a alíquota nova é a média
    # dos lotes naquele dia (os outros podem continuar onde estão).
    viradas = [g[0] for g in (proximo_degrau_ir(d, hoje) for d, _ in lotes) if g]
    degrau = (min(viradas), aliquota_dos_lotes(lotes, min(viradas))) if viradas else None
    out = {"rend_bruto_acumulado": bruto, "aliquota_hoje": aliquota, "ir_hoje": ir_hoje,
           "aliquota_estimada": estimada, "desde": meses[0]["nome"] + "/" + str(meses[0]["ano"])}
    if degrau:
        data_degrau, aliquota_nova = degrau
        out["proximo_degrau"] = {"data": data_degrau.isoformat(), "aliquota": aliquota_nova,
                                 "economia": max(bruto, 0) * (aliquota - aliquota_nova)}
    return out


# ---------------------------------------------------------------------------
# Cálculo dos campos derivados por tipo de ativo, para um mês específico
# ---------------------------------------------------------------------------
# Um snapshot só "conta" se tiver alguma posição dentro dele. Uma linha existir na
# tabela não quer dizer nada: o import da planilha cria uma linha por ativo em TODOS
# os 12 meses do ano, e as dos meses que ainda não aconteceram nascem zeradas.
# Enquanto o mês anterior era lido ao pé da letra, essas linhas vazias cortavam a
# corrente do saldo — o ativo "zerava" em setembro e nunca mais voltava.
SNAP_NAO_VAZIO = """COALESCE(NULLIF(am.valor,0), NULLIF(am.qtd,0),
                             NULLIF(am.dividendos,0), NULLIF(am.valor_inicio_manual,0), 0) != 0"""

# "Ter posição" é mais estreito que "não estar vazio": um mês com só dividendos
# lançados é um mês real (você recebeu o provento), mas não prova que o ativo já
# estava na carteira — o import de relatório chegou a lançar provento num FII com
# zero cotas. Serve pra achar o PRIMEIRO mês do ativo, e só.
SNAP_COM_POSICAO = """COALESCE(NULLIF(am.valor,0), NULLIF(am.qtd,0),
                               NULLIF(am.valor_inicio_manual,0), 0) != 0"""


def snapshot_vazio(snap):
    """Gêmeo em Python de SNAP_NAO_VAZIO, pra uma linha já buscada."""
    if snap is None:
        return True
    return not any((snap["valor"] or 0, snap["qtd"] or 0,
                    snap["dividendos"] or 0, snap["valor_inicio_manual"] or 0))


def valor_e_confirmado(snap):
    """O `valor` desta linha é um saldo de fechamento que o usuário INFORMOU (True) ou
    um saldo que Investir/Sacar escreveram sozinhos a partir do saldo anterior (False)?

    Só faz sentido junto com `valor != 0`; ver a migração de `valor_confirmado` em
    init_db(). NULL (todo o legado, e todo mês salvo pelo formulário) = informado."""
    if snap is None:
        return False
    if "valor_confirmado" not in snap.keys():
        return True
    return snap["valor_confirmado"] is None or snap["valor_confirmado"] != 0


def get_snapshot_anterior(db, ativo_id, month_id):
    """Snapshot mensal mais recente COM POSIÇÃO antes deste mês (linha inteira, None
    se não houver). Meses vazios são pulados — ver SNAP_COM_POSICAO acima."""
    m = db.execute("SELECT ano, ordem FROM months WHERE id=?", (month_id,)).fetchone()
    if not m:
        return None
    return db.execute(
        f"""SELECT am.* FROM ativo_mensal am
           JOIN months mo ON mo.id = am.month_id
           WHERE am.ativo_id=? AND (mo.ano < ? OR (mo.ano = ? AND mo.ordem < ?))
             AND {SNAP_NAO_VAZIO}
           ORDER BY mo.ano DESC, mo.ordem DESC LIMIT 1""",
        (ativo_id, m["ano"], m["ano"], m["ordem"]),
    ).fetchone()


def saldo_de_fechamento(snap):
    """Com quanto um snapshot mensal FECHA o mês — é isso que o mês seguinte abre.
    Normalmente é o valor final; mas num mês aberto (você lançou o valor de início e
    ainda não digitou o final) o saldo não é zero, é o de abertura: o dinheiro está
    lá, só não foi atualizado. Sem essa distinção, abrir o mês seguinte de uma
    carteira inteira dava R$ 0,00."""
    if snap is None:
        return None
    valor = snap["valor"] or 0
    if not valor and (snap["valor_inicio_manual"] or 0):
        return snap["valor_inicio_manual"]
    return valor


def get_valor_anterior(db, ativo_id, month_id):
    """Saldo com que o último mês com posição fechou (None se não houver nenhum) — é
    o "valor no início do mês" da renda fixa quando não foi informado à mão."""
    return saldo_de_fechamento(get_snapshot_anterior(db, ativo_id, month_id))


def soma_aportes_do_mes(db, ativo_id, month_id):
    """Total investido (via 'Investir') NESTE mês, pra descontar da variação de saldo
    quando o rendimento é medido em vez de projetado — ver compute_ativo_mensal. Sem
    isso, um aporte de R$1.000 apareceria inteiro como rendimento."""
    row = db.execute(
        "SELECT COALESCE(SUM(valor_total),0) s FROM ativo_aportes WHERE ativo_id=? AND month_id=?",
        (ativo_id, month_id),
    ).fetchone()
    return row["s"] or 0


def soma_saques_do_mes(db, ativo_id, month_id):
    """Total sacado (via 'Sacar') NESTE mês — o inverso de soma_aportes_do_mes, somado
    de volta na variação de saldo pra um saque parcial não aparecer como perda."""
    row = db.execute(
        "SELECT COALESCE(SUM(valor_total),0) s FROM ativo_saques WHERE ativo_id=? AND month_id=?",
        (ativo_id, month_id),
    ).fetchone()
    return row["s"] or 0


def soma_vendas_do_mes(db, ativo_id, month_id):
    """Total VENDIDO (Vender/Resgatar) neste mês — o que saiu do ativo em dinheiro
    e por isso não é desvalorização quando a carteira encolhe."""
    row = db.execute(
        "SELECT COALESCE(SUM(valor_total),0) s FROM ativo_vendas WHERE ativo_id=? AND month_id=?",
        (ativo_id, month_id),
    ).fetchone()
    return row["s"] or 0


# "Rendimento" era três coisas somadas num número só: juros líquidos da renda fixa,
# variação de cota do fundo e proventos da renda variável — e a valorização de preço
# da renda variável não entrava em lugar nenhum (só o acumulado desde a compra, por
# ativo). Aqui vira duas leituras, e TODO consumidor (Dashboard, Busca, histórico,
# assistente) passa por estas duas funções em vez de somar campos por conta própria:
#   renda        = o que o ativo PAGA: juros líquidos (RF), variação líquida de cota
#                  (fundo — é um fundo de renda fixa, a variação é juros) e proventos (RV).
#   valorizacao  = o que o PREÇO fez no mês, só renda variável (valorizacao_mes), já
#                  descontadas compras e somadas vendas PARCIAIS do mês. Ganho NÃO
#                  realizado — ativo vendido por inteiro no mês vale None, ver o
#                  curto-circuito de compute_ativo_mensal.
# A Simulação continua projetando só com a renda: a valorização de um mês bom de
# bolsa não é taxa, e entrar na média mentiria sobre o futuro.
def renda_do_mes(comp):
    tipo = comp.get("tipo")
    if tipo == "renda_fixa":
        return comp.get("rend_liquido") or 0
    if tipo == "fundo":
        return comp.get("rendimento_liquido_mes") or 0
    if tipo == "renda_variavel":
        return comp.get("dividendos") or 0
    return 0


def valorizacao_do_mes(comp):
    if comp.get("tipo") == "renda_variavel":
        return comp.get("valorizacao_mes") or 0
    return 0


def ativo_encerrado_ate(db, ativo, month):
    """True se o ativo já tinha sido resgatado/vendido quando este mês começou (ou
    foi encerrado NELE). A partir daí ele não tem posição nenhuma: nem saldo, nem
    rendimento, nem lugar nas listas do mês."""
    fim = ativo["encerrado_month_id"] if "encerrado_month_id" in ativo.keys() else None
    if not fim:
        return False
    m = db.execute("SELECT ano, ordem FROM months WHERE id=?", (fim,)).fetchone()
    if not m:
        return False
    return month["ano"] * 12 + month["ordem"] >= m["ano"] * 12 + m["ordem"]


def cdb_equivalente(db, ativo, month):
    """Gross-up de LCI/LCA: a taxa que um CDB (tributado) precisaria pagar pra render
    o mesmo líquido — `taxa / (1 − alíquota)`. A alíquota é a do PRAZO do papel
    (vencimento − aplicação; sem vencimento, o prazo corrido até o fim do mês), pela
    mesma tabela regressiva do IR. Devolve {} pra tributado; pra isento devolve
    `cdb_equivalente` na mesma unidade do `percentual` do ativo (fração do CDI, ou
    taxa a.a. no prefixado/IPCA+) e a alíquota usada. IPCA+ faz o gross-up sobre o
    NOMINAL (IPCA 12m + spread) e devolve o spread equivalente — grossar só o spread
    subestimaria: o IPCA também é tributado num CDB."""
    if not ativo_isento_ir(ativo):
        return {}
    inicio, _ = inicio_do_ativo(db, ativo)
    if inicio is None:
        return {}
    fim = None
    if ativo["data_vencimento"]:
        try:
            fim = datetime.strptime(ativo["data_vencimento"], "%Y-%m-%d").date()
        except ValueError:
            fim = None
    if fim is None:
        fim = date(month["ano"], month["ordem"], calendar.monthrange(month["ano"], month["ordem"])[1])
    aliquota = aliquota_ir_regressiva(max((fim - inicio).days, 0))
    pct = ativo["percentual"] or 0
    if not pct:
        return {}
    indexador = (ativo["indexador"] or "").upper()
    if indexador == "IPCA":
        ipca = ipca_12m(db)
        if ipca is None:
            return {}
        nominal = (1 + ipca) * (1 + pct) - 1
        nominal_cdb = nominal / (1 - aliquota)
        equiv = (1 + nominal_cdb) / (1 + ipca) - 1
    else:
        equiv = pct / (1 - aliquota)
    return {"cdb_equivalente": equiv, "cdb_equivalente_aliquota": aliquota}


def compute_ativo_mensal(db, ativo, month, am_row):
    """Combina o spec do ativo + snapshot do mês e calcula os campos derivados."""
    # Encerrado a partir deste mês = posição zerada, ponto final. Precisa ser aqui, e
    # não só no filtro da lista: TODO consumidor (dashboard, patrimônio, busca,
    # resumos do Telegram) passa por esta função, e agora que o saldo rola pra frente
    # sozinho, um ativo resgatado que não fosse cortado aqui continuaria somando no
    # total investido pra sempre.
    if ativo_encerrado_ate(db, ativo, month):
        zerado = dict(ativo)
        zerado.update(valor=0, valor_aplicado=0, ir_iof=0, qtd=0, cotacao=0, dividendos=0,
                      descricao=None, valor_inicio_manual=None, qtd_cotas=None, valor_cota=None,
                      tem_lancamento=False, encerrado=True,
                      valor_inicio=None, valor_final=0, rend_bruto=None, imposto=None, rend_liquido=None,
                      rend_aproximado=False, aliquota_ir=None, aliquota_estimada=False,
                      valorizacao=0, valor_liquido=0, valor_mes_anterior=None, rendimento_liquido_mes=None,
                      investido=0, carteira=0, lp=0, rentab=0, valor_efetivo=0, valor_estimado=False,
                      aportes_mes=0, saques_mes=0, valorizacao_mes=None,
                      dias_vencimento=None, cadastro_incompleto=cadastro_incompleto(ativo, db))
        # No MÊS da venda total o ganho/perda entre o fechamento anterior e o preço
        # de venda fica de FORA da valorização, de propósito: ele é REALIZADO, e a
        # linha da tela diz "não realizada". Chegou a entrar aqui, e o Dashboard
        # (que soma pelo backend) passou a divergir de Investimentos (que soma a
        # lista do mês, de onde list_ativo_mensal já tirou o ativo vendido) em
        # exatamente esse valor. Lucro de venda é assunto de DARF, que o app não faz.
        return zerado

    base = {
        "valor": 0, "valor_aplicado": 0, "ir_iof": 0, "qtd": 0, "cotacao": 0, "dividendos": 0,
        "descricao": None, "valor_inicio_manual": None, "qtd_cotas": None, "valor_cota": None,
    }
    if am_row:
        base.update(dict(am_row))
    # Mês sem nada lançado: rola o último saldo conhecido em vez de zerar (dividendos
    # fica 0 — é o provento recebido NO período, não um saldo acumulado). Isso é
    # DELIBERADO pra ativos que você não mexe todo mês (ex: um CDB parado). Pra
    # "fechar" um ativo a partir de um mês, use Encerrar/Vender (grava
    # encerrado_month_id, ver delete_ativo/vender_ativo) — é o que corta a corrente.
    # ir_iof (fundo) TAMBÉM rola — é o IR/IOF provisionado sobre o saldo atual (um
    # estoque, como valor_aplicado), não um evento do mês. Sem rolar, um mês parado
    # logo depois de um mês com ir_iof>0 fazia valor_liquido "perder" esse imposto
    # de vista e reportar um rendimento_liquido_mes fantasma igual a esse ir_iof.
    #
    # "Sem nada lançado" inclui a LINHA VAZIA, não só a linha ausente: o import da
    # planilha grava uma linha por ativo em cada mês do ano, e a dos meses que ainda
    # não aconteceram nasce toda zerada. Enquanto só a ausência valia, o fundo Inter
    # (que ganhou uma dessas) aparecia com R$ 0,00 em setembro enquanto toda a renda
    # fixa ao lado rolava normalmente.
    vazio = snapshot_vazio(am_row)
    if vazio:
        anterior = get_snapshot_anterior(db, ativo["id"], month["id"])
        if anterior:
            base.update(valor=saldo_de_fechamento(anterior), valor_aplicado=anterior["valor_aplicado"],
                        qtd=anterior["qtd"], cotacao=anterior["cotacao"], ir_iof=anterior["ir_iof"])
    result = dict(ativo)
    result.update(base)
    result["tem_lancamento"] = not vazio
    # O valor mostrado veio de um fechamento rolado (ou do saldo de abertura), e não
    # de um valor final digitado neste mês — a tela marca esses com "início do mês".
    # Decidido aqui pra que front (valorExibidoInfo) e back (_valor_exibido_ativo)
    # leiam o mesmo bit em vez de cada um reinventar a regra.
    # "Lançou o final" é mais estreito que "tem valor": Investir/Sacar também gravam
    # em `valor` (saldo anterior ± o movimento), e ler isso como fechamento fazia o
    # mês do aporte reportar rendimento zero e perder a etiqueta "início do mês" —
    # ver a migração de valor_confirmado em init_db().
    lancou_final = bool(am_row and (am_row["valor"] or 0)) and valor_e_confirmado(am_row)
    estimado = ativo["tipo"] in ("renda_fixa", "fundo") and not lancou_final

    tipo = ativo["tipo"]
    # Aporte/saque do mês entram em vários pontos da conta abaixo (e a tela mostra o
    # movimento junto do saldo), então são buscados uma vez só. Renda variável não
    # usa: lá o aporte já virou qtd/preço médio.
    aportes_mes = soma_aportes_do_mes(db, ativo["id"], month["id"]) if tipo in ("renda_fixa", "fundo") else 0
    saques_mes = soma_saques_do_mes(db, ativo["id"], month["id"]) if tipo in ("renda_fixa", "fundo") else 0
    result["aportes_mes"] = aportes_mes
    result["saques_mes"] = saques_mes
    if tipo == "renda_fixa":
        valor_inicio = base["valor_inicio_manual"]
        if valor_inicio is None:
            valor_inicio = get_valor_anterior(db, ativo["id"], month["id"])
        # PRIMEIRO mês do ativo (nada antes, nada digitado) com aporte registrado: o
        # dinheiro entrou neste mês, então ele abriu com zero e o rendimento é o que
        # sobra do saldo depois do aporte. Sem isso o primeiro mês nunca tinha
        # rendimento — não havia de onde medir — mesmo com o aporte gravado ao lado.
        if valor_inicio is None and aportes_mes:
            valor_inicio = 0
        valor_final = base["valor"]
        rend_aproximado = False
        # Bruto e líquido saem SEMPRE em par, medido ou projetado. Antes o mês medido
        # gravava a variação de saldo direto em rend_liquido (sem IR nenhum) e o mês
        # projetado descontava 23,5% — a série caía um degrau todo mês aberto, e o
        # Dashboard do mês corrente ficava ~25% abaixo dos fechados, só por isso. O
        # saldo que se digita é o BRUTO da corretora (conferido: CDB a 100,5% do CDI
        # rendeu exatamente 1,005 × CDI no mês), então a variação é rendimento bruto,
        # e o IR é provisionado em cima dela nos dois caminhos, pela tabela regressiva
        # (aliquota_ir_do_mes). É provisão, não retenção: o CDB só paga no resgate.
        aliquota_ir, aliquota_estimada, _dias_ir = aliquota_ir_do_mes(db, ativo, month)
        if valor_inicio is None:
            rend_bruto = imposto = rend_liquido = None
        elif lancou_final:
            # Valor final DE VERDADE pra este mês (não rolado) — a variação de saldo
            # JÁ É o rendimento real, medido, sem precisar de fórmula/projeção
            # nenhuma. Só precisa ajustar pelos aportes/saques feitos no mês (via
            # Investir/Sacar): aporte soma ao saldo sem ter "rendido" proporcionalmente
            # aos dias que faltavam pro fim do mês, e saque parcial reduz o saldo sem
            # significar perda — sem esse ajuste um aporte de R$1.000 apareceria
            # inteiro como rendimento, e um saque de R$500 como prejuízo.
            rend_bruto = (valor_final - valor_inicio) - aportes_mes + saques_mes
        else:
            # Sem valor final lançado ainda: não há saldo real pra medir a diferença,
            # só o que rolou do mês anterior — a única saída é projetar pela taxa
            # contratada, e por isso ESTE valor precisa ser marcado como aproximado
            # (ver rend_aproximado, lido por rendimentoMensalDe no front).
            rend_aproximado = True
            indexador = (ativo["indexador"] or "").upper()
            if indexador == "CDI":
                taxa = (ativo["percentual"] or 0) * (month["cdi"] or 0)
            elif indexador == "IPCA":
                # "percentual" aqui é a taxa adicional AO ANO (ex: IPCA+6% a.a., como
                # o mercado cota LCA/Tesouro IPCA+) — converte pra mensal via juros
                # compostos (convenção ANBIMA/Tesouro Direto) antes de somar ao IPCA
                # do mês, que já vem mensal (ver fetch_bcb_sgs_mensal, série 433 BCB).
                taxa_extra_mensal = (1 + (ativo["percentual"] or 0)) ** (1 / 12) - 1
                # Composto, não somado: (1+IPCA)(1+taxa)−1 — é como o título de fato
                # corrige (VNA × fator da taxa). A diferença é de centavos, mas somar
                # é a fórmula errada com cara de aproximação.
                taxa = (1 + ipca_projetado(db, month)) * (1 + taxa_extra_mensal) - 1
            else:
                # Prefixado: mesma lógica, também cotado ao ano.
                taxa = (1 + (ativo["percentual"] or 0)) ** (1 / 12) - 1
            # A taxa acima é sempre a do mês INTEIRO. Se a aplicação caiu dentro deste
            # mesmo mês (comparado por ano/ordem, não só "tem data"), o dinheiro não
            # ficou os 30/31 dias inteiros rendendo — proporcionaliza pelos dias
            # corridos entre a aplicação e o fim do mês. Em qualquer mês seguinte
            # data_aplicacao já não bate mais com o mês calculado, e o fator volta a
            # ser 1 (mês inteiro), que é o comportamento de sempre.
            if ativo["data_aplicacao"]:
                try:
                    data_aplic = datetime.strptime(ativo["data_aplicacao"], "%Y-%m-%d").date()
                except ValueError:
                    data_aplic = None
                if data_aplic and data_aplic.year == month["ano"] and data_aplic.month == month["ordem"]:
                    dias_no_mes = calendar.monthrange(month["ano"], month["ordem"])[1]
                    dias_aplicados = dias_no_mes - data_aplic.day + 1
                    taxa *= dias_aplicados / dias_no_mes
            rend_bruto = valor_inicio * taxa
        if rend_bruto is not None:
            # Mês negativo (marcação a mercado no Tesouro) não gera IR — a base é o
            # ganho, e prejuízo não é ganho.
            imposto = max(rend_bruto, 0) * aliquota_ir
            rend_liquido = rend_bruto - imposto
        result.update(valor_inicio=valor_inicio, valor_final=valor_final,
                      rend_bruto=rend_bruto, imposto=imposto, rend_liquido=rend_liquido,
                      rend_aproximado=rend_aproximado,
                      aliquota_ir=aliquota_ir, aliquota_estimada=aliquota_estimada)
        result.update(cdb_equivalente(db, ativo, month))
        # "Rendeu X% do CDI": bruto medido ÷ (início × CDI do mês). Só em mês MEDIDO
        # e indexado ao CDI — no projetado a resposta seria o próprio percentual
        # contratado, e num IPCA+ a comparação não quer dizer nada. É a conferência
        # mais direta de que o CDB a 100,5% entregou 100,5%.
        cdi = month["cdi"] or 0
        if (ativo["indexador"] or "").upper() == "CDI" and not rend_aproximado \
                and rend_bruto is not None and valor_inicio and cdi > 0:
            result["pct_cdi_mes"] = rend_bruto / (valor_inicio * cdi)
        else:
            result["pct_cdi_mes"] = None
        # Sem valor final lançado, o mês vale o que abriu — o dinheiro continua
        # aplicado até você dizer o contrário. "Dizer o contrário" hoje é um ato
        # explícito (Encerrar/Vender, que grava encerrado_month_id e sai pelo
        # curto-circuito lá em cima), e não mais digitar zero: zero passou a
        # significar "ainda não preenchi", que é o que ele é em 99% dos casos —
        # inclusive nas linhas vazias que o import da planilha cria pros meses
        # futuros. Era isso que fazia a carteira inteira sumir a partir de setembro.
        result["valor_efetivo"] = valor_final if valor_final else (valor_inicio or 0)
    elif tipo == "fundo":
        # "valorizacao" (valor - valor_aplicado) é CUMULATIVA desde que a posição foi
        # aberta — valor_aplicado é o custo de aporte, só muda quando você edita à mão,
        # não "rola" mês a mês como o valor_inicio da renda fixa. Não serve como
        # rendimento DO MÊS: uma posição de 8 meses de valorização apareceria inteira
        # em qualquer mês individual. O rendimento do mês de verdade é a variação do
        # saldo (valor) líquido de IR/IOF em relação ao snapshot anterior — mesma ideia
        # do valor_inicio/valor_final da renda fixa, usando get_snapshot_anterior.
        result["valorizacao"] = base["valor"] - base["valor_aplicado"]
        result["valor_liquido"] = base["valor"] - base["ir_iof"]
        result["valor_efetivo"] = base["valor"]
        anterior = get_snapshot_anterior(db, ativo["id"], month["id"])
        result["valor_mes_anterior"] = anterior["valor"] if anterior else None
        if anterior is None and not aportes_mes:
            result["rendimento_liquido_mes"] = None
        else:
            # Mesma regra do primeiro mês da renda fixa acima: sem snapshot anterior
            # mas com aporte registrado, o fundo abriu o mês com zero.
            valor_liquido_anterior = (anterior["valor"] - anterior["ir_iof"]) if anterior else 0
            # Mesmo ajuste de aporte/saque que a renda fixa faz acima — os dois somam
            # ou tiram do saldo (e do valor_aplicado, ver investir_ativo/sacar_ativo)
            # sem serem rendimento nem prejuízo.
            result["rendimento_liquido_mes"] = result["valor_liquido"] - valor_liquido_anterior - aportes_mes + saques_mes
    elif tipo == "renda_variavel":
        investido = base["qtd"] * (ativo["preco_medio"] or 0)
        carteira = base["qtd"] * base["cotacao"]
        result["investido"] = investido
        result["carteira"] = carteira
        result["lp"] = carteira - investido
        result["rentab"] = ((carteira - investido) / investido) if investido else 0
        result["valor_efetivo"] = carteira
        # Valorização DO MÊS (não desde a compra, que é lp/rentab acima): o que a
        # carteira mudou de preço entre o fechamento anterior e este, tirando o que
        # entrou por compra e devolvendo o que saiu por venda — senão comprar 10 cotas
        # apareceria como "subiu" e vender 10 como "caiu". Mês sem cotação atualizada
        # rola a anterior e dá zero, que é o que se sabe dele. Primeiro mês sem compra
        # registrada não tem de onde medir (None).
        anterior = get_snapshot_anterior(db, ativo["id"], month["id"])
        compras_mes = soma_aportes_do_mes(db, ativo["id"], month["id"])
        vendas_mes = soma_vendas_do_mes(db, ativo["id"], month["id"])
        # "Anterior" pode ser um mês com provento e ZERO cotas (o import de relatório
        # já gravou isso) — carteira anterior 0 não é "tinha zero", é "não sei", e
        # medir a partir dele mostraria a posição inteira como alta do mês (ITSA4
        # em jan/26 apareceu como +R$ 1.857 de valorização). Só compra registrada
        # no mês autoriza partir do zero.
        carteira_anterior = (anterior["qtd"] or 0) * (anterior["cotacao"] or 0) if anterior else 0
        if not carteira_anterior and not compras_mes:
            result["valorizacao_mes"] = None
        else:
            result["valorizacao_mes"] = carteira - carteira_anterior - compras_mes + vendas_mes
        # Dividend yield dos últimos 12 meses (este incluído): proventos recebidos ÷
        # valor da posição hoje. É "sobre a carteira", não "por cota" — os proventos
        # já estão gravados em R$ totais por mês, e a divisão por qtd×cotação dá o
        # mesmo resultado enquanto a quantidade não mudou no período.
        idx = month["ano"] * 12 + month["ordem"]
        divs = db.execute(
            """SELECT COALESCE(SUM(am.dividendos),0) s FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
               WHERE am.ativo_id=? AND (mo.ano*12 + mo.ordem) BETWEEN ? AND ?""",
            (ativo["id"], idx - 11, idx),
        ).fetchone()["s"] or 0
        result["dividendos_12m"] = divs
        result["dy_12m"] = (divs / carteira) if carteira and divs else None

    result["valor_estimado"] = bool(estimado and (result.get("valor_efetivo") or 0))

    if ativo["data_vencimento"]:
        try:
            dv = datetime.strptime(ativo["data_vencimento"], "%Y-%m-%d").date()
            result["dias_vencimento"] = (dv - date.today()).days
        except ValueError:
            result["dias_vencimento"] = None
    else:
        result["dias_vencimento"] = None

    result["cadastro_incompleto"] = cadastro_incompleto(ativo, db)
    return result


def fundo_usa_cotas(db, ativo_id):
    row = db.execute("SELECT 1 FROM ativo_mensal WHERE ativo_id=? AND COALESCE(qtd_cotas,0) > 0 LIMIT 1", (ativo_id,)).fetchone()
    return row is not None


def cadastro_incompleto(ativo, db=None):
    """Sinaliza ativos legados (ou recém-migrados) sem os campos novos preenchidos,
    pra mostrar um aviso de 'revisão pendente' na Carteira em vez de forçar um backfill."""
    if not ativo["instituicao"] or not ativo["data_aplicacao"]:
        return True
    if ativo["tipo"] == "renda_fixa" and (ativo["categoria"] or "").strip().upper() == "LCI" and not ativo["data_carencia"]:
        return True
    # Fundo só precisa da cota de compra se for lançado por cota (ver o ramo de
    # qtd_cotas em upsert_ativo_mensal_db); fundo por saldo não tem o que preencher —
    # o Inter Conservador ficou "revisão pendente" por meses por um campo que não
    # tinha porta nenhuma na tela.
    if ativo["tipo"] == "fundo" and not ativo["valor_cota_compra"] and fundo_usa_cotas(db or get_db(), ativo["id"]):
        return True
    # percentual=0 nunca é uma taxa contratada de verdade (um CDB a 0% do CDI não
    # existe) — sinaliza os ativos criados automaticamente pelo import do Relatório
    # Consolidado (que não sabe a taxa contratada, só o saldo), sem precisar de uma
    # flag nova só pra isso.
    if ativo["tipo"] == "renda_fixa" and not ativo["percentual"]:
        return True
    return False


@app.route("/api/ativos/resumo")
def ativos_resumo():
    """Cada ativo + snapshot mais recente disponível (pra tela de Carteira, sem depender do mês selecionado)."""
    db = get_db()
    tipo = request.args.get("tipo")
    status = request.args.get("status")
    q = "SELECT * FROM ativos WHERE 1=1"
    params = []
    if tipo:
        q += " AND tipo=?"
        params.append(tipo)
    if status:
        q += " AND status=?"
        params.append(status)
    q += " ORDER BY ordem, nome"
    ativos = db.execute(q, params).fetchall()

    result = []
    for ativo in ativos:
        row = db.execute(
            """SELECT am.*, mo.id as m_id, mo.nome as mes_nome, mo.ano as m_ano FROM ativo_mensal am
               JOIN months mo ON mo.id = am.month_id
               WHERE am.ativo_id=? ORDER BY mo.ano DESC, mo.ordem DESC LIMIT 1""",
            (ativo["id"],),
        ).fetchone()
        if row:
            month = db.execute("SELECT * FROM months WHERE id=?", (row["m_id"],)).fetchone()
            comp = compute_ativo_mensal(db, ativo, month, row)
            comp["ultimo_mes"] = row["mes_nome"]
            comp["ultimo_ano"] = row["m_ano"]
        else:
            comp = dict(ativo)
            comp.update(valor=0, valor_aplicado=0, ir_iof=0, qtd=0, cotacao=0, dividendos=0,
                        valor_inicio=None, valor_final=0, rend_bruto=None, imposto=None, rend_liquido=None,
                        rend_aproximado=False, aliquota_ir=None, aliquota_estimada=False,
                        valorizacao=0, valor_liquido=0, investido=0, carteira=0, lp=0, rentab=0,
                        valorizacao_mes=None,
                        valor_efetivo=0, valor_estimado=False, ultimo_mes=None, ultimo_ano=None)
            if ativo["data_vencimento"]:
                try:
                    dv = datetime.strptime(ativo["data_vencimento"], "%Y-%m-%d").date()
                    comp["dias_vencimento"] = (dv - date.today()).days
                except ValueError:
                    comp["dias_vencimento"] = None
            else:
                comp["dias_vencimento"] = None
            comp["cadastro_incompleto"] = cadastro_incompleto(ativo, db)
        comp["ativo_id"] = ativo["id"]
        result.append(comp)
    return jsonify(result)


@app.route("/api/ativo_mensal", methods=["GET"])
def list_ativo_mensal():
    db = get_db()
    month_id = request.args.get("month_id", type=int)
    tipo = request.args.get("tipo")
    status = request.args.get("status", "Ativo")
    if not month_id:
        return jsonify([])
    month = db.execute("SELECT * FROM months WHERE id=?", (month_id,)).fetchone()
    q = "SELECT * FROM ativos WHERE 1=1"
    params = []
    if tipo:
        q += " AND tipo=?"
        params.append(tipo)
    # `status` NÃO entra no SQL aqui. `ativos.status` não tem noção de tempo: assim
    # que um ativo é encerrado, filtrar por ele na consulta o apagava de TODOS os
    # meses, inclusive os que ele passou inteiro com saldo — resgatar um CDB em
    # setembro o fazia sumir de janeiro a agosto junto. Nesta rota "Ativo" quer dizer
    # "tinha posição NESTE mês", e quem responde isso é o corte por mês logo abaixo.
    # (Em /api/ativos/resumo, que é por ativo e não por mês, o filtro continua no SQL.)
    q += " ORDER BY ordem, nome"
    ativos = db.execute(q, params).fetchall()

    # Um ativo aparece num mês quando as duas coisas valem: já existia (teve posição
    # neste mês ou em algum anterior) e ainda não tinha sido encerrado.
    #
    # Saldo zero NÃO esconde mais nada. A regra antiga era "sem posição no mês, some
    # do mês", e ela confundia dois casos opostos: mês que você ainda não preencheu e
    # resgate de verdade. Na prática escondia o primeiro — a partir de setembro/2026 a
    # carteira inteira desaparecia, porque o import da planilha deixou uma linha
    # zerada por ativo em cada mês futuro. Sumir virou um estado explícito
    # (encerrado_month_id, gravado por Vender/Encerrar), e é só ele que esconde agora.
    # `incluir_zerados=1` ignora os dois cortes (tela de histórico/conferência).
    incluir_zerados = request.args.get("incluir_zerados") == "1"
    mes_idx = month["ano"] * 12 + month["ordem"]

    # Primeiro mês em que cada ativo teve posição de fato. Sem isso um ativo criado em
    # agosto apareceria valendo R$ 0,00 em janeiro — agora que zero não some.
    # Ausente do dicionário = nunca teve posição: é o recém-cadastrado, que precisa
    # aparecer justamente pra você conseguir preencher o primeiro mês.
    nascimento = {
        r["ativo_id"]: r["idx"]
        for r in db.execute(
            f"""SELECT am.ativo_id, MIN(mo.ano*12 + mo.ordem) idx
                FROM ativo_mensal am JOIN months mo ON mo.id = am.month_id
                WHERE {SNAP_COM_POSICAO} GROUP BY am.ativo_id"""
        ).fetchall()
    }
    encerramento = {
        r["id"]: r["idx"]
        for r in db.execute(
            """SELECT a.id, mo.ano*12 + mo.ordem idx FROM ativos a
               JOIN months mo ON mo.id = a.encerrado_month_id
               WHERE a.encerrado_month_id IS NOT NULL"""
        ).fetchall()
    }

    result = []
    for ativo in ativos:
        am = db.execute(
            "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo["id"], month_id)
        ).fetchone()
        fim = encerramento.get(ativo["id"])
        # Sem mês de encerramento gravado (ativo legado que o backfill não conseguiu
        # datar), cai pra coluna `status` — o comportamento antigo, que some com ele
        # em todo mês. É pior, mas é o que se sabe: melhor que ressuscitá-lo.
        encerrado_aqui = (mes_idx >= fim) if fim is not None else (ativo["status"] == "Encerrado")
        if incluir_zerados:
            # Modo conferência: mostra tudo, e aí o `status` volta a valer ao pé da
            # letra (é a coluna do cadastro que se quer inspecionar).
            if status and ativo["status"] != status:
                continue
        else:
            if status == "Ativo" and encerrado_aqui:
                continue  # resgatado/vendido a partir deste mês
            if status == "Encerrado" and not encerrado_aqui:
                continue  # ainda tinha posição neste mês
            nasceu = nascimento.get(ativo["id"])
            # O snapshot próprio do mês vence a data de nascimento: um provento
            # lançado antes da primeira compra é um mês legítimo de mostrar, mesmo
            # sem posição nenhuma ainda.
            if nasceu is not None and mes_idx < nasceu and snapshot_vazio(am):
                continue  # ainda não existia neste mês
        row = compute_ativo_mensal(db, ativo, month, am)
        row["ativo_id"] = ativo["id"]
        row["month_id"] = month_id
        if row.get("aliquota_ir"):
            row["ir_proximo_degrau"] = proximo_degrau_do_mes(db, ativo, month)
        result.append(row)
    return jsonify(result)


def proximo_degrau_do_mes(db, ativo, month):
    """Quando a alíquota regressiva deste ativo cai depois do fim do mês, e pra quanto
    — {data, aliquota} ou None no piso de 15%. Mesma conta do "vale esperar?" do
    histórico (o lote que vira primeiro; a alíquota nova é a média dos lotes naquele
    dia), mas contada do último dia do mês, que é a data da alíquota provisionada.
    Só a lista do mês o pede: o Dashboard roda compute_ativo_mensal em laço e não
    precisa pagar as consultas dos lotes."""
    inicio, _ = inicio_do_ativo(db, ativo)
    if inicio is None:
        return None
    fim = date(month["ano"], month["ordem"], calendar.monthrange(month["ano"], month["ordem"])[1])
    lotes = lotes_do_ativo(db, ativo, fim) or [(inicio, 1.0)]
    viradas = [g[0] for g in (proximo_degrau_ir(d, fim) for d, _ in lotes) if g]
    if not viradas:
        return None
    return {"data": min(viradas).isoformat(), "aliquota": aliquota_dos_lotes(lotes, min(viradas))}


@app.route("/api/ativo_mensal", methods=["POST"])
def upsert_ativo_mensal():
    """Cria ou atualiza o snapshot do mês pra um ativo (upsert)."""
    data = request.get_json(force=True)
    db = get_db()
    upsert_ativo_mensal_db(db, data.get("ativo_id"), data.get("month_id"), data)
    db.commit()
    return jsonify({"ok": True})


def upsert_ativo_mensal_db(db, ativo_id, month_id, campos):
    """Mesma lógica de upsert_ativo_mensal, sem passar pelo request/jsonify — reaproveitada
    pelo import de Relatório Consolidado (app.py), que grava vários ativos numa
    chamada só. `campos` só precisa ter as chaves que você quer de fato alterar; o
    resto do snapshot existente (se houver) fica intacto. Não dá commit — quem chama
    decide quando committar (o import faz um commit só no final de tudo)."""
    existing = db.execute(
        "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id)
    ).fetchone()
    _reabrir_se_lancou_posicao(db, ativo_id, month_id, campos)
    fields_defaults = {
        "valor": 0, "valor_aplicado": 0, "ir_iof": 0, "qtd": 0, "cotacao": 0, "dividendos": 0,
        "descricao": None, "valor_inicio_manual": None, "qtd_cotas": None, "valor_cota": None,
        "valor_confirmado": None,
    }
    fields = list(fields_defaults.keys())
    # Quem grava `valor` por aqui está informando o saldo de FECHAMENTO do mês (o
    # formulário do ativo, o import de relatório). Investir/Sacar também escrevem
    # nesse campo, mas mandam valor_confirmado=0 explícito — ver a migração em
    # init_db(). O default fica aqui, e não em cada chamador, pra ninguém esquecer.
    if "valor" in campos and "valor_confirmado" not in campos:
        campos = dict(campos, valor_confirmado=1)
    # Fundo lançado POR COTA (cotas × valor da cota, como no extrato da corretora):
    # o saldo é derivado das duas, e o custo de aporte, da cota de compra do ativo.
    # Quem manda as cotas manda o saldo — um saldo digitado junto perde, senão os
    # dois divergiriam na primeira edição. As colunas existiam há muito tempo sem
    # ninguém ler; cadastro_incompleto() só cobra a cota de compra de quem usa isto.
    if (campos.get("qtd_cotas") or 0) > 0 and (campos.get("valor_cota") or 0) > 0:
        campos = dict(campos, valor=campos["qtd_cotas"] * campos["valor_cota"])
        if "valor_confirmado" not in campos:
            campos["valor_confirmado"] = 1
        ativo_fundo = db.execute("SELECT valor_cota_compra FROM ativos WHERE id=?", (ativo_id,)).fetchone()
        if ativo_fundo and (ativo_fundo["valor_cota_compra"] or 0) > 0 and not (campos.get("valor_aplicado") or 0):
            campos["valor_aplicado"] = campos["qtd_cotas"] * ativo_fundo["valor_cota_compra"]
    if existing:
        merged = dict(existing)
        for f in fields:
            if f in campos:
                merged[f] = campos[f]
        db.execute(
            """UPDATE ativo_mensal SET valor=?, valor_aplicado=?, ir_iof=?, qtd=?, cotacao=?, dividendos=?,
               descricao=?, valor_inicio_manual=?, qtd_cotas=?, valor_cota=?, valor_confirmado=? WHERE id=?""",
            (merged["valor"], merged["valor_aplicado"], merged["ir_iof"], merged["qtd"],
             merged["cotacao"], merged["dividendos"], merged["descricao"], merged["valor_inicio_manual"],
             merged["qtd_cotas"], merged["valor_cota"], merged["valor_confirmado"], existing["id"]),
        )
    else:
        vals = {f: campos.get(f, fields_defaults[f]) for f in fields}
        db.execute(
            """INSERT INTO ativo_mensal (ativo_id, month_id, valor, valor_aplicado, ir_iof, qtd, cotacao, dividendos,
               descricao, valor_inicio_manual, qtd_cotas, valor_cota, valor_confirmado)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (ativo_id, month_id, vals["valor"], vals["valor_aplicado"], vals["ir_iof"],
             vals["qtd"], vals["cotacao"], vals["dividendos"], vals["descricao"],
             vals["valor_inicio_manual"], vals["qtd_cotas"], vals["valor_cota"], vals["valor_confirmado"]),
        )


def _reabrir_se_lancou_posicao(db, ativo_id, month_id, campos):
    """Lançar posição num mês igual ou posterior ao encerramento desfaz o
    encerramento. É o caminho de volta de um "Encerrar" clicado por engano (sem
    isso o ativo sumia das telas e não havia como trazê-lo de volta pela interface),
    e é também o que faz um aporte novo num ativo antigo ressuscitá-lo — o mesmo
    comportamento que a regra antiga de "some quando zera" dava de graça."""
    ativo = db.execute("SELECT * FROM ativos WHERE id=?", (ativo_id,)).fetchone()
    if not ativo or not ativo["encerrado_month_id"]:
        return
    if not any((campos.get("valor") or 0, campos.get("qtd") or 0,
                campos.get("dividendos") or 0, campos.get("valor_inicio_manual") or 0)):
        return
    fim = db.execute("SELECT ano, ordem FROM months WHERE id=?", (ativo["encerrado_month_id"],)).fetchone()
    novo_mes = db.execute("SELECT ano, ordem FROM months WHERE id=?", (month_id,)).fetchone()
    if not fim or not novo_mes:
        return
    if novo_mes["ano"] * 12 + novo_mes["ordem"] >= fim["ano"] * 12 + fim["ordem"]:
        db.execute("UPDATE ativos SET status='Ativo', encerrado_month_id=NULL WHERE id=?", (ativo_id,))


@app.route("/api/ativo_mensal", methods=["DELETE"])
def delete_ativo_mensal():
    """Remove o lançamento de um ativo só naquele mês (não apaga o ativo em si)."""
    ativo_id = request.args.get("ativo_id", type=int)
    month_id = request.args.get("month_id", type=int)
    db = get_db()
    db.execute("DELETE FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo_id, month_id))
    db.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Dashboard aggregation
# ---------------------------------------------------------------------------
def grupo_do_ativo(ativo):
    if ativo["tipo"] == "fundo":
        return "Fundos"
    if ativo["tipo"] == "renda_variavel":
        return "Renda Variável"
    if "tesouro" in (ativo["categoria"] or "").lower():
        return "Tesouro"
    indexador = (ativo["indexador"] or "").upper()  # gêmeo de grupoOf, que também ignora caixa
    if indexador == "CDI":
        return "CDI"
    if indexador == "IPCA":
        return "IPCA"
    return "Outros"


# Dinheiro mudando de bolso, não entrando nem saindo: aporte/resgate/venda de
# ativo e estorno de cartão. Continuam gravados (é o rastro na conta corrente),
# mas ficam FORA de entradas/saídas — senão um aporte de 10 mil aparecia como
# gasto e o resgate dele como renda. A regra é por categoria pra que a pessoa
# possa marcar qualquer lançamento como transferência só trocando a categoria.
# Gêmeo em static/js/transferencias.js.
CATEGORIAS_TRANSFERENCIA = ("Investimento", "Saque de Investimento", "Resgate de Investimento",
                            "Venda de Ativo", "Estorno", "Transferência")
SQL_SEM_TRANSFERENCIA = "COALESCE(categoria,'') NOT IN (%s)" % ",".join(
    "'%s'" % c for c in CATEGORIAS_TRANSFERENCIA)


def somas_do_mes(db, month_id):
    """{tipo: soma} do mês sem cancelados nem transferências, com `cartao` já
    líquido dos estornos (estorno é dinheiro do cartão voltando, não renda), mais
    `aplicado`/`resgatado` (o que foi pra investimento e o que voltou dele)."""
    out = {t: 0.0 for t in TIPOS_LANCAMENTO}
    for r in db.execute(f"""SELECT tipo, SUM(valor) total FROM lancamentos
                            WHERE month_id=? AND cancelado=0 AND {SQL_SEM_TRANSFERENCIA} GROUP BY tipo""",
                        (month_id,)):
        out[r["tipo"]] = r["total"] or 0
    t = {r["categoria"]: r["total"] or 0 for r in db.execute(
        """SELECT categoria, SUM(valor) total FROM lancamentos WHERE month_id=? AND cancelado=0
           AND categoria IN (%s) GROUP BY categoria""" % ",".join("?" * len(CATEGORIAS_TRANSFERENCIA)),
        (month_id, *CATEGORIAS_TRANSFERENCIA))}
    out["estornos"] = t.get("Estorno", 0)
    out["cartao"] -= out["estornos"]
    out["aplicado"] = t.get("Investimento", 0)
    out["resgatado"] = t.get("Saque de Investimento", 0) + t.get("Resgate de Investimento", 0) + t.get("Venda de Ativo", 0)
    # Somas de REAL em float trazem resíduo (−0,0000001 vira "−R$ 0,00" na tela).
    return {k: round(v, 2) for k, v in out.items()}


def _parcelamentos_do_mes(db, mes_idx, parcelamentos=None):
    """Soma das parcelas de compras_vendas ativas no mês (ano*12+ordem == mes_idx) — cada compra
    parcelada conta valor_unit*qtd/parcelas enquanto o mês estiver dentro da janela
    [início, início+parcelas-1]. Compartilhado por /api/dashboard e resumo_financeiro_mes; `db`
    passa a lista já buscada quando quem chama já tem (evita reconsultar a cada mês num loop)."""
    if parcelamentos is None:
        parcelamentos = db.execute(
            """SELECT cv.valor_unit, cv.qtd, cv.parcelas, mo.ano as ano_ini, mo.ordem as ordem_ini
               FROM compras_vendas cv JOIN months mo ON mo.id = cv.month_id
               WHERE cv.tipo='compra' AND cv.parcelas > 1"""
        ).fetchall()
    total = 0.0
    for p in parcelamentos:
        inicio_idx = p["ano_ini"] * 12 + p["ordem_ini"]
        fim_idx = inicio_idx + p["parcelas"] - 1
        if inicio_idx <= mes_idx <= fim_idx:
            # valor_unit é o preço total do item (mesma convenção usada em qtd*valor_unit nas
            # outras telas de Compras) — a parcela mensal é esse total dividido pelas parcelas.
            total += (p["valor_unit"] or 0) * (p["qtd"] or 1) / p["parcelas"]
    return total


def resumo_financeiro_mes(db, m, ativos=None):
    """Entradas/saídas/saldo e patrimônio investido de UM mês — mesma soma por tipo
    que api_dashboard() faz por mês dentro do seu loop, extraída aqui pra ser
    reaproveitada pelos resumos de Telegram (quinzenal/mensal) sem duplicar a query.
    `m` é uma row de `months`; `ativos` pode vir pré-buscado (evita reconsultar)."""
    mid = m["id"]
    if ativos is None:
        ativos = db.execute("SELECT * FROM ativos").fetchall()

    somas = somas_do_mes(db, mid)

    def soma(tipo):
        return somas[tipo]

    entradas = soma("entrada")
    # Mesma definição de "saídas" de api_dashboard() — ver o comentário longo lá
    # sobre por que assinatura e parcelamento entram. Precisa ficar igual nos dois
    # lugares, senão o resumo do Telegram reporta um saldo diferente do que a home
    # mostra pro mesmo mês.
    saidas = (soma("boleto") + soma("cartao") + soma("assinatura")
              + _parcelamentos_do_mes(db, m["ano"] * 12 + m["ordem"]))

    total_investido = 0.0
    for ativo in ativos:
        am = db.execute("SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo["id"], mid)).fetchone()
        comp = compute_ativo_mensal(db, ativo, m, am)
        total_investido += comp.get("valor_efetivo") or 0

    return {"entradas": entradas, "saidas": saidas, "saldo": entradas - saidas, "total_investido": total_investido}


@app.route("/api/dashboard")
def api_dashboard():
    year = request.args.get("ano", type=int)
    db = get_db()
    if year is None:
        # Ano corrente, não MAX(ano): o ano seguinte costuma já estar semeado e vazio.
        year = datetime.now().year

    months = db.execute("SELECT * FROM months WHERE ano=? ORDER BY ordem", (year,)).fetchall()
    ativos = db.execute("SELECT * FROM ativos").fetchall()
    parcelamentos_cache = db.execute(
        """SELECT cv.valor_unit, cv.qtd, cv.parcelas, cv.categoria, mo.ano as ano_ini, mo.ordem as ordem_ini
           FROM compras_vendas cv JOIN months mo ON mo.id = cv.month_id
           WHERE cv.tipo='compra' AND cv.parcelas > 1"""
    ).fetchall()

    result = []
    for m in months:
        mid = m["id"]

        # Soma das parcelas que caem neste mês — entra em "saidas" (ver abaixo).
        mes_idx = m["ano"] * 12 + m["ordem"]
        parcelamentos_mes = _parcelamentos_do_mes(db, mes_idx, parcelamentos_cache)

        # Sem cancelados (gasto fixo "oculto" só neste mês) nem transferências — ver
        # CATEGORIAS_TRANSFERENCIA. O cartão já vem líquido dos estornos.
        somas = somas_do_mes(db, mid)

        def soma(tipo):
            return somas[tipo]

        entradas = soma("entrada")
        # Retirada pra PF (transferir_pj_pf grava "… → PF"): no CNPJ é distribuição
        # de lucro, não gasto — o Dashboard da empresa a desconta de `saidas`.
        retiradas_pf = db.execute(
            "SELECT COALESCE(SUM(valor),0) s FROM lancamentos WHERE month_id=? AND tipo='boleto' AND cancelado=0 AND descricao LIKE '% → PF'",
            (mid,)).fetchone()["s"]
        # DAS pago (_gravar_das) já é boleto e já está em `saidas`; vai à parte só
        # pro Dashboard da empresa mostrar quanto do líquido foi imposto.
        das_mei = db.execute(
            "SELECT COALESCE(SUM(valor),0) s FROM lancamentos WHERE month_id=? AND tipo='boleto' AND cancelado=0 AND descricao LIKE 'DAS MEI %'",
            (mid,)).fetchone()["s"]
        boletos = soma("boleto")
        cartao = soma("cartao")
        assinaturas = soma("assinatura")
        # Assinatura ENTRA em "saídas". A versão anterior excluía alegando que a
        # assinatura já estaria contada dentro do cartão — o que não procede neste
        # modelo: `lancamentos.tipo` é uma coluna única (entrada|boleto|cartao|
        # assinatura), então uma linha é assinatura OU cartão, nunca as duas. Não há
        # sobreposição possível pra duplicar; excluir só omitia o gasto (em Março/2026,
        # por exemplo, sumiam R$ 862,75 de assinaturas das saídas do mês).
        #
        # parcelamentos_mes também entra: a parcela é dinheiro saindo neste mês igual
        # ao resto da fatura. Ela mora em compras_vendas (não em lancamentos) só porque
        # o app guarda a compra inteira uma vez e distribui as parcelas pelos meses —
        # ficar de fora fazia a home divergir da tela do Cartão, que sempre somou
        # cartão + parcelas no "Total da fatura" (em Julho/2026: home mostrava
        # R$ 900,00 de cartão contra R$ 3.000,00 na fatura).
        saidas = boletos + cartao + assinaturas + parcelamentos_mes

        # Gasto por categoria do mês. Vive aqui, e não no cliente, porque a tela
        # do ano precisa dos 12 meses: montado no navegador seriam 24 requisições
        # (lançamentos + compras de cada mês) pra responder uma pergunta que o
        # banco responde numa consulta.
        # As três fontes de saída entram, como em `saidas`: lançamento de conta,
        # cartão e assinatura, mais a parcela do mês — que mora em compras_vendas
        # e traz categoria própria.
        por_categoria = {}
        for r in db.execute(
            """SELECT COALESCE(NULLIF(TRIM(categoria), ''), 'Sem categoria') c,
                      COALESCE(SUM(valor), 0) s
               FROM lancamentos
               WHERE month_id=? AND cancelado=0 AND tipo IN ('boleto','cartao','assinatura')
                 AND {SQL_SEM_TRANSFERENCIA}
               GROUP BY c""".format(SQL_SEM_TRANSFERENCIA=SQL_SEM_TRANSFERENCIA), (mid,)
        ).fetchall():
            por_categoria[r["c"]] = por_categoria.get(r["c"], 0) + r["s"]
        for pc in parcelamentos_cache:
            inicio_idx = pc["ano_ini"] * 12 + pc["ordem_ini"]
            if inicio_idx <= mes_idx <= inicio_idx + pc["parcelas"] - 1:
                cat = (pc["categoria"] or "").strip() or "Sem categoria"
                por_categoria[cat] = por_categoria.get(cat, 0) + (pc["valor_unit"] or 0) * (pc["qtd"] or 1) / pc["parcelas"]

        total_investido = 0.0
        rendimento = 0.0
        valorizacao = 0.0
        dividendos = 0.0
        # A renda (passiva) separada por de onde vem: juros da renda fixa, cota de
        # fundo e proventos da renda variável. Soma = `rendimento`.
        renda_por_tipo = {"renda_fixa": 0.0, "fundo": 0.0, "renda_variavel": 0.0}
        por_grupo = {}
        ativos_com_lancamento = 0
        for ativo in ativos:
            am = db.execute(
                "SELECT * FROM ativo_mensal WHERE ativo_id=? AND month_id=?", (ativo["id"], mid)
            ).fetchone()
            if am:
                ativos_com_lancamento += 1
            comp = compute_ativo_mensal(db, ativo, m, am)
            grupo = grupo_do_ativo(ativo)
            valor_grupo = comp.get("valor_efetivo") or 0
            total_investido += valor_grupo
            # Uma definição só, compartilhada com Busca, histórico e assistente —
            # ver renda_do_mes()/valorizacao_do_mes(). `rendimento` continua sendo a
            # renda (é o que a Simulação lê como taxa); a valorização vai à parte.
            renda = renda_do_mes(comp)
            rendimento += renda
            renda_por_tipo[ativo["tipo"]] = renda_por_tipo.get(ativo["tipo"], 0) + renda
            valorizacao += valorizacao_do_mes(comp)
            if ativo["tipo"] == "renda_variavel":
                dividendos += comp.get("dividendos") or 0
            por_grupo[grupo] = por_grupo.get(grupo, 0) + valor_grupo

        result.append({
            "month_id": mid,
            "mes": m["nome"],
            "ano": m["ano"],
            "ordem": m["ordem"],
            "entradas": entradas,
            "boletos": boletos,
            "cartao": cartao,
            "assinaturas": assinaturas,
            "saidas": saidas,
            "retiradas_pf": retiradas_pf,
            "das_mei": das_mei,
            "saldo": entradas - saidas,
            "pct_gasto": (saidas / entradas) if entradas else 0,
            "total_investido": total_investido,
            "rendimento": rendimento,
            "valorizacao": valorizacao,
            "dividendos": dividendos,
            "renda_por_tipo": {k: round(v, 2) for k, v in renda_por_tipo.items()},
            "por_grupo": por_grupo,
            "por_categoria": por_categoria,
            "ativos_com_lancamento": ativos_com_lancamento,
            "parcelamentos_mes": parcelamentos_mes,
            # Transferências (fora de entradas/saídas): dinheiro que foi pra
            # investimento, o que voltou dele, e estornos já abatidos do cartão.
            "aplicado": somas["aplicado"],
            "resgatado": somas["resgatado"],
            "estornos": somas["estornos"],
        })

    return jsonify({"ano": year, "meses": result})


def obter_ip_local():
    """IP da máquina na rede local, pra mostrar no console — não manda nada de
    verdade pro 8.8.8.8, só usa o connect() do UDP pra descobrir qual interface/IP
    o sistema usaria pra alcançar a internet (truque padrão, sem depender de libs)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


@app.errorhandler(Exception)
def erro_nao_tratado(e):
    """Com debug=False (proposital, ver comentário no app.run() abaixo), o Flask
    engole qualquer exceção não tratada numa rota e devolve um 500 genérico sem
    registrar nada em lugar nenhum — sem isso, uma falha fora dos try/except já
    existentes (ex: PDF import, integrações externas) some sem deixar rastro."""
    from werkzeug.exceptions import HTTPException
    if isinstance(e, HTTPException):
        return e
    logger.exception("Erro não tratado em %s %s", request.method, request.path)
    return jsonify({"ok": False, "error": "erro interno — ver logs (Config → Logs)"}), 500


# ---------------------------------------------------------------------------
# Diagnóstico — o log vira um arquivo que dá pra mandar por WhatsApp
# ---------------------------------------------------------------------------
# Existe por causa de quem usa o APK longe daqui: "deu um erro" não é
# reproduzível, e sem cabo não há `adb logcat`. Isto transforma o relato em
# arquivo.
#
# A REGRA DE PRIVACIDADE, e ela é o motivo de haver uma lista em vez de um dump:
# quem baixa isto é uma pessoa mandando um arquivo do PRÓPRIO app de dinheiro pra
# outra. Valor, descrição de lançamento e credencial não entram. Das chaves de
# `config` sai só "preenchido"/"vazio" pras que são segredo, e o valor só das que
# são preferência (tema, canais). Lista de INCLUSÃO invertida: o default é
# esconder, e uma chave nova de token nasce escondida sem ninguém lembrar dela —
# mesmo raciocínio da allowlist do build.gradle do APK.
CONFIG_SO_PRESENCA = (
    "brapi_token", "telegram_bot_token", "telegram_chat_id", "openrouter_api_key",
    "auth_usuario", "auth_senha_hash", "secret_key", "cron_token", PIN_HASH,
)

# Contagem de linhas por tabela: diz muito ("0 lançamentos" explica metade dos
# relatos) e não revela nada — é número, não conteúdo.
TABELAS_CONTAGEM = ("months", "lancamentos", "ativos", "ativo_mensal",
                    "compras_vendas", "equipamentos", "cambio")


@app.route("/api/diagnostico")
def baixar_diagnostico():
    """Cabeçalho de contexto + as últimas linhas do log, como .txt anexado.

    Anexo (Content-Disposition) e não texto na tela: dentro do APK é o
    DownloadListener do MainActivity que atende, com o cookie da sessão junto —
    o mesmo caminho já usado pelo backup e pelo CSV. Ler na tela seria pedir pra
    pessoa selecionar e copiar 200 linhas com o dedo."""
    db = get_db()
    agora = datetime.now()
    versao, _ = assets_versao_e_lista()

    linhas = [
        "=== DIAGNÓSTICO — Muquirana ===",
        f"gerado em      : {agora.strftime('%Y-%m-%d %H:%M:%S')}",
        f"versão estáticos: {versao}",
        f"python         : {sys.version.split()[0]} em {sys.platform}",
        # O User-Agent já traz modelo do aparelho e versão do Android sem que a
        # tela precise mandar nada — dentro do APK ele vem da WebView.
        f"user-agent     : {request.headers.get('User-Agent', '?')}",
        f"tela (cliente) : {request.args.get('tela', '?')}",
        # Sem isto, um relato feito durante uma demonstração manda contagens e
        # configuração de um banco que não é o do problema.
        f"modo demo      : {'LIGADO (dados falsos)' if demo_ligado() else 'desligado'}",
        "",
        "--- configuração (valores de segredo NUNCA aparecem) ---",
    ]
    for row in db.execute("SELECT chave, valor FROM config ORDER BY chave"):
        if row["chave"] in CONFIG_SO_PRESENCA:
            linhas.append(f"{row['chave']:<24}: {'preenchido' if row['valor'] else 'vazio'}")
        else:
            linhas.append(f"{row['chave']:<24}: {row['valor']}")

    linhas += ["", "--- volume de dados (só contagem) ---"]
    for tabela in TABELAS_CONTAGEM:
        try:
            n = db.execute(f"SELECT COUNT(*) n FROM {tabela}").fetchone()["n"]
        except sqlite3.Error as e:
            n = f"erro: {e}"
        linhas.append(f"{tabela:<24}: {n}")

    linhas += ["", f"--- últimas linhas de {os.path.basename(LOG_PATH)} ---"]
    if os.path.exists(LOG_PATH):
        with open(LOG_PATH, "r", encoding="utf-8", errors="replace") as f:
            linhas += [l.rstrip("\n") for l in f.readlines()[-500:]]
    else:
        linhas.append("(ainda não há nada logado)")

    nome = f"diagnostico-{agora.strftime('%Y%m%d-%H%M%S')}.txt"
    resp = Response("\n".join(linhas) + "\n", mimetype="text/plain")
    resp.headers["Content-Disposition"] = f"attachment; filename={nome}"
    return resp


@app.route("/api/logs/cliente", methods=["POST"])
def log_do_cliente():
    """Erro de JavaScript vindo da tela, gravado no MESMO app.log do servidor.

    É a peça que faz o diagnóstico valer alguma coisa: a maioria das falhas deste
    app é de front (uma view que quebra ao renderizar), e dessas o servidor não
    ficava sabendo NADA — o log saía limpo e parecia que não tinha acontecido
    nada.

    Fica atrás do login como qualquer outra rota, de propósito: uma rota de
    escrita sem autenticação é um jeito de encher o disco de alguém. O preço é
    que erro na própria tela de login não é capturado — e é um preço justo.

    Todo campo é truncado aqui, e não só no cliente: o cliente é quem está
    quebrado, e é justamente dele que se espera um valor absurdo."""
    d = request.get_json(silent=True) or {}
    corta = lambda chave, n: str(d.get(chave, ""))[:n].replace("\n", " | ")
    logger.error(
        "CLIENTE [%s] rota=%s: %s (%s:%s:%s) pilha: %s",
        corta("tipo", 20), corta("rota", 120), corta("mensagem", 500),
        corta("origem", 200), corta("linha", 10), corta("coluna", 10),
        corta("pilha", 2000),
    )
    return jsonify({"ok": True})


@app.route("/api/logs")
def ver_logs():
    """Últimas linhas do log — pra dar pra investigar um problema sem precisar de
    acesso SSH/terminal ao servidor (ex: pedir pro usuário copiar daqui e colar
    na conversa). ?linhas=N controla quantas (padrão 200, teto 2000)."""
    try:
        linhas = min(int(request.args.get("linhas", 200)), 2000)
    except ValueError:
        linhas = 200
    if not os.path.exists(LOG_PATH):
        return Response("(ainda não há nada logado)", mimetype="text/plain")
    with open(LOG_PATH, "r", encoding="utf-8", errors="replace") as f:
        todas = f.readlines()
    return Response("".join(todas[-linhas:]), mimetype="text/plain")


if __name__ == "__main__":
    init_db()
    print("Muquirana rodando em http://localhost:5002")
    # 0.0.0.0: acessível por qualquer dispositivo na sua rede local (celular, outro
    # computador, etc.), não só nesta máquina. Isso só é seguro porque a app agora
    # exige login (usuário/senha) — sem autenticação, qualquer um na mesma rede Wi-Fi
    # veria seu salário/investimentos/gastos sem senha nenhuma. Continua sendo o
    # servidor de desenvolvimento do Flask (não veio pra uso público na internet;
    # limite isso à sua rede doméstica, ex: não fure o NAT do roteador pra ele).
    ip_local = obter_ip_local()
    if ip_local:
        print(f"Acesse de outro dispositivo na mesma rede em: http://{ip_local}:5002")
    app.run(host="0.0.0.0", port=5002, debug=False)
