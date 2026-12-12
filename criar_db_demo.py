#!/usr/bin/env python3
"""
Gera um banco de DEMONSTRAÇÃO — dois anos de dados inventados, nenhum real.

    python3 criar_db_demo.py                    # -> data/financeiro-demo.db
    python3 criar_db_demo.py /caminho/demo.db   # -> onde você quiser

Na maior parte das vezes não é preciso rodar isto à mão: Configurações →
Demonstração liga o modo demo direto na tela, e ele chama povoar() daqui mesmo (um
gerador só, não dois). Este script continua servindo pra gerar o arquivo avulso —
pra inspecionar, ou pra carregar em Configurações → Backup → "Restaurar de um
arquivo". O restore preserva usuário e senha DESTA instalação (ver Data safety no
CLAUDE.md), então a demo entra sem trocar seu login — e é por isso que este script
não grava credencial nenhuma no arquivo.

Três decisões que valem ser lidas antes de mexer:

1. **Ele nunca escreve no banco de verdade.** `data/financeiro.db` é o histórico
   financeiro inteiro e o único backup dele é manual; um caminho de saída que
   aponte pra lá é RECUSADO, não sobrescrito. Por segurança o trabalho acontece
   num diretório temporário e o arquivo só é copiado pro destino no fim.

2. **Os dados entram pela API do próprio app** (`test_client`), não por INSERT
   escrito à mão. Colunas nascem e mudam de significado (`lancamentos` tem 19
   delas hoje, e a diferença entre `pontual`, `encerrado_apos` e `cancelado` não
   está no nome); um gerador que monta SQL por fora vira uma segunda
   implementação das regras do app, e a que fica pra trás é sempre esta. Pelo
   mesmo motivo o esquema vem de `init_db()`, e não de um CREATE TABLE copiado.

3. **É determinístico** (semente fixa) **mas ancorado em HOJE.** Rodar duas vezes
   no mesmo dia dá o mesmo arquivo; rodar amanhã move as datas de vencimento
   junto. As duas coisas são de propósito: a demo precisa ter algo vencendo nos
   próximos dias, senão o sino, o alerta do Telegram e a notificação do sistema
   aparecem vazios justamente na hora de mostrar o app.
"""
import os
import random
import shutil
import sys
import tempfile
from datetime import date, timedelta

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SAIDA_PADRAO = os.path.join(BASE_DIR, "data", "financeiro-demo.db")
SEMENTE = 20260828

HOJE = date.today()
ANO = HOJE.year
ANO_ANTERIOR = ANO - 1


def ancorar_em_hoje():
    """Recalcula as datas base. Rodando como script isto acontece sozinho no import,
    mas o app.py também chama povoar() (Configurações → Demonstração) e lá o módulo
    fica em memória enquanto o servidor viver — sem reancorar, a demo gerada daqui a
    uma semana ainda estaria presa no dia em que o servidor subiu, que é exatamente
    o que o item 3 do cabeçalho diz que não pode acontecer."""
    global HOJE, ANO, ANO_ANTERIOR
    HOJE = date.today()
    ANO = HOJE.year
    ANO_ANTERIOR = ANO - 1


# ---------------------------------------------------------------------------
# O conteúdo. Nomes escolhidos pra baterem com as marcas de brand-icons.js — é o
# que faz a demo mostrar os logos em vez de uma coluna de iniciais cinzas.
# ---------------------------------------------------------------------------
ENTRADAS = [
    ("Salário", "Salário", 8400, 0.0),
    ("Vale alimentação", "Salário", 950, 0.0),
]
ENTRADAS_EVENTUAIS = [
    ("Freelance — landing page", "Job Extra", 1800),
    ("Venda de monitor usado", "Venda", 620),
    ("Cashback Nubank", "Cashback", 74),
    ("Restituição do IR", "Estorno", 1240),
]

BOLETOS = [
    # descrição, categoria, valor, dia de vencimento, forma
    ("Aluguel", "Moradia", 2150, 5, "Pix"),
    ("Condomínio", "Moradia", 640, 10, "Boleto"),
    ("Enel — energia", "Moradia", 189, 12, "Boleto"),
    ("Sabesp — água", "Moradia", 78, 15, "Boleto"),
    ("Vivo Fibra 500MB", "Internet", 119, 20, "Boleto"),
    ("TIM Controle", "Internet", 59, 22, "Pix"),
    ("Unimed", "Saúde", 412, 8, "Boleto"),
]

ASSINATURAS = [
    ("Netflix", "Streaming", 44.90),
    ("Spotify Família", "Streaming", 34.90),
    ("YouTube Premium", "Youtube", 24.90),
    ("Amazon Prime", "Prime", 19.90),
    ("Globoplay", "Streaming", 22.90),
    ("iCloud+ 200GB", "Google", 10.90),
    ("Google One", "Google", 9.99),
    ("Xbox Game Pass", "Gamepass", 44.99),
    ("Adobe Creative Cloud", "Adobe", 129.00),
    ("Microsoft 365", "Software", 36.00),
    ("Duolingo Super", "Software", 39.90),
]

CARTAO = [
    ("iFood", "Alimentação", 38, 120, "Nubank"),
    ("Uber", "Transporte", 14, 55, "Nubank"),
    ("Mercado Livre", "Compras", 60, 380, "Itaú"),
    ("Shopee", "Compras", 25, 140, "Itaú"),
    ("Posto Ipiranga", "Gasolina", 90, 260, "Itaú"),
    ("Drogasil", "Saúde", 22, 130, "Nubank"),
    ("Pão de Açúcar", "Alimentação", 120, 420, "Inter"),
    ("Assaí Atacadista", "Alimentação", 180, 560, "Inter"),
    ("Amazon", "Compras", 45, 300, "Nubank"),
    ("Steam", "Jogos", 30, 190, "Nubank"),
    ("Magazine Luiza", "Compras", 80, 450, "Itaú"),
    ("Centauro", "Compras", 90, 320, "Itaú"),
    ("Estacionamento Estapar", "Estacionamento", 18, 42, "Nubank"),
    ("Smart Fit", "Saúde", 99, 99, "Inter"),
]

ATIVOS = [
    # renda fixa — o `percentual` do CDI é fração de multiplicação (1.10 = 110% do CDI)
    dict(tipo="renda_fixa", nome="CDB Banco Inter 110% CDI", categoria="CDB", indexador="CDI",
         percentual=1.10, instituicao="Banco Inter", inicial=12000, aporte=400),
    dict(tipo="renda_fixa", nome="CDB Nubank 102% CDI", categoria="CDB", indexador="CDI",
         percentual=1.02, instituicao="Nubank", inicial=6500, aporte=250),
    dict(tipo="renda_fixa", nome="LCI Itaú 95% CDI", categoria="LCI", indexador="CDI",
         percentual=0.95, instituicao="Itaú", inicial=9000, aporte=0,
         vence_em_dias=9),   # isenta de IR — e vence logo, pra o sino ter o que mostrar
    dict(tipo="renda_fixa", nome="Tesouro IPCA+ 2029", categoria="Tesouro IPCA+", indexador="IPCA",
         percentual=0.0612, instituicao="Tesouro Direto", inicial=15000, aporte=300),
    # fundos
    dict(tipo="fundo", nome="XP Macro FIC FIM", categoria="Fundo", instituicao="XP Investimentos",
         inicial=8000, aporte=200, tipo_fundo="Multimercado"),
    dict(tipo="fundo", nome="BTG Renda Fixa Crédito", categoria="Fundo", instituicao="BTG Pactual",
         inicial=5000, aporte=150, tipo_fundo="Renda Fixa"),
    # renda variável
    dict(tipo="renda_variavel", nome="PETR4", ticker="PETR4", categoria="Ação", tipo_rv="Ações",
         qtd=200, preco_medio=34.20, cotacao=38.60, dividendo=0.62),
    dict(tipo="renda_variavel", nome="ITUB4", ticker="ITUB4", categoria="Ação", tipo_rv="Ações",
         qtd=300, preco_medio=29.80, cotacao=33.15, dividendo=0.21),
    dict(tipo="renda_variavel", nome="BBAS3", ticker="BBAS3", categoria="Ação", tipo_rv="Ações",
         qtd=150, preco_medio=25.40, cotacao=27.90, dividendo=0.44),
    dict(tipo="renda_variavel", nome="MXRF11", ticker="MXRF11", categoria="FII", tipo_rv="FIIs",
         qtd=400, preco_medio=10.15, cotacao=10.42, dividendo=0.10),
    dict(tipo="renda_variavel", nome="HGLG11", ticker="HGLG11", categoria="FII", tipo_rv="FIIs",
         qtd=60, preco_medio=158.00, cotacao=164.30, dividendo=1.15),
    dict(tipo="renda_variavel", nome="BOVA11", ticker="BOVA11", categoria="ETF", tipo_rv="ETFs",
         qtd=50, preco_medio=118.00, cotacao=127.40, dividendo=0.0),
]

COMPRAS = [
    ("compra", "Monitor 27\" 144Hz", "Eletrônicos", 1, 1899.00, 6, "Comprado"),
    ("compra", "Cadeira de escritório", "Casa", 1, 1240.00, 10, "Comprado"),
    ("compra", "SSD 2TB NVMe", "Computador", 1, 749.00, 3, "Comprado"),
    ("compra", "Air Fryer", "Casa", 1, 429.00, 1, "Pendente"),
    ("venda", "Placa de vídeo RTX 3060", "Eletrônicos", 1, 1150.00, 1, "Pendente"),
]

EQUIPAMENTOS = [
    ("Notebooks", "MacBook Air M2", 1, 8900.00, "Trabalho"),
    ("Dispositivos Móveis", "Galaxy S23 Ultra", 1, 5400.00, ""),
    ("PC Desktop / Setup", "Monitor LG 27\" 144Hz", 2, 1899.00, ""),
    ("PC Desktop / Setup", "Teclado mecânico", 1, 480.00, ""),
    ("Peças PC", "SSD 2TB NVMe", 1, 749.00, ""),
    ("VideoGame", "PlayStation 5", 1, 3999.00, ""),
    ("Casa", "Smart TV 55\"", 1, 2790.00, ""),
]

CAMBIO = [("USD", "Dólar americano", 5.42), ("EUR", "Euro", 5.88), ("GBP", "Libra esterlina", 6.94)]


def _mes_indice(m):
    return m["ano"] * 12 + m["ordem"]


def _valor(rnd, base, variacao=0.06):
    """Ruído pequeno em volta de um valor típico — uma conta de luz que dá exatamente
    R$ 189,00 em 24 meses seguidos entrega que os dados são falsos antes de qualquer
    outra coisa na tela."""
    return round(base * (1 + rnd.uniform(-variacao, variacao)), 2)


def povoar(cliente, aplicacao):
    rnd = random.Random(SEMENTE)
    # Os dois boletos que ficam em aberto no mês corrente mesmo quando a data de
    # hoje já passou de todos os vencimentos (ver o uso, no laço de boletos).
    EM_ABERTO = {dia for _, _, _, dia, _ in BOLETOS[-2:]}

    # ---- meses -------------------------------------------------------------
    cliente.post("/api/months", json={"ano": ANO_ANTERIOR})
    cliente.post("/api/months", json={"ano": ANO})
    meses = [m for m in cliente.get("/api/months").get_json() if m["ano"] in (ANO_ANTERIOR, ANO)]
    meses.sort(key=_mes_indice)
    idx_hoje = ANO * 12 + HOJE.month
    # Só até o mês corrente. Os meses à frente já existem (o app semeia 12 de cada
    # ano) e ficam vazios de propósito: preenchê-los seria inventar futuro, e o
    # Dashboard passaria a mostrar "gastei" num mês que não aconteceu.
    passados = [m for m in meses if _mes_indice(m) <= idx_hoje]

    # CDI e IPCA são frações MENSAIS (0,0093 = 0,93% no mês) — é o que
    # compute_ativo_mensal multiplica pelo percentual do ativo.
    for m in meses:
        cliente.put(f"/api/months/{m['id']}", json={
            "cdi": round(rnd.uniform(0.0082, 0.0104), 5),
            "ipca": round(rnd.uniform(0.0012, 0.0058), 5),
            "imposto": 0.235,
        })

    # ---- lançamentos -------------------------------------------------------
    for m in passados:
        mid = m["id"]
        ultimo_dia = 28   # todo mês tem, e nenhum vencimento cai fora do próprio mês

        for desc, cat, base, _ in ENTRADAS:
            cliente.post("/api/lancamentos", json={
                "month_id": mid, "tipo": "entrada", "descricao": desc,
                "categoria": cat, "valor": _valor(rnd, base, 0.02),
            })
        if rnd.random() < 0.45:
            desc, cat, base = rnd.choice(ENTRADAS_EVENTUAIS)
            cliente.post("/api/lancamentos", json={
                "month_id": mid, "tipo": "entrada", "descricao": desc,
                "categoria": cat, "valor": _valor(rnd, base, 0.25),
            })

        for desc, cat, base, dia, forma in BOLETOS:
            cliente.post("/api/lancamentos", json={
                "month_id": mid, "tipo": "boleto", "descricao": desc, "categoria": cat,
                "valor": _valor(rnd, base, 0.09), "dia_vencimento": min(dia, ultimo_dia),
                "forma_pagamento": forma, "periodicidade": "mensal",
                # Conta de mês passado nasce paga. No mês corrente fica em aberto o
                # que ainda não venceu — e, se hoje for fim do mês (quando já venceu
                # tudo), as duas últimas ficam em aberto assim mesmo: uma demo cuja
                # tela de Pagamentos abre vazia esconde justamente a tela.
                "pago": 0 if _mes_indice(m) == idx_hoje and (dia >= HOJE.day or dia in EM_ABERTO) else 1,
            })

        for desc, cat, valor in ASSINATURAS:
            cliente.post("/api/lancamentos", json={
                "month_id": mid, "tipo": "assinatura", "descricao": desc,
                "categoria": cat, "valor": valor, "periodicidade": "mensal",
                "dia_vencimento": rnd.randint(2, 26),
            })

        for desc, cat, minimo, maximo, banco in CARTAO:
            for _ in range(rnd.randint(1, 3)):
                cliente.post("/api/lancamentos", json={
                    "month_id": mid, "tipo": "cartao", "descricao": desc, "categoria": cat,
                    "valor": round(rnd.uniform(minimo, maximo), 2), "banco": banco,
                })

    # Uma conta vencendo DEPOIS DE AMANHÃ e uma já atrasada, no mês corrente: é o
    # que dá conteúdo pro sino, pro alerta de Telegram e pra notificação do
    # sistema — os três ficariam vazios numa demo onde tudo está pago.
    mes_atual = passados[-1]
    por_ano_mes = {(m["ano"], m["ordem"]): m for m in meses}
    for desc, cat, valor, delta in [
        ("IPVA — 3ª parcela", "Impostos", 486.20, 2),
        ("Seguro do carro", "Seguro", 312.40, -3),
    ]:
        # O vencimento de um boleto é sempre dentro do mês do próprio lançamento
        # (ver buscar_lancamentos_vencendo), então "daqui a 2 dias" na virada do mês
        # é uma linha no mês SEGUINTE — não o dia 33 deste. Contar em data e só
        # depois procurar o mês é o que faz a demo funcionar em qualquer dia.
        alvo = HOJE + timedelta(days=delta)
        mes = por_ano_mes.get((alvo.year, alvo.month))
        if not mes:
            continue
        cliente.post("/api/lancamentos", json={
            "month_id": mes["id"], "tipo": "boleto", "descricao": desc,
            "categoria": cat, "valor": valor, "dia_vencimento": alvo.day,
            "forma_pagamento": "Boleto", "pago": 0, "pontual": 1, "encerrado_apos": 1,
        })

    # ---- carteira ----------------------------------------------------------
    for ordem, spec in enumerate(ATIVOS):
        corpo = {k: v for k, v in spec.items()
                 if k in ("tipo", "nome", "categoria", "indexador", "percentual", "ticker",
                          "tipo_rv", "preco_medio", "instituicao", "tipo_fundo")}
        corpo["ordem"] = ordem
        corpo["status"] = "Ativo"
        if "vence_em_dias" in spec:
            corpo["data_vencimento"] = (HOJE + timedelta(days=spec["vence_em_dias"])).isoformat()
        if spec["tipo"] != "renda_variavel":
            corpo["data_aplicacao"] = date(ANO_ANTERIOR, 1, 15).isoformat()
        ativo_id = cliente.post("/api/ativos", json=corpo).get_json()["id"]

        saldo = spec.get("inicial", 0)
        for m in passados:
            if spec["tipo"] == "renda_variavel":
                # A cotação caminha até o valor "de hoje" em vez de saltar: o gráfico
                # de histórico é a tela onde a demo mais aparece.
                fracao = passados.index(m) / max(1, len(passados) - 1)
                cotacao = round(spec["preco_medio"] + (spec["cotacao"] - spec["preco_medio"]) * fracao
                                * rnd.uniform(0.9, 1.1), 2)
                cliente.post("/api/ativo_mensal", json={
                    "ativo_id": ativo_id, "month_id": m["id"], "qtd": spec["qtd"],
                    "cotacao": cotacao, "valor": round(spec["qtd"] * cotacao, 2),
                    "dividendos": round(spec["qtd"] * spec["dividendo"], 2) if spec["dividendo"] else 0,
                })
            else:
                rendimento = saldo * rnd.uniform(0.006, 0.011)
                saldo = round(saldo + rendimento + spec.get("aporte", 0), 2)
                snapshot = {"ativo_id": ativo_id, "month_id": m["id"], "valor": saldo,
                            "valor_aplicado": spec.get("aporte", 0)}
                if spec["tipo"] == "fundo":
                    snapshot["valor_cota"] = round(1.0 + passados.index(m) * 0.011, 6)
                cliente.post("/api/ativo_mensal", json=snapshot)

    # ---- compras, equipamentos, câmbio -------------------------------------
    for tipo, item, cat, qtd, unit, parcelas, status in COMPRAS:
        # Espalha as compras pelos últimos meses pra que as parcelas ainda ativas
        # apareçam na fatura do mês corrente (é o que a tela de Cartão soma).
        mes = passados[-rnd.randint(1, min(8, len(passados)))]
        cliente.post("/api/compras_vendas", json={
            "tipo": tipo, "item": item, "categoria": cat, "qtd": qtd, "valor_unit": unit,
            "parcelas": parcelas, "status": status, "prioridade": "Média", "month_id": mes["id"],
        })

    for cat, item, qtd, unit, obs in EQUIPAMENTOS:
        cliente.post("/api/equipamentos", json={
            "categoria": cat, "item": item, "qtd": qtd, "valor_unit": unit, "obs": obs,
        })

    # `cambio` já nasce semeada pelo init_db() (sigla é UNIQUE), então aqui é
    # atualizar o que existe e criar só o que falta.
    existentes = {c["sigla"]: c["id"] for c in cliente.get("/api/cambio").get_json()}
    for sigla, nome, valor in CAMBIO:
        corpo = {"sigla": sigla, "nome": nome, "valor_brl": valor}
        if sigla in existentes:
            cliente.put(f"/api/cambio/{existentes[sigla]}", json=corpo)
        else:
            cliente.post("/api/cambio", json=corpo)

    # A demo abre no Dashboard, não na tela de boas-vindas: quem restaura um banco
    # de demonstração quer ver o app cheio, não configurá-lo.
    db = aplicacao.get_db()
    db.execute("INSERT OR REPLACE INTO config (chave, valor) VALUES (?, '1')",
               (aplicacao.ONBOARDING_CONCLUIDO,))
    db.commit()


def gerar(destino):
    destino = os.path.abspath(destino)
    real = os.path.abspath(os.path.join(BASE_DIR, "data", "financeiro.db"))
    if destino == real:
        sys.exit("Recusado: esse é o banco de VERDADE. Escolha outro caminho de saída.")

    # O app inteiro (esquema, migrações, rotas) num diretório temporário: nada
    # toca data/ até a cópia final, e um erro no meio não deixa arquivo pela metade.
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["CF_DATA_DIR"] = tmp
        sys.path.insert(0, BASE_DIR)
        import app as aplicacao

        aplicacao.init_db()
        aplicacao.app.testing = True     # pula o login: aqui não há navegador nenhum
        with aplicacao.app.test_client() as cliente, aplicacao.app.app_context():
            povoar(cliente, aplicacao)

        os.makedirs(os.path.dirname(destino), exist_ok=True)
        shutil.copy2(aplicacao.DB_PATH, destino)
    return destino


if __name__ == "__main__":
    caminho = gerar(sys.argv[1] if len(sys.argv) > 1 else SAIDA_PADRAO)
    tamanho = os.path.getsize(caminho) / 1024
    print(f"Banco de demonstração criado: {caminho} ({tamanho:.0f} KB)")
    print("Carregue em Configurações → Backup → Restaurar de um arquivo.")
