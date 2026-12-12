"""CSV da fatura do Inter: BOM no cabeçalho e compra com valor sem sinal."""
import io
from datetime import date

import app as A


def _csv(*linhas):
    cab = '"Data","Lançamento","Categoria","Tipo","Valor"'
    return "\n".join((cab, *linhas)).encode("utf-8-sig")


def _subir(client, conteudo):
    return client.post("/api/import/extrato", content_type="multipart/form-data",
                       data={"file": (io.BytesIO(conteudo), "fatura.csv"), "tipo": "cartao"}).get_json()


def _linhas():
    with A.app.app_context():
        return [dict(l) for l in A.get_db().execute(
            "SELECT tipo, descricao, valor, banco, data_compra FROM lancamentos WHERE banco='Inter' ORDER BY id")]


def test_compra_sem_sinal_e_gasto_nao_entrada(client, db):
    ano = date.today().year
    r = _subir(client, _csv(f'"03/11/{ano}","IOF INTERNACIONAL","OUTROS","Compra à vista","R$ 3,85"',
                            f'"02/11/{ano}","CLOUDFLARE     SAN FRANCISCO CA","COMPRAS","Compra à vista","R$ 1.063,58"'))
    assert r["ok"] and r["importados"] == 2
    assert _linhas() == [
        {"tipo": "cartao", "descricao": "IOF INTERNACIONAL", "valor": 3.85, "banco": "Inter", "data_compra": f"{ano}-11-03"},
        {"tipo": "cartao", "descricao": "CLOUDFLARE SAN FRANCISCO CA", "valor": 1063.58, "banco": "Inter", "data_compra": f"{ano}-11-02"},
    ]


def test_reimportar_nao_duplica(client, db):
    conteudo = _csv(f'"03/11/{date.today().year}","IOF INTERNACIONAL","OUTROS","Compra à vista","R$ 3,85"')
    _subir(client, conteudo)
    r = _subir(client, conteudo)
    assert (r["importados"], r["duplicados"]) == (0, 1)


def test_pagamento_some_estorno_vira_entrada_parcela_vira_compra(client, db):
    ano = date.today().year
    _subir(client, _csv(f'"05/11/{ano}","PAGAMENTO ON LINE","OUTROS","Pagamento","-R$ 500,00"',
                        f'"06/11/{ano}","LOJA X","COMPRAS","Compra à vista","-R$ 20,00"',
                        f'"07/11/{ano}","LOJA Y","COMPRAS","Parcela 2/10","R$ 100,00"'))
    assert [(l["tipo"], l["descricao"]) for l in _linhas()] == [("entrada", "LOJA X")]
    with A.app.app_context():
        c = A.get_db().execute("SELECT item, parcelas FROM compras_vendas WHERE item LIKE 'LOJA Y%'").fetchone()
    assert c["parcelas"] == 10


def test_csv_generico_com_bom_mantem_o_sinal_de_extrato(client, db):
    ano = date.today().year
    conteudo = f"Data;Descrição;Valor\n05/11/{ano};Salário;1000,00\n06/11/{ano};Mercado;-50,00\n"
    assert A.parse_csv_fatura_inter(conteudo) is None
    assert _subir(client, conteudo.encode("utf-8-sig"))["importados"] == 2
    with A.app.app_context():
        linhas = A.get_db().execute("SELECT tipo, descricao FROM lancamentos WHERE descricao IN ('Salário', 'Mercado') ORDER BY id").fetchall()
    assert [(l["tipo"], l["descricao"]) for l in linhas] == [("entrada", "Salário"), ("cartao", "Mercado")]
