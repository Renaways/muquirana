"""Cancelar assinatura a partir de um mês: some dali em diante, fica no histórico antes."""


def _linhas(db, desc):
    return {r["ordem"]: r for r in db.execute(
        """SELECT l.*, m.ordem FROM lancamentos l JOIN months m ON m.id=l.month_id
           WHERE l.descricao=?""", (desc,))}


def test_cancelar_a_partir_do_mes(client, db, meses):
    ids = {}
    for o in (1, 2, 3, 4):
        r = client.post("/api/lancamentos", json={"month_id": meses[o]["id"], "tipo": "assinatura",
                                                  "descricao": "Netflix", "valor": 55.9, "periodicidade": "mensal"})
        ids[o] = r.get_json()["id"]

    r = client.delete(f"/api/lancamentos/fixo/{ids[4]}?a_partir={meses[3]['id']}")
    assert r.status_code == 200 and r.get_json()["removidos"] == 2

    linhas = _linhas(db, "Netflix")
    assert sorted(linhas) == [1, 2]
    assert linhas[2]["encerrado_apos"] == 1 and linhas[1]["encerrado_apos"] == 0

    # reativar = desmarcar a última cobrança
    client.put(f"/api/lancamentos/{ids[2]}", json={"encerrado_apos": 0})
    assert _linhas(db, "Netflix")[2]["encerrado_apos"] == 0


def test_mes_de_corte_inexistente(client, meses):
    r = client.post("/api/lancamentos", json={"month_id": meses[1]["id"], "tipo": "assinatura",
                                              "descricao": "Spotify", "valor": 21.9})
    assert client.delete(f"/api/lancamentos/fixo/{r.get_json()['id']}?a_partir=99999").status_code == 404


def test_calendario_liga_desliga_e_renomeia(client, db, meses):
    ids = {o: client.post("/api/lancamentos", json={"month_id": meses[o]["id"], "tipo": "assinatura",
                                                    "descricao": "Spotify", "valor": 21.9,
                                                    "periodicidade": "mensal"}).get_json()["id"]
           for o in (1, 2)}
    marcar = lambda o, ativo: client.post(f"/api/lancamentos/serie/{ids[1]}/mes/{meses[o]['id']}", json={"ativo": ativo})
    assert marcar(1, False).status_code == 200
    assert marcar(4, True).status_code == 200      # mês sem linha: cria copiando a mais próxima
    linhas = _linhas(db, "Spotify")
    assert linhas[1]["cancelado"] == 1 and linhas[2]["cancelado"] == 0
    assert linhas[4]["cancelado"] == 0 and linhas[4]["valor"] == 21.9
    marcar(1, True)
    assert _linhas(db, "Spotify")[1]["cancelado"] == 0

    r = client.put(f"/api/lancamentos/serie/{ids[2]}", json={"descricao": "Spotify Família"})
    assert r.get_json()["alterados"] == 3
    assert sorted(_linhas(db, "Spotify Família")) == [1, 2, 4]
