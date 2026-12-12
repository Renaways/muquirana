"""Assinaturas inteligentes: a cobrança da fatura ocupa o lugar da previsão (sem
contar duas vezes), preço novo espera aprovação, recorrência vira sugestão, pausar
tira da conta sem apagar."""
import io
from datetime import date

import pytest

import app as A

HOJE = date.today()


def _csv(*linhas):
    cab = '"Data","Lançamento","Categoria","Tipo","Valor"'
    return "\n".join((cab, *linhas)).encode("utf-8-sig")


def _subir(client, *linhas):
    r = client.post("/api/import/extrato", content_type="multipart/form-data",
                    data={"file": (io.BytesIO(_csv(*linhas)), "fatura.csv"), "tipo": "cartao"}).get_json()
    assert r["ok"], r
    return r


def _netflix(db):
    return [dict(r) for r in db.execute(
        "SELECT * FROM lancamentos WHERE lower(descricao) LIKE '%netflix%' ORDER BY id")]


def _mes(meses, delta=0):
    return meses[HOJE.month + delta]


def _assinatura(client, meses, valor=39.90):
    r = client.post("/api/lancamentos", json={"month_id": _mes(meses)["id"], "tipo": "assinatura",
                    "descricao": "Netflix", "categoria": "Streaming", "valor": valor,
                    "periodicidade": "mensal", "dia_vencimento": 5})
    assert r.status_code in (200, 201)


def test_cobranca_concilia_com_previsao_e_preco_espera_aprovacao(client, db, meses):
    _assinatura(client, meses)
    _subir(client, f'"05/{HOJE.month:02d}/{HOJE.year}","NETFLIX.COM SAO PAULO","SERVIÇOS","Compra à vista","R$ 44,90"')
    linhas = _netflix(db)
    assert len(linhas) == 1, "a cobrança tomou o lugar da previsão, não somou"
    l = linhas[0]
    assert (l["descricao"], l["valor"], l["banco"], l["valor_recorrente"]) == ("Netflix", 44.90, "Inter", 39.90)

    rev = client.get("/api/assinaturas/revisao").get_json()
    [p] = rev["precos"]
    assert (p["anterior"], p["novo"], p["diferenca"]) == (39.90, 44.90, 5.0)
    assert round(p["pct"], 4) == 0.1253

    client.post("/api/assinaturas/revisao/acao", json={"chave": p["chave"], "acao": "confirmar"})
    assert _netflix(db)[0]["valor_recorrente"] is None
    assert client.get("/api/assinaturas/revisao").get_json()["precos"] == []


def test_ignorar_preco_mantem_valor_antigo_adiante(client, db, meses):
    if HOJE.month == 12:
        pytest.skip("precisa do mês seguinte semeado")
    _assinatura(client, meses)
    _subir(client, f'"05/{HOJE.month:02d}/{HOJE.year}","NETFLIX.COM","SERVIÇOS","Compra à vista","R$ 44,90"')
    [p] = client.get("/api/assinaturas/revisao").get_json()["precos"]
    client.post("/api/assinaturas/revisao/acao", json={"chave": p["chave"], "acao": "ignorar", "anterior": 39.90})
    client.post("/api/lancamentos/gerar_fixos_do_mes", json={"month_id": _mes(meses, 1)["id"]})
    seguinte = [l for l in _netflix(db) if l["month_id"] == _mes(meses, 1)["id"]]
    assert [l["valor"] for l in seguinte] == [39.90]


def test_reimportar_nao_duplica_cobranca_conciliada(client, db, meses):
    _assinatura(client, meses, valor=44.90)
    linha = f'"05/{HOJE.month:02d}/{HOJE.year}","NETFLIX.COM","SERVIÇOS","Compra à vista","R$ 44,90"'
    _subir(client, linha)
    r = _subir(client, linha)
    assert (r["importados"], r["duplicados"]) == (0, 1)
    assert len(_netflix(db)) == 1


def test_recorrencia_no_cartao_vira_sugestao(client, db, meses):
    if HOJE.month < 3:
        pytest.skip("precisa de 3 meses passados no ano semeado")
    _subir(client, *(f'"10/{HOJE.month + d:02d}/{HOJE.year}","PG *SMARTFIT ACADEMIA","SAÚDE","Compra à vista","R$ 119,90"'
                     for d in (-2, -1, 0)))
    [n] = client.get("/api/assinaturas/revisao").get_json()["novas"]
    assert n["periodicidade"] == "mensal" and len(n["ids"]) == 3
    client.post("/api/assinaturas/revisao/acao",
                json={"chave": n["chave"], "acao": "confirmar", "ids": n["ids"], "nome": "Smart Fit"})
    tipos = {r["tipo"] for r in db.execute("SELECT tipo FROM lancamentos WHERE descricao='Smart Fit'")}
    assert tipos == {"assinatura"}
    assert client.get("/api/assinaturas/revisao").get_json()["novas"] == []
    # O nome aprendido vale pra próxima fatura.
    assert A.normalizar_estabelecimento("PG *SMARTFIT ACADEMIA") in {
        r["padrao"] for r in db.execute("SELECT padrao FROM estabelecimento_alias")}


def test_compra_isolada_nao_e_assinatura(client, meses):
    _subir(client, f'"05/{HOJE.month:02d}/{HOJE.year}","NETFLIX.COM GIFT","SERVIÇOS","Compra à vista","R$ 100,00"')
    assert client.get("/api/assinaturas/revisao").get_json()["novas"] == []


def test_pausar_tira_da_conta_e_reativar_devolve(client, db, meses):
    _assinatura(client, meses)
    lid = _netflix(db)[0]["id"]
    client.post("/api/assinaturas/estado", json={"lancamento_id": lid, "estado": "pausada"})
    assert _netflix(db)[0]["cancelado"] == 1
    client.post("/api/assinaturas/estado", json={"lancamento_id": lid, "estado": "ativa"})
    assert _netflix(db)[0]["cancelado"] == 0
    assert db.execute("SELECT COUNT(*) FROM assinatura_estado").fetchone()[0] == 0


def test_normalizacao_de_estabelecimento():
    assert A.normalizar_estabelecimento("NETFLIX.COM SAO PAULO") == "netflix"
    assert A.normalizar_estabelecimento("MP* MERCADOLIVRE") == "mercadolivre"
    assert A.mesmo_estabelecimento("Netflix", "NETFLIX BRASIL")
    assert not A.mesmo_estabelecimento("Tim", "Otimo Restaurante")
