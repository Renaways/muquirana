"""compute_ativo_mensal() e o que gira em volta dela: IR regressivo, bruto/líquido,
rolagem de saldo, aporte/saque, renda × valorização, DY, gross-up, apuração de RV.
Todo caso passa pela API (como o front) e lê o resultado por /api/ativo_mensal."""
import calendar
from datetime import date, timedelta

import pytest

import app as A

ANO = date.today().year


def _d(ano, mes, dia=1):
    return date(ano, mes, dia).isoformat()


def _fim(mes):
    return date(ANO, mes, calendar.monthrange(ANO, mes)[1])


# ---------------------------------------------------------------- tabela de IR

def test_aliquota_regressiva_degraus():
    assert A.aliquota_ir_regressiva(0) == 0.225
    assert A.aliquota_ir_regressiva(180) == 0.225
    assert A.aliquota_ir_regressiva(181) == 0.20
    assert A.aliquota_ir_regressiva(360) == 0.20
    assert A.aliquota_ir_regressiva(361) == 0.175
    assert A.aliquota_ir_regressiva(720) == 0.175
    assert A.aliquota_ir_regressiva(721) == 0.15
    assert A.aliquota_ir_regressiva(5000) == 0.15


def test_isencao_por_categoria_ou_nome():
    assert A.ativo_isento_ir({"categoria": "LCI", "nome": "x"})
    assert A.ativo_isento_ir({"categoria": "CDB", "nome": "LCA IPCA 360 DIAS 4"})  # cadastro errado, nome salva
    assert not A.ativo_isento_ir({"categoria": "CDB", "nome": "CDB LCAX"})  # palavra inteira, não substring
    assert not A.ativo_isento_ir({"categoria": "Tesouro", "nome": "Tesouro IPCA+ 2029"})


# ---------------------------------------------------------------- renda fixa

def test_mes_medido_bruto_ir_liquido_e_pct_cdi(api, meses):
    m1, m2 = meses[1], meses[2]
    api.taxas(m2["id"], cdi=0.01)
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.lancar(a, m2["id"], valor=10100)
    r = api.linha(a, m2["id"])
    assert r["valor_inicio"] == 10000 and r["valor_final"] == 10100
    assert r["rend_bruto"] == pytest.approx(100)
    assert r["aliquota_ir"] == 0.225 and r["aliquota_estimada"] is False
    assert r["imposto"] == pytest.approx(22.5)
    assert r["rend_liquido"] == pytest.approx(77.5)
    assert r["rend_aproximado"] is False
    assert r["pct_cdi_mes"] == pytest.approx(1.0)  # rendeu 100% do CDI


def test_mes_projetado_rola_saldo_e_marca_aproximado(api, meses):
    m1, m2, m3 = meses[1], meses[2], meses[3]
    api.taxas(m3["id"], cdi=0.01)
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.1, data_aplicacao=_d(ANO, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.lancar(a, m2["id"], valor=10100)
    r = api.linha(a, m3["id"])  # nada lançado em março
    assert r["valor_efetivo"] == 10100 and r["valor_estimado"] is True
    assert r["rend_aproximado"] is True
    assert r["rend_bruto"] == pytest.approx(10100 * 1.1 * 0.01)
    assert r["rend_liquido"] == pytest.approx(r["rend_bruto"] * (1 - 0.225))
    assert r["pct_cdi_mes"] is None  # projetado não "rendeu" nada ainda


def test_linha_vazia_nao_corta_a_corrente(api, meses):
    """Linha existente e zerada (como o import da planilha cria) é pulada, não lida."""
    m1, m2, m3 = meses[1], meses[2], meses[3]
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0)
    api.lancar(a, m1["id"], valor=5000)
    api.lancar(a, m2["id"], valor=0)
    assert api.linha(a, m2["id"])["valor_efetivo"] == 5000
    assert api.linha(a, m3["id"])["valor_efetivo"] == 5000


def test_isento_sem_ir_e_com_cdb_equivalente(api, meses):
    m1, m2 = meses[1], meses[2]
    a = api.ativo(nome="LCI", categoria="LCI", indexador="CDI", percentual=0.9,
                  data_aplicacao=_d(ANO, 1), data_vencimento=_d(ANO + 1, 1))  # prazo 365d -> 17,5%
    api.lancar(a, m1["id"], valor=10000)
    api.lancar(a, m2["id"], valor=10090)
    r = api.linha(a, m2["id"])
    assert r["imposto"] == 0 and r["aliquota_ir"] == 0
    assert r["rend_liquido"] == pytest.approx(90)
    assert r["cdb_equivalente_aliquota"] == 0.175
    assert r["cdb_equivalente"] == pytest.approx(0.9 / (1 - 0.175))


def test_aliquota_acompanha_o_prazo_mes_a_mes(api, meses):
    """Aplicado em 1º/jan: até 180 dias 22,5%; a partir do 181º 20%."""
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 1))
    api.lancar(a, meses[1]["id"], valor=1000)
    for ordem in range(2, 13):
        api.taxas(meses[ordem]["id"], cdi=0.01)
        dias = (_fim(ordem) - date(ANO, 1, 1)).days
        assert api.linha(a, meses[ordem]["id"])["aliquota_ir"] == A.aliquota_ir_regressiva(dias)


def test_sem_data_de_aplicacao_estima_pelo_primeiro_mes(api, meses):
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0)
    api.lancar(a, meses[3]["id"], valor=1000)
    api.taxas(meses[4]["id"], cdi=0.01)
    r = api.linha(a, meses[4]["id"])
    assert r["aliquota_estimada"] is True
    assert r["aliquota_ir"] == 0.225  # 1º/mar -> 30/abr: 60 dias


def test_ipca_mais_taxa_e_composto(api, meses, monkeypatch):
    m1, m2 = meses[1], meses[2]
    monkeypatch.setattr(A, "ipca_projetado", lambda db, month: 0.005)
    a = api.ativo(nome="LCA", categoria="LCA", indexador="IPCA", percentual=0.06, data_aplicacao=_d(ANO, 1))
    api.lancar(a, m1["id"], valor=10000)
    r = api.linha(a, m2["id"])
    esperado = 10000 * ((1.005) * (1.06 ** (1 / 12)) - 1)
    assert r["rend_bruto"] == pytest.approx(esperado)


def test_ipca_projetado_usa_o_mes_anterior(db, meses, api):
    """Corretora corrige o mês m pelo IPCA de m−1 (defasado): o mês corrente usa o
    IPCA do mês passado, e um mês fechado usa o do mês anterior a ele."""
    hoje = date.today()
    if hoje.month < 3:
        pytest.skip("precisa de dois meses fechados no ano corrente")
    ant, ant2 = meses[hoje.month - 1], meses[hoje.month - 2]
    api.taxas(ant["id"], ipca=0.004)
    api.taxas(ant2["id"], ipca=0.009)
    assert A.ipca_projetado(db, meses[hoje.month]) == pytest.approx(0.004)
    assert A.ipca_projetado(db, ant) == pytest.approx(0.009)


# ---------------------------------------------------------------- movimentos

def test_aporte_nao_fecha_o_mes_e_e_descontado_do_rendimento(api, meses, db):
    m1, m2 = meses[1], meses[2]
    api.taxas(m2["id"], cdi=0.01)
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.investir(a, m2["id"], valor=1000)
    r = api.linha(a, m2["id"])
    assert r["valor_efetivo"] == 11000 and r["valor_estimado"] is True  # derivado, não conferido
    assert r["rend_aproximado"] is True and r["aportes_mes"] == 1000
    api.lancar(a, m2["id"], valor=11050)  # fechamento informado
    r = api.linha(a, m2["id"])
    assert r["rend_aproximado"] is False
    assert r["rend_bruto"] == pytest.approx(50)  # (11050 − 10000) − 1000


def test_saida_do_aporte_nao_vira_boleto_mensal(api, meses, db):
    # Dezembro não tem mês seguinte semeado: aí o aporte vai em novembro e gera dezembro.
    ordem = min(date.today().month, 11)
    origem, alvo = meses[ordem]["id"], meses[ordem + 1]["id"]
    a = api.ativo(nome="Caixinha", categoria="CDB")
    api.investir(a, origem, valor=900, lancar_saida=True)
    api._ok(api.c.post("/api/lancamentos", json={"month_id": origem, "tipo": "boleto", "descricao": "Luz", "valor": 100}))
    api._ok(api.c.post("/api/lancamentos/gerar_fixos_do_mes", json={"month_id": alvo}))
    nomes = {l["descricao"] for l in api._ok(api.c.get(f"/api/lancamentos?month_id={alvo}"))}
    assert "Luz" in nomes and "Caixinha" not in nomes


def test_saque_parcial_nao_vira_prejuizo(api, meses):
    m1, m2 = meses[1], meses[2]
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.sacar(a, m2["id"], valor=500)
    api.lancar(a, m2["id"], valor=9600)
    r = api.linha(a, m2["id"])
    assert r["rend_bruto"] == pytest.approx(100)  # (9600 − 10000) + 500


def test_primeiro_mes_com_aporte_abre_com_zero(api, meses):
    m = meses[5]
    a = api.ativo(nome="CDB novo", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 5))
    api.investir(a, m["id"], valor=5000)
    api.lancar(a, m["id"], valor=5010)
    r = api.linha(a, m["id"])
    assert r["valor_inicio"] == 0
    assert r["rend_bruto"] == pytest.approx(10)


def test_resgate_total_zera_dali_em_diante_e_preserva_antes(api, meses, db):
    m1, m2, m3 = meses[1], meses[2], meses[3]
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0)
    api.lancar(a, m1["id"], valor=10000)
    api.lancar(a, m2["id"], valor=10100)
    api.resgatar(a, m3["id"], valor=10150)
    assert api.linha(a, m2["id"])["valor_efetivo"] == 10100
    assert api.linha(a, m3["id"]) is None  # some da lista do mês
    ativo = db.execute("SELECT * FROM ativos WHERE id=?", (a,)).fetchone()
    z = A.compute_ativo_mensal(db, ativo, m3, None)  # a função em si devolve zerado
    assert z["encerrado"] is True and z["valor_efetivo"] == 0 and z["rend_liquido"] is None


# ---------------------------------------------------------------- fundo

def test_fundo_rendimento_liquido_e_aporte_retroativo(api, meses, db):
    m1, m2 = meses[1], meses[2]
    a = api.ativo(tipo="fundo", nome="Fundo", categoria="Fundo")
    api.lancar(a, m1["id"], valor=7000, valor_aplicado=6500, ir_iof=50)
    api.lancar(a, m2["id"], valor=7470, valor_aplicado=6500, ir_iof=50)
    # aporte de 400 que JÁ está no saldo de fevereiro: só a movimentação + o custo
    r = api.investir(a, m2["id"], valor=400, saldo_ja_inclui=True)
    linha = api.linha(a, m2["id"])
    assert linha["valor"] == 7470  # saldo intocado
    assert linha["valor_aplicado"] == pytest.approx(6900)  # custo subiu
    assert linha["rendimento_liquido_mes"] == pytest.approx((7470 - 50) - (7000 - 50) - 400)
    aporte_id = db.execute("SELECT id FROM ativo_aportes WHERE ativo_id=?", (a,)).fetchone()["id"]
    api.excluir_aporte(a, aporte_id)
    linha = api.linha(a, m2["id"])
    assert linha["valor"] == 7470 and linha["valor_aplicado"] == pytest.approx(6500)


def test_fundo_por_cota_deriva_saldo_e_custo(api, meses):
    a = api.ativo(tipo="fundo", nome="Fundo", categoria="Fundo", valor_cota_compra=6.5)
    api.lancar(a, meses[1]["id"], qtd_cotas=1000, valor_cota=7.9, valor=123)  # o 123 perde
    r = api.linha(a, meses[1]["id"])
    assert r["valor"] == pytest.approx(7900) and r["valor_aplicado"] == pytest.approx(6500)
    assert r["valorizacao"] == pytest.approx(1400)


def test_fundo_por_saldo_nao_cobra_cota_de_compra(api, meses):
    """cadastro_incompleto só pede valor_cota_compra de quem lança por cota."""
    a = api.ativo(tipo="fundo", nome="Fundo", categoria="Fundo", instituicao="Inter", data_aplicacao=_d(ANO, 1))
    api.lancar(a, meses[1]["id"], valor=7000, valor_aplicado=6500)
    assert api.linha(a, meses[1]["id"])["cadastro_incompleto"] is False
    b = api.ativo(tipo="fundo", nome="Fundo por cota", categoria="Fundo", instituicao="Inter", data_aplicacao=_d(ANO, 1))
    api.lancar(b, meses[1]["id"], qtd_cotas=100, valor_cota=10)
    assert api.linha(b, meses[1]["id"])["cadastro_incompleto"] is True


# ---------------------------------------------------------------- renda variável

def test_rv_preco_medio_com_custos_venda_e_valorizacao_do_mes(api, meses, db):
    m1, m2 = meses[1], meses[2]
    a = api.ativo(tipo="renda_variavel", nome="ITSA4", ticker="ITSA4", tipo_rv="Ação", preco_medio=8.0)
    api.lancar(a, m1["id"], qtd=100, cotacao=10.0, dividendos=12)
    r = api.investir(a, m2["id"], qtd=100, preco=12.0, custos=10)
    pm = db.execute("SELECT preco_medio FROM ativos WHERE id=?", (a,)).fetchone()["preco_medio"]
    assert pm == pytest.approx((100 * 8 + 100 * 12 + 10) / 200)
    api.lancar(a, m2["id"], cotacao=11.0)
    r = api.linha(a, m2["id"])
    assert r["qtd"] == 200 and r["carteira"] == pytest.approx(2200)
    # carteira 2200 − anterior 1000 − compra 1210 = −10 (a corretagem)
    assert r["valorizacao_mes"] == pytest.approx(-10)
    assert r["dividendos_12m"] == pytest.approx(12)
    assert r["dy_12m"] == pytest.approx(12 / 2200)
    v = api.vender(a, m2["id"], qtd=50, preco_venda=13.0, custos=5, data_venda=_d(ANO, 2, 10))
    assert v["lucro"] == pytest.approx((13 - pm) * 50 - 5)
    assert v["isento_venda"] is True and v["ir_venda"] == 0  # ações, R$ 650 no mês


def test_rv_venda_total_zera_e_valorizacao_fica_none(api, meses):
    m1, m2 = meses[1], meses[2]
    a = api.ativo(tipo="renda_variavel", nome="FII", ticker="XPTO11", tipo_rv="FII", preco_medio=100.0)
    api.lancar(a, m1["id"], qtd=10, cotacao=110.0)
    v = api.vender(a, m2["id"], qtd=10, preco_venda=120.0, data_venda=_d(ANO, 2, 5))
    assert v["lucro"] == pytest.approx(200) and v["ir_venda"] == pytest.approx(40)  # FII 20%, sem isenção
    assert api.linha(a, m2["id"]) is None
    h = api.historico(a)
    venda = next(m for m in h["movimentacoes"] if m["tipo"] == "venda")
    assert venda["lucro"] == pytest.approx(200) and venda["preco_medio"] == 100


def test_apuracao_rv_compensa_prejuizo_e_regra_dos_10_reais(api, meses):
    m1, m2, m3 = meses[1], meses[2], meses[3]
    fii = api.ativo(tipo="renda_variavel", nome="FII", ticker="AAAA11", tipo_rv="FII", preco_medio=100.0)
    api.lancar(fii, m1["id"], qtd=20, cotacao=100.0)
    api.vender(fii, m2["id"], qtd=10, preco_venda=97.0, data_venda=_d(ANO, 2, 5))   # −30
    api.vender(fii, m3["id"], qtd=10, preco_venda=110.0, data_venda=_d(ANO, 3, 5))  # +100
    ap = api.apuracao(ANO)
    fev, mar = ap["meses"]
    assert fev["cestas"]["fii"]["resultado"] == pytest.approx(-30)
    assert fev["cestas"]["fii"]["prejuizo_a_compensar"] == pytest.approx(30)
    assert fev["darf"] == 0
    c = mar["cestas"]["fii"]
    assert c["compensado"] == pytest.approx(30) and c["base"] == pytest.approx(70)
    assert c["ir"] == pytest.approx(14)
    assert mar["darf"] == pytest.approx(14)
    assert mar["vencimento"] == A.ultimo_dia_util(ANO, 4).isoformat()


def test_apuracao_darf_abaixo_de_10_acumula(api, meses):
    m1, m2 = meses[1], meses[2]
    fii = api.ativo(tipo="renda_variavel", nome="FII", ticker="BBBB11", tipo_rv="FII", preco_medio=100.0)
    api.lancar(fii, m1["id"], qtd=10, cotacao=100.0)
    api.vender(fii, m2["id"], qtd=1, preco_venda=140.0, data_venda=_d(ANO, 2, 5))  # lucro 40 -> IR 8
    ap = api.apuracao(ANO)
    fev = ap["meses"][0]
    assert fev["darf"] == 0 and fev["darf_adiado"] == pytest.approx(8)
    assert ap["darf_pendente"] == pytest.approx(8)


# ---------------------------------------------------------------- agregados

def test_dashboard_renda_e_valorizacao_batem_com_a_lista(api, meses):
    m1, m2 = meses[1], meses[2]
    api.taxas(m2["id"], cdi=0.01)
    cdb = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO, 1))
    api.lancar(cdb, m1["id"], valor=10000)
    api.lancar(cdb, m2["id"], valor=10100)
    rv = api.ativo(tipo="renda_variavel", nome="FII", ticker="CCCC11", tipo_rv="FII", preco_medio=9.0)
    api.lancar(rv, m1["id"], qtd=100, cotacao=10.0)
    api.lancar(rv, m2["id"], qtd=100, cotacao=9.5, dividendos=8)
    fev = next(m for m in api.dashboard(ANO)["meses"] if m["month_id"] == m2["id"])
    assert fev["rendimento"] == pytest.approx(77.5 + 8)   # renda: juros líquidos + proventos
    assert fev["valorizacao"] == pytest.approx(-50)      # preço: 950 − 1000
    assert fev["total_investido"] == pytest.approx(10100 + 950)
    linhas = api._ok(api.c.get(f"/api/ativo_mensal?month_id={m2['id']}"))
    assert sum(A.renda_do_mes(r) for r in linhas) == pytest.approx(fev["rendimento"])
    assert sum(A.valorizacao_do_mes(r) for r in linhas) == pytest.approx(fev["valorizacao"])


def test_ir_acumulado_e_proximo_degrau(api, meses):
    m1, m2 = meses[1], meses[2]
    api.taxas(m2["id"], cdi=0.01)
    inicio = date.today() - timedelta(days=300)  # hoje: 20%; cai pra 17,5% no 361º dia
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=inicio.isoformat())
    api.lancar(a, m1["id"], valor=10000)
    api.lancar(a, m2["id"], valor=10100)
    ir = api.historico(a)["ir"]
    assert ir["aliquota_hoje"] == 0.20
    assert ir["rend_bruto_acumulado"] >= 100  # fev medido + meses seguintes projetados até hoje
    assert ir["ir_hoje"] == pytest.approx(ir["rend_bruto_acumulado"] * 0.20)
    assert ir["proximo_degrau"]["aliquota"] == 0.175
    assert ir["proximo_degrau"]["data"] == (inicio + timedelta(days=361)).isoformat()
    assert ir["proximo_degrau"]["economia"] == pytest.approx(ir["rend_bruto_acumulado"] * 0.025)


# ---------------------------------------------------------------- auditoria fiscal (dez/2026)

def test_ir_por_lote_pondera_aporte_recente(api, meses):
    """CDB de 3 anos (15%) + aporte do mesmo valor neste mês (22,5%) = média 18,75%."""
    m1, m2 = meses[1], meses[2]
    a = api.ativo(nome="CDB velho", categoria="CDB", indexador="CDI", percentual=1.0,
                  data_aplicacao=_d(ANO - 3, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.investir(a, m2["id"], valor=10000, data=_d(ANO, 2, 10))
    assert api.linha(a, m1["id"])["aliquota_ir"] == 0.15
    assert api.linha(a, m2["id"])["aliquota_ir"] == pytest.approx(0.1875)


def test_ir_por_lote_saque_consome_o_lote_mais_antigo(api, meses):
    m1, m2, m3 = meses[1], meses[2], meses[3]
    a = api.ativo(nome="CDB", categoria="CDB", indexador="CDI", percentual=1.0, data_aplicacao=_d(ANO - 3, 1))
    api.lancar(a, m1["id"], valor=10000)
    api.investir(a, m2["id"], valor=10000, data=_d(ANO, 2, 10))
    api.sacar(a, m3["id"], valor=10000, data=_d(ANO, 3, 10))  # sai o lote de 15%
    assert api.linha(a, m3["id"])["aliquota_ir"] == 0.225


def test_isencao_20k_pelo_valor_bruto(api, meses):
    """Vendas de 20.050 com R$ 100 de custos: o líquido (19.950) cabia na isenção, o bruto não."""
    m1, m2 = meses[1], meses[2]
    a = api.ativo(tipo="renda_variavel", nome="Ação", ticker="XXXX3", tipo_rv="Ação", preco_medio=10.0)
    api.lancar(a, m1["id"], qtd=1000, cotacao=20.0)
    v = api.vender(a, m2["id"], qtd=1000, preco_venda=20.05, custos=100, data_venda=_d(ANO, 2, 5))
    assert v["isento_venda"] is False and v["ir_venda"] > 0
    fev = api.apuracao(ANO)["meses"][0]
    assert fev["cestas"]["comum"]["isento_acoes"] is False


def test_dedo_duro_abatido_do_darf(api, meses):
    m1, m2 = meses[1], meses[2]
    fii = api.ativo(tipo="renda_variavel", nome="FII", ticker="DDDD11", tipo_rv="FII", preco_medio=100.0)
    api.lancar(fii, m1["id"], qtd=1000, cotacao=100.0)
    api.vender(fii, m2["id"], qtd=1000, preco_venda=110.0, data_venda=_d(ANO, 2, 5))  # vendas 110k, lucro 10k
    fev = api.apuracao(ANO)["meses"][0]
    assert fev["irrf_retido"] == pytest.approx(5.5)
    assert fev["darf"] == pytest.approx(2000 - 5.5)
