"""Final do cartão lido da fatura e gravado na importação."""
from datetime import date

import app as A

NUBANK = """FATURA 06 AGO 2026 EMISSÃO E ENVIO 30 JUL 2026
09 JUL •••• 4867 Adobe *Adobe R$ 99,00
16 JUL •••• 6910 Dm *Spotify R$ 23,90
20 JUL Recarga de celular R$ 15,00
"""


def test_nubank_le_o_final_de_cada_compra():
    t = A.parse_fatura_pdf_transacoes_nubank(NUBANK)
    assert [(x["descricao"], x["final_cartao"], x["valor"]) for x in t] == [
        ("Adobe *Adobe", "4867", -99.0), ("Dm *Spotify", "6910", -23.9), ("Recarga de celular", None, -15.0)]


class _Pagina:
    def __init__(self, linhas):
        self.linhas = linhas

    def extract_words(self, **_):
        return [{"text": w, "top": i * 10, "x0": j} for i, l in enumerate(self.linhas) for j, w in enumerate(l.split())]


class _Pdf:
    def __init__(self, *paginas):
        self.pages = paginas


def test_inter_usa_o_final_do_titulo_ate_o_proximo():
    pdf = _Pdf(_Pagina(["10 de jul. 2026 ANTES - R$ 1,00",
                        "CARTÃO 5364****1111",
                        "11 de jul. 2026 LOJA A - R$ 10,00"]),
               _Pagina(["12 de jul. 2026 LOJA B - R$ 20,00",
                        "CARTÃO 5364****2222",
                        "13 de jul. 2026 LOJA C - R$ 30,00"]))
    assert [x["final_cartao"] for x in A.parse_fatura_pdf_transacoes_inter(pdf)] == [None, "1111", "1111", "2222"]


def _compra(ano, final, valor=50.0, desc="Loja X"):
    return {"data": date(ano, 3, 5), "descricao": desc, "valor": -valor, "banco": "Nubank", "final_cartao": final}


def test_reimportar_preenche_o_final_sem_duplicar_nem_sobrescrever(client, db):
    ano = date.today().year
    with A.app.app_context():
        conn = A.get_db()
        assert A.inserir_lancamentos_importados([_compra(ano, None)], "cartao", conn)[0] == 1
        # Fatura antiga sem o final: reimportar com ele só preenche.
        assert A.inserir_lancamentos_importados([_compra(ano, "4867")], "cartao", conn)[:3] == (0, 0, 1)
        # Já preenchido: não troca, e final diferente não vira outra compra.
        assert A.inserir_lancamentos_importados([_compra(ano, "9999")], "cartao", conn)[:3] == (0, 0, 1)
        linhas = conn.execute("SELECT final_cartao FROM lancamentos WHERE descricao='Loja X'").fetchall()
    assert [l["final_cartao"] for l in linhas] == ["4867"]


def test_parcelada_grava_e_preenche_o_final(client, db):
    ano = date.today().year
    p = {"data": date(ano, 3, 5), "descricao": "Loja P", "valor": 100.0, "parcela_total": 3, "final_cartao": None}
    with A.app.app_context():
        conn = A.get_db()
        assert A.inserir_compras_parceladas_importadas([p], conn) == (1, 0)
        assert A.inserir_compras_parceladas_importadas([{**p, "final_cartao": "6910"}], conn) == (0, 1)
        linha = conn.execute("SELECT final_cartao FROM compras_vendas WHERE item='Loja P'").fetchone()
    assert linha["final_cartao"] == "6910"
