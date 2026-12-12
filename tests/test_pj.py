"""Contas da empresa: banco separado por sessão, transferência PJ→PF e anexos."""
import glob
import io
import shutil
import sqlite3
from datetime import date

import app as A


def _lancs(caminho):
    con = sqlite3.connect(caminho)
    con.row_factory = sqlite3.Row
    rows = [dict(r) for r in con.execute("SELECT * FROM lancamentos")]
    con.close()
    return rows


def test_troca_pf_pj_e_transferencia(tmp_path, monkeypatch):
    pf, pj = str(tmp_path / "pf.db"), str(tmp_path / "pj.db")
    monkeypatch.setattr(A, "DB_PATH", pf)
    monkeypatch.setattr(A, "DB_PJ_PATH", pj)
    monkeypatch.setattr(A, "DEMO_FLAG_PATH", str(tmp_path / "demo_ativo"))
    monkeypatch.setattr(A, "_db_override", None)
    monkeypatch.setattr(A.app, "testing", True)
    A.init_db(pf)
    chave_pf = A.app.secret_key
    c = A.app.test_client()

    mes = c.get("/api/months").get_json()[0]["id"]
    c.post("/api/lancamentos", json={"month_id": mes, "tipo": "entrada", "descricao": "Salário PF", "valor": 10})

    assert c.post("/api/pj").status_code == 409  # sem ativar o CNPJ não troca
    assert c.put("/api/pj/habilitar", json={"ligado": True}).status_code == 200
    assert c.post("/api/pj").status_code == 200
    assert A.app.secret_key == chave_pf  # ninguém é deslogado ao criar o PJ
    assert c.get("/api/pj").get_json()["ligado"] is True
    assert c.get(f"/api/lancamentos?month_id={c.get('/api/months').get_json()[0]['id']}").get_json() == []

    hoje = date.today()
    r = c.post("/api/pj/transferir_pf", json={"valor": 5000, "ano": hoje.year, "ordem": hoje.month,
                                              "categoria": "Pró-labore"})
    assert r.status_code == 200, r.get_data(as_text=True)
    saida = [l for l in _lancs(pj) if l["tipo"] == "boleto"]
    entrada = [l for l in _lancs(pf) if l["descricao"].startswith("Pró-labore")]
    assert len(saida) == 1 and saida[0]["valor"] == 5000 and saida[0]["pago"] == 1 and saida[0]["pontual"] == 1
    assert len(entrada) == 1 and entrada[0]["tipo"] == "entrada" and entrada[0]["valor"] == 5000
    # no Dashboard da empresa a retirada sai à parte (não é gasto)
    mes_pj = [r for r in c.get(f"/api/dashboard?ano={hoje.year}").get_json()["meses"] if r["ordem"] == hoje.month][0]
    assert mes_pj["retiradas_pf"] == 5000 and mes_pj["saidas"] == 5000 and mes_pj["das_mei"] == 0

    # restore fica bloqueado dentro do PJ
    assert c.post("/api/restore").status_code == 409

    # desfazer tira os dois lados; o PF não fica com dinheiro que não saiu da empresa
    r = c.delete(f"/api/pj/transferir_pf/{saida[0]['id']}")
    assert r.get_json()["pf"] == "removido"
    assert not [l for l in _lancs(pj) if l["tipo"] == "boleto"]
    assert not [l for l in _lancs(pf) if l["descricao"].startswith("Pró-labore")]
    r = c.post("/api/pj/transferir_pf", json={"valor": 5000, "ano": hoje.year, "ordem": hoje.month,
                                              "categoria": "Pró-labore"})
    assert c.delete("/api/pj/transferir_pf/999999").status_code == 404

    # histórico migrado: "Acme → PF" no PJ, "Acme" (sem sufixo) no PF
    def mes_atual():
        return next(m["id"] for m in c.get("/api/months").get_json() if m["ano"] == hoje.year and m["ordem"] == hoje.month)
    legado = {"categoria": "Distribuição de lucros", "valor": 3000}
    r = c.post("/api/lancamentos", json={**legado, "month_id": mes_atual(), "tipo": "boleto", "descricao": "Acme → PF"})
    saida_id = r.get_json()["id"]
    c.delete("/api/pj")
    c.post("/api/lancamentos", json={**legado, "month_id": mes_atual(), "tipo": "entrada", "descricao": "Acme"})
    c.post("/api/lancamentos", json={**legado, "month_id": mes_atual(), "tipo": "entrada", "descricao": "Outro cliente"})
    c.post("/api/pj")
    assert c.delete(f"/api/pj/transferir_pf/{saida_id}").get_json()["pf"] == "removido"
    restam = {l["descricao"] for l in _lancs(pf)}
    assert "Acme" not in restam and "Outro cliente" in restam

    c.delete("/api/pj")
    assert any(l["descricao"] == "Salário PF" for l in c.get(f"/api/lancamentos?month_id={mes}").get_json())


def test_transferencia_invalida(client):
    assert client.post("/api/pj/transferir_pf", json={"valor": 0, "ano": 2026, "ordem": 1}).status_code == 400


def test_anexo_de_lancamento(client, meses):
    lid = client.post("/api/lancamentos", json={"month_id": meses[1]["id"], "tipo": "assinatura",
                                                "descricao": "Claude", "valor": 100}).get_json()["id"]
    r = client.post(f"/api/lancamentos/{lid}/anexos", data={"file": (io.BytesIO(b"%PDF-1.4"), "recibo.pdf")},
                    content_type="multipart/form-data")
    assert r.status_code == 200
    aid = r.get_json()["id"]
    assert [a["nome"] for a in client.get(f"/api/lancamentos/{lid}/anexos").get_json()] == ["recibo.pdf"]
    assert client.get(f"/api/anexos_lancamento/{aid}").data == b"%PDF-1.4"
    client.delete(f"/api/lancamentos/{lid}")
    assert client.get(f"/api/anexos_lancamento/{aid}").status_code == 404  # cascade


def test_nota_emitida_vira_faturamento(client, db):
    hoje = date.today().isoformat()
    r = client.post("/api/notas", data={"numero": "12", "data": hoje, "cliente": "ACME", "valor": "1500,50",
                                        "file": (io.BytesIO(b"<xml/>"), "nf12.xml")},
                    content_type="multipart/form-data")
    assert r.status_code == 200, r.get_data(as_text=True)
    nid = r.get_json()["id"]
    nota = client.get(f"/api/notas?ano={hoje[:4]}").get_json()[0]
    assert nota["tem_arquivo"] and nota["valor"] == 1500.5
    lanc = db.execute("SELECT * FROM lancamentos WHERE id=?", (nota["lancamento_id"],)).fetchone()
    assert lanc["tipo"] == "entrada" and lanc["valor"] == 1500.5 and lanc["descricao"] == "NF 12 · ACME"
    assert client.get(f"/api/pj/arquivo/notas/{nid}").data == b"<xml/>"

    client.post(f"/api/notas/{nid}", data={"numero": "12", "data": hoje, "valor": "2000"}, content_type="multipart/form-data")
    assert db.execute("SELECT valor FROM lancamentos WHERE id=?", (nota["lancamento_id"],)).fetchone()[0] == 2000
    client.delete(f"/api/notas/{nid}")
    assert db.execute("SELECT 1 FROM lancamentos WHERE id=?", (nota["lancamento_id"],)).fetchone() is None


def test_nota_entra_no_mes_da_competencia(client, db):
    """Nota de 01/07 cobra junho e a de 31/07 cobra julho: sem competência as duas
    caíam em julho e o mês aparecia em dobro."""
    from app import competencia_padrao
    assert competencia_padrao("2026-07-01") == "2026-06"
    assert competencia_padrao("2026-07-31") == "2026-07"
    assert competencia_padrao("2026-01-04") == "2025-12"
    ano = date.today().year

    def mes_do_lanc(nid):
        lid = db.execute("SELECT lancamento_id FROM notas_fiscais WHERE id=?", (nid,)).fetchone()[0]
        return db.execute("SELECT m.ordem FROM lancamentos l JOIN months m ON m.id=l.month_id WHERE l.id=?", (lid,)).fetchone()[0]

    a = client.post("/api/notas", data={"data": f"{ano}-07-01", "valor": "5000"}, content_type="multipart/form-data").get_json()["id"]
    b = client.post("/api/notas", data={"data": f"{ano}-07-31", "valor": "5000"}, content_type="multipart/form-data").get_json()["id"]
    assert (mes_do_lanc(a), mes_do_lanc(b)) == (6, 7)
    client.post(f"/api/notas/{a}", data={"data": f"{ano}-07-01", "valor": "5000", "competencia": f"{ano}-05"},
                content_type="multipart/form-data")
    assert mes_do_lanc(a) == 5
    client.post(f"/api/notas/{a}", data={"data": f"{ano}-07-01", "valor": "5000"}, content_type="multipart/form-data")
    assert mes_do_lanc(a) == 5  # sem o campo, a competência gravada fica


def test_das_pago_vira_despesa_e_desmarcar_apaga(client, db):
    ano = date.today().year
    r = client.post(f"/api/das/{ano}-01", data={"valor": "75.90", "data_pagamento": f"{ano}-02-18"},
                    content_type="multipart/form-data")
    assert r.status_code == 200
    jan = client.get(f"/api/das?ano={ano}").get_json()[0]
    assert jan["status"] == "pago" and jan["vencimento"] == f"{ano}-02-20"
    lanc = db.execute("SELECT * FROM lancamentos WHERE id=?", (jan["lancamento_id"],)).fetchone()
    assert lanc["tipo"] == "boleto" and lanc["pago"] == 1 and lanc["valor"] == 75.9 and lanc["encerrado_apos"] == 1
    fev = [m for m in client.get(f"/api/dashboard?ano={ano}").get_json()["meses"] if m["ordem"] == 2][0]
    assert fev["das_mei"] == 75.9  # o Dashboard da empresa desconta o DAS do líquido
    client.post(f"/api/das/{ano}-01", data={"valor": "75.90", "data_pagamento": ""}, content_type="multipart/form-data")
    assert db.execute("SELECT 1 FROM lancamentos WHERE id=?", (jan["lancamento_id"],)).fetchone() is None
    assert client.get(f"/api/das?ano={ano}").get_json()[1]["valor_sugerido"] == 75.9
    assert client.post("/api/das/2026-13").status_code == 400


def test_dasn_e_limite_mei(client):
    assert A.limite_mei(2026, "2026-10-05") == 6750 * 3
    assert A.limite_mei(2026, "2020-01-01") == 81000
    ano = date.today().year - 1
    client.post(f"/api/dasn/{ano}", data={"data_entrega": f"{ano + 1}-03-10", "faturamento_declarado": "50000"},
                content_type="multipart/form-data")
    linha = next(d for d in client.get("/api/dasn").get_json() if d["ano"] == ano)
    assert linha["status"] == "entregue" and linha["faturamento_declarado"] == 50000


def test_cnpj_valido():
    assert A.cnpj_valido("11.222.333/0001-81")
    assert not A.cnpj_valido("11.222.333/0001-82")
    assert not A.cnpj_valido("00000000000000")


# — leitura da nota emitida (XML sintéticos dos três formatos + texto de PDF) —

NFSE_NACIONAL = b"""<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe Id="NFS123">
  <nNFSe>42</nNFSe><dhProc>2026-10-15T10:00:00-03:00</dhProc>
  <emit><CNPJ>11222333000181</CNPJ><xNome>MINHA MEI</xNome></emit>
  <valores><vLiq>1500.00</vLiq></valores>
  <DPS><infDPS><dhEmi>2026-10-14T09:00:00-03:00</dhEmi>
    <prest><CNPJ>11222333000181</CNPJ></prest>
    <toma><CNPJ>00000000000191</CNPJ><xNome>CLIENTE LTDA</xNome></toma>
    <serv><cServ><xDescServ>Edicao de video</xDescServ></cServ></serv>
    <valores><vServPrest><vServ>1500.00</vServ></vServPrest></valores>
  </infDPS></DPS>
</infNFSe></NFSe>"""

NFSE_ABRASF = b"""<CompNfse xmlns="http://www.abrasf.org.br/nfse.xsd"><Nfse><InfNfse>
  <Numero>205</Numero><DataEmissao>2026-09-03T11:20:00</DataEmissao>
  <Servico><Valores><ValorServicos>890.5</ValorServicos></Valores><Discriminacao>Motion design</Discriminacao></Servico>
  <TomadorServico><IdentificacaoTomador><CpfCnpj><Cpf>12345678909</Cpf></CpfCnpj></IdentificacaoTomador>
    <RazaoSocial>Fulano de Tal</RazaoSocial></TomadorServico>
</InfNfse></Nfse></CompNfse>"""

NFE = b"""<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe1">
  <ide><nNF>7</nNF><dhEmi>2026-08-01T10:00:00-03:00</dhEmi></ide>
  <emit><CNPJ>11222333000181</CNPJ><xNome>MINHA MEI</xNome></emit>
  <dest><CNPJ>00000000000191</CNPJ><xNome>COMPRADOR SA</xNome></dest>
  <det nItem="1"><prod><xProd>Camiseta</xProd></prod></det>
  <total><ICMSTot><vNF>250.00</vNF></ICMSTot></total>
</infNFe></NFe></nfeProc>"""


def test_ler_nota_xml_tres_formatos():
    assert A.ler_nota_emitida_xml(NFSE_NACIONAL) == {
        "numero": "42", "data": "2026-10-14", "cliente": "CLIENTE LTDA", "documento": "00000000000191",
        "valor": 1500.0, "descricao": "Edicao de video"}
    abrasf = A.ler_nota_emitida_xml(NFSE_ABRASF)
    assert (abrasf["numero"], abrasf["data"], abrasf["cliente"], abrasf["documento"], abrasf["valor"]) == \
        ("205", "2026-09-03", "Fulano de Tal", "12345678909", 890.5)
    nfe = A.ler_nota_emitida_xml(NFE)
    assert (nfe["numero"], nfe["cliente"], nfe["valor"], nfe["descricao"]) == ("7", "COMPRADOR SA", 250.0, "Camiseta")


def test_ler_nota_pdf_texto():
    texto = """DANFSe v1.0 Documento Auxiliar da NFS-e
Número da NFS-e 42 Competência da NFS-e 10/2026 Data e Hora da emissão da NFS-e 14/10/2026 09:00:00
EMITENTE DA NFS-e
CNPJ / CPF / NIF 11.222.333/0001-81 Nome / Nome Empresarial MINHA MEI
TOMADOR DO SERVIÇO
CNPJ / CPF / NIF 00.000.000/0001-91
Nome / Nome Empresarial CLIENTE LTDA
Descrição do Serviço Edicao de video
Valor Líquido da NFS-e R$ 1.500,00"""
    lido = A.ler_nota_emitida_texto(texto)
    assert lido["numero"] == "42" and lido["data"] == "2026-10-14" and lido["valor"] == 1500.0
    assert lido["documento"] == "00000000000191" and lido["cliente"] == "CLIENTE LTDA"
    assert lido["descricao"] == "Edicao de video"


def test_rota_ler_nota(client):
    r = client.post("/api/notas/ler", data={"file": (io.BytesIO(NFSE_NACIONAL), "nota.xml")}, content_type="multipart/form-data")
    assert r.status_code == 200 and r.get_json()["valor"] == 1500.0
    r = client.post("/api/notas/ler", data={"file": (io.BytesIO(b"<foo/>"), "x.xml")}, content_type="multipart/form-data")
    assert r.status_code == 400


# Layout real do DANFSe v1.0 (prefeitura de SP / padrão nacional), dados trocados:
# rótulo numa linha, valor na de baixo, e-mail colado no fim do nome.
DANFSE_SP = """Prefeitura da Cidade de São Paulo
DANFSe v1.0 Secretaria Municipal da Fazenda
Número da NFS-e Competência da NFS-e Data e Hora da emissão da NFS-e
10 01/04/2026 02/04/2026 13:25:11
Número da DPS Série da DPS Data e Hora da emissão da DPS
2 70000 01/04/2026 13:25:10 A autenticidade desta NFS-e pode ser verificada
EMITENTE DA NFS-e CNPJ / CPF / NIF Inscrição Municipal Telefone
Prestador do Serviço 11.222.333/0001-81 - (11) 0000-0000
Nome / Nome Empresarial E-mail
FULANO DE TAL 12345678909 fulano@example.com
TOMADOR DO SERVIÇO CNPJ / CPF / NIF Inscrição Municipal Telefone
00.000.000/0001-91 - -
Nome / Nome Empresarial E-mail
AGENCIA EXEMPLO LTDA CONTATO@EXEMPLO.COM
Endereço Município CEP
Descrição do Serviço
Edição e montagem de vídeos.
ValordoServiço DescontoIncondicionado TotalDeduções/Reduções CálculodoBM
Valor do Serviço Desconto Incondicionado Total Deduções/Reduções Cálculo do BM
R$ 3.000,00 - - -
Total das Retenções Federais PIS/COFINS - Débito Apur. Própria Valor Líquido da NFS-e
- - R$ 2.850,00"""

DASN_RECIBO = """Declaração Anual do SIMEI
Recibo de Entrega da Declaração Original
Período abrangido pela Declaração: 01/04/2019 a 31/12/2019
1. Informações do Contribuinte
Data da Abertura Data de Opção pelo SIMEI
17/04/2019 17/04/2019
PA Benefício INSS ICMS ISS Valor Valor Pago
INSS apurado
11/2019 Não 49,90 - 5,00 54,90 54,90
12/2019 Não 49,90 - 5,00 54,90 54,90
10/2019 Não 49,90 - 5,00 54,90 -
Receita Bruta Total R$ 32.434,46
4. Informações da Recepção da Declaração
Data e Horário da Transmissão da Declaração
12/04/2020 23:31:33
Número do Recibo
02072010300141594"""


def test_ler_danfse_layout_real():
    lido = A.ler_nota_emitida_texto(DANFSE_SP)
    assert lido == {"numero": "10", "data": "2026-04-02", "valor": 2850.0, "documento": "00000000000191",
                    "cliente": "AGENCIA EXEMPLO LTDA", "descricao": "Edição e montagem de vídeos."}


def test_ler_recibo_dasn():
    assert A.ler_dasn_texto(DASN_RECIBO) == {"ano": 2019, "faturamento_declarado": 32434.46,
                                             "data_entrega": "2020-04-12", "recibo": "02072010300141594",
                                             "retificadora": False, "abertura": "2019-04-17",
                                             "das": [{"competencia": "2019-11", "valor_pago": 54.9},
                                                     {"competencia": "2019-12", "valor_pago": 54.9}]}
    import pytest
    with pytest.raises(ValueError):
        A.ler_dasn_texto("qualquer outro pdf")


def test_dasn_lista_todo_ano_desde_o_primeiro(client):
    client.post("/api/dasn/2019", data={"data_entrega": "2020-04-12"}, content_type="multipart/form-data")
    anos = [d["ano"] for d in client.get("/api/dasn").get_json()]
    assert anos == list(range(date.today().year, 2018, -1))


def test_importar_dasn_marca_das_sem_atropelar_o_manual(client, db, monkeypatch):
    monkeypatch.setattr(A, "_texto_do_pdf", lambda dados: DASN_RECIBO)
    # Dezembro já foi marcado à mão, com a data real: o recibo não mexe nele.
    client.post("/api/das/2019-12", data={"valor": "54.90", "data_pagamento": "2020-01-15"}, content_type="multipart/form-data")
    r = client.post("/api/dasn/importar", data={"file": (io.BytesIO(b"%PDF-1.4"), "recibo.pdf")},
                    content_type="multipart/form-data")
    assert r.get_json() == {"ok": True, "ano": 2019, "das_marcados": 1, "das_no_recibo": 2}
    das = {d["competencia"]: d for d in client.get("/api/das?ano=2019").get_json()}
    assert das["2019-11"]["status"] == "pago" and das["2019-11"]["data_pagamento"] == "2019-12-20"
    assert das["2019-12"]["data_pagamento"] == "2020-01-15"
    assert das["2019-10"]["status"] == "atrasado"
    assert "2019-03" not in das  # antes da abertura (lida do próprio recibo) não há DAS
    boletos = db.execute("SELECT descricao, valor FROM lancamentos WHERE categoria='Impostos' ORDER BY descricao").fetchall()
    assert [tuple(b) for b in boletos] == [("DAS MEI 11/2019", 54.9), ("DAS MEI 12/2019", 54.9)]
    dasn = next(d for d in client.get("/api/dasn").get_json() if d["ano"] == 2019)
    assert dasn["status"] == "entregue" and dasn["tem_arquivo"]


# DANFSe v2.0 (layout de set/2026): rótulos em caixa alta, a linha do nome continua
# com "Município / Sigla UF ..." e a linha dos valores traz as colunas do IBS/CBS
# zeradas DEPOIS do líquido. Dados trocados.
DANFSE_V2 = """DANFSe v2.0 Município: São Paulo - SP
NÚMERO DA NFS-e COMPETÊNCIA DA NFS-e DATA E HORA DA EMISSÃO DA NFS-e
16 30/09/2026 30/09/2026 13:32:37
PRESTADOR / FORNECEDOR CNPJ / CPF / NIF Indicador Municipal (Inscrição) Telefone
11.222.333/0001-81 - (11) 0000-0000
Nome / Nome Empresarial Município / Sigla UF Código IBGE / CEP
11.222.333 FULANO DE TAL São Paulo / SP 35.50308 / 2244110
TOMADOR / ADQUIRENTE CNPJ / CPF / NIF Indicador Municipal (Inscrição) Telefone
00.000.000/0001-91 - -
Nome / Nome Empresarial Município / Sigla UF Código IBGE / CEP
AGENCIA EXEMPLO LTDA São Bernardo do Campo / SP 35.48708 / 09.710-201
Endereço E-mail
Descrição do Serviço
Edição de vídeos.
Exclusões e Reduções da Base de Cálculo Base de Cálculo Após Exclusões e Reduções
R$ 0,00 - - / - / - - / -
VALOR TOTAL DA NFS-e VALOR DA OPERAÇÃO / SERVIÇO Desconto Incondicionado Desconto Condicionado
R$ 5.000,00 - -
Total das Retenções (ISSQN / Federais) VALOR LÍQUIDO DA NFS-e Total do IBS/CBS VALOR LÍQUIDO DA NFS-e + IBS/CBS
- R$ 5.000,00 R$ 0,00 R$ 0,00"""


def test_ler_danfse_v2():
    assert A.ler_nota_emitida_texto(DANFSE_V2) == {
        "numero": "16", "data": "2026-09-30", "valor": 5000.0, "documento": "00000000000191",
        "cliente": "AGENCIA EXEMPLO LTDA", "descricao": "Edição de vídeos."}


def test_pdf_imagem_nao_preenche_data_do_rodape(client, monkeypatch):
    # Impressão do navegador do sistema antigo da prefeitura: só cabeçalho/rodapé.
    monkeypatch.setattr(A, "_texto_do_pdf", lambda d: "Usuário: 11.222.333/0001-81 - NF-e\n1 of 1 06/01/2020 14:46")
    r = client.post("/api/notas/ler", data={"file": (io.BytesIO(b"%PDF-1.4"), "n.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 400 and "imagem" in r.get_json()["error"]


def test_tag_da_nota_e_mes_na_resposta(client):
    ano = date.today().year
    r = client.post("/api/notas", data={"data": f"{ano}-07-01", "valor": "100", "cliente": "AGENCIA LTDA", "tag": "Acme"},
                    content_type="multipart/form-data").get_json()
    assert r["competencia"] == f"{ano}-06"
    nota = client.get(f"/api/notas?ano={ano}").get_json()[0]
    assert nota["tag"] == "Acme"
    client.post(f"/api/notas/{r['id']}", data={"data": f"{ano}-07-01", "valor": "100", "tag": "", "competencia": f"{ano}-06"},
                content_type="multipart/form-data")
    assert client.get(f"/api/notas?ano={ano}").get_json()[0]["tag"] is None


def test_nota_conta_no_ano_da_competencia(client):
    ano = date.today().year
    client.post("/api/notas", data={"data": f"{ano + 1}-01-05", "valor": "100"}, content_type="multipart/form-data")
    assert len(client.get(f"/api/notas?ano={ano}").get_json()) == 1
    assert client.get(f"/api/notas?ano={ano + 1}").get_json() == []


def test_nota_com_tag_aparece_com_a_tag_no_faturamento(client, db):
    ano = date.today().year
    client.post("/api/notas", data={"numero": "7", "data": f"{ano}-07-01", "valor": "100", "cliente": "AGENCIA LTDA", "tag": "Acme"},
                content_type="multipart/form-data")
    assert db.execute("SELECT descricao FROM lancamentos WHERE tipo='entrada'").fetchone()[0] == "NF 7 · Acme"


def _restaurar(c, caminho, qs="", senha="s3nh4-ok"):
    with open(caminho, "rb") as f:
        return c.post(f"/api/restore{qs}", data={"file": (io.BytesIO(f.read()), "b.db"), "senha": senha},
                      content_type="multipart/form-data")


def test_restaurar_backup_da_empresa(tmp_path, monkeypatch):
    pf, pj = str(tmp_path / "pf.db"), str(tmp_path / "pj.db")
    monkeypatch.setattr(A, "DB_PATH", pf)
    monkeypatch.setattr(A, "DB_PJ_PATH", pj)
    monkeypatch.setattr(A, "DEMO_FLAG_PATH", str(tmp_path / "demo_ativo"))
    monkeypatch.setattr(A, "_db_override", None)
    monkeypatch.setattr(A.app, "testing", True)
    A.init_db(pf)
    A.app.secret_key = "chave-de-teste"
    c = A.app.test_client()
    assert c.post("/login", data={"usuario": "rena", "senha": "s3nh4-ok", "confirmar_senha": "s3nh4-ok"}).status_code == 302
    c.put("/api/pj/habilitar", json={"ligado": True})
    mes = c.get("/api/months").get_json()[0]["id"]
    c.post("/api/lancamentos", json={"month_id": mes, "tipo": "entrada", "descricao": "Salário PF", "valor": 10})
    backup_pf = str(tmp_path / "backup-pf.db")
    shutil.copy2(pf, backup_pf)

    c.post("/api/pj")
    c.post("/api/lancamentos", json={"month_id": c.get("/api/months").get_json()[0]["id"], "tipo": "entrada",
                                     "descricao": "Antes do backup", "valor": 1})
    backup_pj = str(tmp_path / "backup-pj.db")
    shutil.copy2(pj, backup_pj)
    c.post("/api/lancamentos", json={"month_id": c.get("/api/months").get_json()[0]["id"], "tipo": "entrada",
                                     "descricao": "Depois do backup", "valor": 2})

    assert _restaurar(c, backup_pj, senha="errada", qs="?banco=pj").status_code == 403
    assert _restaurar(c, backup_pj).status_code == 409             # sem ?banco=pj, dentro do PJ
    assert _restaurar(c, backup_pf, qs="?banco=pj").status_code == 400  # backup do PF no PJ
    assert any(l["descricao"] == "Depois do backup" for l in _lancs(pj))

    assert _restaurar(c, backup_pj, qs="?banco=pj").status_code == 200
    desc = [l["descricao"] for l in _lancs(pj)]
    assert "Antes do backup" in desc and "Depois do backup" not in desc
    assert glob.glob(pj + ".bak-pre-restore-*")
    assert c.get("/api/months").status_code == 200  # segue logado e no PJ

    # pelo lado do PF: o backup do PJ não entra, e o da empresa restaura sem tocar no PF
    c.delete("/api/pj")
    assert _restaurar(c, backup_pj).status_code == 400
    # backup do PJ de antes da marca: reconhecido pela nota emitida
    antigo = str(tmp_path / "backup-pj-antigo.db")
    shutil.copy2(backup_pj, antigo)
    con = sqlite3.connect(antigo)
    con.execute("DELETE FROM config WHERE chave='banco_pj'")
    con.execute("INSERT INTO notas_fiscais (data, valor) VALUES ('2026-01-05', 10)")
    con.commit()
    con.close()
    assert _restaurar(c, antigo).status_code == 400
    assert _restaurar(c, backup_pj, qs="?banco=pj").status_code == 200
    assert any(l["descricao"] == "Salário PF" for l in _lancs(pf))


def test_nota_recebida_depois_entra_no_mes_do_recebimento(client, db):
    """Serviço de um mês pago no seguinte: o caixa vai pro mês do recebimento, a
    competência (Faturamento/DASN) fica no mês do serviço."""
    ano = date.today().year
    r = client.post("/api/notas", data={"numero": "7", "data": f"{ano}-02-02", "valor": "1000",
                                        "competencia": f"{ano}-01", "data_recebimento": f"{ano}-02-10"},
                    content_type="multipart/form-data")
    assert r.get_json()["mes_caixa"] == f"{ano}-02"
    nota = next(n for n in client.get(f"/api/notas?ano={ano}").get_json() if n["numero"] == "7")
    lanc = db.execute("SELECT m.ordem FROM lancamentos l JOIN months m ON m.id=l.month_id WHERE l.id=?",
                      (nota["lancamento_id"],)).fetchone()
    assert lanc["ordem"] == 2 and nota["competencia"] == f"{ano}-01"
