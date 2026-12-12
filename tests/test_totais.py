"""Totais do mês: a mesma conta de "saídas" em todo lugar que a mostra."""
from datetime import date

import app as A


def _lanc(client, month_id, tipo, valor, **extra):
    r = client.post("/api/lancamentos", json={"month_id": month_id, "tipo": tipo, "valor": valor,
                                              "descricao": extra.pop("descricao", tipo), **extra})
    assert r.status_code == 200, r.get_data(as_text=True)


def test_telegram_e_dashboard_somam_as_mesmas_saidas(client, db, meses):
    m = meses[date.today().month]
    _lanc(client, m["id"], "entrada", 5000)
    _lanc(client, m["id"], "boleto", 1000)
    _lanc(client, m["id"], "cartao", 200)
    r = client.post("/api/compras_vendas", json={"month_id": m["id"], "tipo": "compra", "item": "TV",
                                                 "qtd": 1, "valor_unit": 1200, "parcelas": 10})
    assert r.status_code == 200
    dash = next(x for x in client.get(f"/api/dashboard?ano={m['ano']}").get_json()["meses"]
                if x["month_id"] == m["id"])
    assert round(dash["saidas"], 2) == 1320.0  # 1000 + 200 + parcela de 120
    with A.app.app_context():
        texto = A.ferr_saldo_do_mes(A.get_db(), {})
    assert "1.320,00" in texto and "3.680,00" in texto


def test_dashboard_sem_ano_usa_o_corrente(client):
    assert client.get("/api/dashboard").get_json()["ano"] == date.today().year


def test_ipca_12m_sem_doze_meses_fechados_nao_inventa_acumulado(client):
    with A.app.app_context():
        db = A.get_db()
        fechados = sum(1 for r in db.execute("SELECT ano, ordem FROM months") if A.mes_fechado(r["ano"], r["ordem"]))
        if fechados < 12:
            assert A.ipca_12m(db) is None


def test_aporte_e_estorno_nao_contam_como_entrada_ou_saida(client, db, meses):
    m = meses[date.today().month]
    _lanc(client, m["id"], "entrada", 5000, categoria="Salário")
    _lanc(client, m["id"], "cartao", 300, categoria="Compras")
    _lanc(client, m["id"], "entrada", 100, categoria="Estorno")        # devolução do cartão
    _lanc(client, m["id"], "boleto", 2000, categoria="Investimento")   # aporte
    _lanc(client, m["id"], "entrada", 800, categoria="Resgate de Investimento")
    dash = next(x for x in client.get(f"/api/dashboard?ano={m['ano']}").get_json()["meses"]
                if x["month_id"] == m["id"])
    assert dash["entradas"] == 5000
    assert dash["cartao"] == 200 and dash["saidas"] == 200
    assert dash["aplicado"] == 2000 and dash["resgatado"] == 800 and dash["estornos"] == 100
    assert "Investimento" not in dash["por_categoria"]


def test_parcelada_digitada_a_mao_nao_duplica_no_import(client, db, meses):
    m = meses[date.today().month]
    client.post("/api/compras_vendas", json={"month_id": m["id"], "tipo": "compra", "item": "Celular novo",
                                             "qtd": 1, "valor_unit": 1200, "parcelas": 10})
    t = {"descricao": "LOJA X PARCELA 01 DE 10", "valor": 120.0, "parcela_total": 10,
         "data": date(m["ano"], m["ordem"], 5)}
    with A.app.app_context():
        importados, duplicados = A.inserir_compras_parceladas_importadas([t], A.get_db())
    assert (importados, duplicados) == (0, 1)
    assert db.execute("SELECT COUNT(*) FROM compras_vendas").fetchone()[0] == 1


def test_juntar_duplicata_mantem_nome_e_herda_dados_da_fatura(client, db, meses):
    m = meses[date.today().month]
    nova = lambda **kw: client.post("/api/compras_vendas", json={"month_id": m["id"], "tipo": "compra", "qtd": 1,
                                                                 "valor_unit": 3799, "parcelas": 10, **kw}).get_json()["id"]
    mao = nova(item="PS5 - VIVO")
    fatura = nova(item="VIVO LJ SP")
    db.execute("UPDATE compras_vendas SET item_original='VIVO LJ SP', data_compra='2026-06-23', final_cartao='2593' WHERE id=?",
               (fatura,))
    db.commit()
    grupos = client.get("/api/cartao/duplicatas").get_json()
    assert sorted(i["id"] for i in grupos[0]) == sorted([mao, fatura])
    r = client.post("/api/cartao/duplicatas/juntar", json={"fonte": "compra", "manter": mao, "apagar": [fatura]})
    assert r.get_json()["ok"]
    row = db.execute("SELECT * FROM compras_vendas").fetchall()
    assert len(row) == 1
    assert (row[0]["item"], row[0]["item_original"], row[0]["data_compra"], row[0]["final_cartao"]) == \
        ("PS5 - VIVO", "VIVO LJ SP", "2026-06-23", "2593")
    assert client.get("/api/cartao/duplicatas").get_json() == []


def test_abrir_o_app_leva_assinatura_mensal_pro_mes_corrente_uma_vez(client, db, meses):
    hoje = date.today()
    if hoje.month == 1:
        return  # o mês anterior é de outro ano, que init_db não semeia
    ant, atual = meses[hoje.month - 1], meses[hoje.month]
    client.post("/api/lancamentos", json={"month_id": ant["id"], "tipo": "assinatura", "descricao": "Adobe",
                                          "valor": 99, "periodicidade": "mensal"})
    client.get("/")
    client.get("/")
    linhas = db.execute("SELECT valor FROM lancamentos WHERE month_id=? AND descricao='Adobe'", (atual["id"],)).fetchall()
    assert [r["valor"] for r in linhas] == [99]


def test_custo_fixo_pj_rateia_anual_e_ignora_retirada(client, meses):
    hoje = date.today()
    if hoje.month < 3:
        return
    atual, ant, ant2 = meses[hoje.month], meses[hoje.month - 1], meses[hoje.month - 2]
    lanc = lambda m, **kw: client.post("/api/lancamentos", json={"month_id": m["id"], **kw})
    lanc(atual, tipo="assinatura", descricao="Adobe", valor=99, periodicidade="mensal")
    lanc(ant, tipo="assinatura", descricao="Cloudflare", valor=120, periodicidade="anual")
    lanc(atual, tipo="boleto", descricao="Contador", valor=189)
    lanc(ant2, tipo="boleto", descricao="Internet antiga", valor=50)  # parou de aparecer
    lanc(atual, tipo="boleto", descricao="Pró-labore → PF", valor=3000)
    lanc(ant, tipo="boleto", descricao="DAS MEI 10/2026", valor=81.05, pontual=1, encerrado_apos=1)
    lanc(ant, tipo="entrada", descricao="NF 1", valor=5000)
    lanc(ant2, tipo="entrada", descricao="NF 2", valor=3000)
    r = client.get(f"/api/pj/custo_fixo?month_id={atual['id']}").get_json()
    assert r["total_assinaturas"] == 109.0          # 99 + 120/12
    assert [c["descricao"] for c in r["contas"]] == ["Contador"]
    assert r["das"]["por_mes"] == 81.05
    assert r["total"] == round(109 + 189 + 81.05, 2)
    assert r["faturamento_medio"] == 4000.0 and r["meses_media"] == 2
    assert r["sobra"] == round(4000 - r["total"], 2)
