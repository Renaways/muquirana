"""Mês fora dos 3 meses de histórico do plano gratuito da brapi não pode nem chegar
a consultar: cada pedido de range maior é uma chamada bloqueada na conta (403)."""
from datetime import date

import app as A


def test_mes_antigo_nao_consulta_brapi(client, db, monkeypatch):
    chamadas = []
    monkeypatch.setattr(A.urllib.request, "urlopen", lambda *a, **k: chamadas.append(a))
    ano = date.today().year - 1
    mes = db.execute("INSERT INTO months (nome, ano, ordem) VALUES ('Janeiro', ?, 1)", (ano,)).lastrowid
    db.commit()
    r = client.post("/api/ativos/atualizar_cotacoes", json={"month_id": mes})
    assert r.status_code == 400
    assert "3 meses" in r.get_json()["error"]
    assert chamadas == []
