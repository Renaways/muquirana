"""Cada teste ganha um banco SQLite próprio num diretório temporário — NUNCA
`data/financeiro.db`. O caminho entra por `app._db_override`, que é o mesmo gancho
que o modo demonstração usa pra trocar o arquivo por baixo de `db_path()`, e
`app.testing = True` desliga o guard de login (ver exigir_login)."""
import os
import sys
import sqlite3

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import app as A  # noqa: E402


@pytest.fixture
def banco(tmp_path):
    caminho = str(tmp_path / "teste.db")
    A._db_override = caminho
    A.app.testing = True
    A.init_db(caminho)
    yield caminho
    A._db_override = None


@pytest.fixture
def client(banco):
    return A.app.test_client()


@pytest.fixture
def db(banco):
    con = sqlite3.connect(banco)
    con.row_factory = sqlite3.Row
    yield con
    con.close()


@pytest.fixture
def meses(db):
    """{ordem: row} do ano semeado por init_db (o ano corrente)."""
    return {r["ordem"]: r for r in db.execute("SELECT * FROM months ORDER BY ordem")}


class Api:
    """Atalhos pros endpoints que os testes usam — fala com o app pela API, como o
    front faz, em vez de INSERT à mão (a mesma regra do criar_db_demo.py)."""

    def __init__(self, client):
        self.c = client

    def _ok(self, r):
        assert r.status_code == 200, r.get_data(as_text=True)
        return r.get_json()

    def taxas(self, month_id, cdi=None, ipca=None):
        body = {}
        if cdi is not None:
            body["cdi"] = cdi
        if ipca is not None:
            body["ipca"] = ipca
        return self._ok(self.c.put(f"/api/months/{month_id}", json=body))

    def ativo(self, **campos):
        campos.setdefault("tipo", "renda_fixa")
        campos.setdefault("nome", "Ativo de teste")
        return self._ok(self.c.post("/api/ativos", json=campos))["id"]

    def lancar(self, ativo_id, month_id, **snap):
        return self._ok(self.c.post("/api/ativo_mensal", json={"ativo_id": ativo_id, "month_id": month_id, **snap}))

    def linha(self, ativo_id, month_id):
        rows = self._ok(self.c.get(f"/api/ativo_mensal?month_id={month_id}"))
        return next((r for r in rows if r["ativo_id"] == ativo_id), None)

    def investir(self, ativo_id, month_id, **body):
        body.setdefault("lancar_saida", False)
        return self._ok(self.c.post(f"/api/ativos/{ativo_id}/investir", json={"month_id": month_id, **body}))

    def sacar(self, ativo_id, month_id, **body):
        body.setdefault("lancar_entrada", False)
        return self._ok(self.c.post(f"/api/ativos/{ativo_id}/sacar", json={"month_id": month_id, **body}))

    def vender(self, ativo_id, month_id, **body):
        return self._ok(self.c.post(f"/api/ativos/{ativo_id}/vender", json={"month_id": month_id, **body}))

    def resgatar(self, ativo_id, month_id, **body):
        body.setdefault("lancar_entrada", False)
        return self._ok(self.c.post(f"/api/ativos/{ativo_id}/resgatar", json={"month_id": month_id, **body}))

    def excluir_aporte(self, ativo_id, aporte_id):
        return self._ok(self.c.delete(f"/api/ativos/{ativo_id}/aportes/{aporte_id}"))

    def historico(self, ativo_id):
        return self._ok(self.c.get(f"/api/ativos/{ativo_id}/historico"))

    def dashboard(self, ano):
        return self._ok(self.c.get(f"/api/dashboard?ano={ano}"))

    def apuracao(self, ano=None):
        return self._ok(self.c.get(f"/api/ativos/apuracao_rv{'?ano=' + str(ano) if ano else ''}"))


@pytest.fixture
def api(client):
    return Api(client)
