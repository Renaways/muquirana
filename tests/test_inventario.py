"""Inventário (tela que substituiu Patrimônio): as regras derivadas que
/api/equipamentos devolve por item — garantia cumulativa contada da entrega,
7 dias de arrependimento só em compra online, saldo devedor do parcelamento
vinculado, anexo BLOB substituído por tipo — e o que disso chega ao sino."""
import io
from datetime import date, timedelta

import app as A


def _hoje():
    return date.today()


def _iso(d):
    return d.isoformat()


def criar(client, **campos):
    corpo = {"categoria": "Casa", "item": "Item", "qtd": 1, "valor_unit": 0}
    corpo.update(campos)
    r = client.post("/api/equipamentos", json=corpo)
    assert r.status_code == 200, r.get_data(as_text=True)
    return r.get_json()["id"]


def listar(client):
    return {e["id"]: e for e in client.get("/api/equipamentos").get_json()}


def test_valor_atual_manda_e_cai_no_de_compra(client):
    a = criar(client, item="Monitor", qtd=2, valor_unit=800, valor_compra=2500)
    b = criar(client, item="Cadeira", valor_unit=0, valor_compra=1200)
    itens = listar(client)
    assert itens[a]["valor"] == 1600
    assert itens[b]["valor"] == 1200


def test_garantia_do_fabricante_ja_inclui_a_legal_e_conta_da_entrega(client):
    hoje = _hoje()
    compra = hoje - timedelta(days=100)
    entrega = hoje - timedelta(days=80)
    # 12 meses do fabricante = 12 meses da entrega (os 90 dias legais estão dentro);
    # 6 meses de estendida comprada começam quando a do fabricante acaba.
    i = criar(client, item="PS5", modalidade="online", data_compra=_iso(compra), data_entrega=_iso(entrega),
              garantia_fabricante_meses=12, garantia_estendida_meses=6)
    g = listar(client)[i]["garantia"]
    assert g["inicio"] == _iso(entrega)
    assert g["fim_legal"] == _iso(entrega + timedelta(days=90))
    assert g["fim_fabricante"] == _iso(A._somar_meses(entrega, 12))
    assert g["fim"] == _iso(A._somar_meses(entrega, 18))
    assert g["ativa"] and g["dias_restantes"] == (A._somar_meses(entrega, 18) - hoje).days
    assert g["estimada"] is False
    # Fabricante "1 mês" não encurta a legal: vale o maior.
    j = criar(client, item="Curto", modalidade="presencial", data_compra=_iso(hoje), garantia_fabricante_meses=1)
    assert listar(client)[j]["garantia"]["fim"] == _iso(hoje + timedelta(days=90))


def test_garantia_presencial_conta_da_compra_e_legal_pode_mudar(client):
    hoje = _hoje()
    i = criar(client, item="Batedeira", modalidade="presencial", data_compra=_iso(hoje - timedelta(days=100)),
              garantia_legal_dias=30)
    g = listar(client)[i]["garantia"]
    assert g["legal_dias"] == 30
    assert g["ativa"] is False and g["dias_restantes"] == -70


def test_sem_garantia_nenhuma_e_none_e_nao_vai_pro_sino(client):
    # Compra no Paraguai (registrada pelo simulador): sem garantia legal
    # brasileira e sem fabricante informado. Não é "garantia acabando hoje".
    hoje = _hoje()
    i = criar(client, item="PS5 Pro", modalidade="presencial", data_compra=_iso(hoje),
              garantia_legal_dias=0, origem="internacional")
    assert listar(client)[i]["garantia"] is None
    notas = [n for n in client.get("/api/notificacoes").get_json() if n["tipo"] == "inventario"]
    assert notas == []
    # Com garantia internacional informada, volta a existir e a contar.
    j = criar(client, item="Drone", modalidade="presencial", data_compra=_iso(hoje),
              garantia_legal_dias=0, garantia_fabricante_meses=12)
    g = listar(client)[j]["garantia"]
    assert g["fim"] == _iso(A._somar_meses(hoje, 12)) and g["ativa"]


def test_garantia_sem_data_e_none(client):
    i = criar(client, item="Sem data")
    assert listar(client)[i]["garantia"] is None
    assert listar(client)[i]["arrependimento"] is None


def test_arrependimento_so_online(client):
    hoje = _hoje()
    on = criar(client, item="Online", modalidade="online", data_compra=_iso(hoje - timedelta(days=10)),
               data_entrega=_iso(hoje - timedelta(days=3)))
    pres = criar(client, item="Loja", modalidade="presencial", data_compra=_iso(hoje - timedelta(days=3)))
    itens = listar(client)
    assert itens[on]["arrependimento"] == {"ate": _iso(hoje + timedelta(days=4)), "dias_restantes": 4,
                                           "dentro": True, "estimado": False}
    assert itens[pres]["arrependimento"] is None


def test_vinculo_com_compra_parcelada_traz_saldo_devedor(client, meses):
    hoje = _hoje()
    # Compra de 12x começando há 3 meses (dentro do ano semeado, senão o mês não existe).
    ordem_ini = max(1, hoje.month - 3)
    r = client.post("/api/compras_vendas", json={
        "tipo": "compra", "item": "PS5 parcelado", "categoria": "Jogos", "qtd": 1, "valor_unit": 4800,
        "parcelas": 12, "status": "Comprado", "month_id": meses[ordem_ini]["id"],
    })
    compra_id = r.get_json()["id"]
    i = criar(client, item="PS5", compra_id=compra_id)
    c = listar(client)[i]["compra"]
    pagas = hoje.month - ordem_ini
    assert c["tipo"] == "compra" and c["parcelas"] == 12 and c["valor_total"] == 4800
    assert c["pagas"] == pagas and c["faltam"] == 12 - pagas
    assert abs(c["restante"] - (12 - pagas) * 400) < 0.01

    # Candidatos do seletor: a compra aparece, e um lançamento do cartão também.
    client.post("/api/lancamentos", json={"month_id": meses[ordem_ini]["id"], "tipo": "cartao",
                                          "categoria": "Compras", "descricao": "Teclado", "valor": 350})
    cands = client.get("/api/inventario/compras?q=").get_json()
    tipos = {(x["tipo"], x["item"]) for x in cands}
    assert ("compra", "PS5 parcelado") in tipos and ("lancamento", "Teclado") in tipos
    assert all(x["item"] == "Teclado" for x in client.get("/api/inventario/compras?q=Tecl").get_json())


def test_vinculo_orfao_nao_derruba_a_lista(client):
    i = criar(client, item="Sem compra", compra_id=99999)
    assert listar(client)[i]["compra"] == {"tipo": "compra", "id": 99999, "orfao": True}


def test_anexo_substitui_por_tipo_e_cai_com_o_item(client, db):
    i = criar(client, item="Com foto")
    r = client.post(f"/api/equipamentos/{i}/anexos", data={"tipo": "foto", "file": (io.BytesIO(b"img1"), "a.jpg", "image/jpeg")},
                    content_type="multipart/form-data")
    assert r.status_code == 200, r.get_data(as_text=True)
    id1 = r.get_json()["id"]
    r = client.post(f"/api/equipamentos/{i}/anexos", data={"tipo": "foto", "file": (io.BytesIO(b"img2"), "b.jpg", "image/jpeg")},
                    content_type="multipart/form-data")
    id2 = r.get_json()["id"]
    assert id2 != id1
    assert [a["id"] for a in listar(client)[i]["anexos"]] == [id2]
    assert client.get(f"/api/anexos/{id1}").status_code == 404
    r = client.get(f"/api/anexos/{id2}")
    assert r.status_code == 200 and r.data == b"img2" and r.mimetype == "image/jpeg"
    assert "immutable" in r.headers["Cache-Control"]
    # NF-e por cima não mexe na foto
    client.post(f"/api/equipamentos/{i}/anexos", data={"tipo": "nfe", "file": (io.BytesIO(b"%PDF"), "nf.pdf", "application/pdf")},
                content_type="multipart/form-data")
    assert sorted(a["tipo"] for a in listar(client)[i]["anexos"]) == ["foto", "nfe"]
    # Foto que não é imagem é recusada
    r = client.post(f"/api/equipamentos/{i}/anexos", data={"tipo": "foto", "file": (io.BytesIO(b"x"), "a.pdf", "application/pdf")},
                    content_type="multipart/form-data")
    assert r.status_code == 400
    # Excluir o item leva os anexos (FK ON DELETE CASCADE)
    client.delete(f"/api/equipamentos/{i}")
    assert db.execute("SELECT COUNT(*) c FROM anexos").fetchone()["c"] == 0


def test_sino_avisa_garantia_e_arrependimento_mas_nao_item_vendido(client):
    hoje = _hoje()
    # Garantia legal de 90 dias acabando em 10 dias: compra há 80 dias.
    criar(client, item="Fone", modalidade="presencial", data_compra=_iso(hoje - timedelta(days=80)))
    # Online entregue ontem: 6 dias de arrependimento.
    criar(client, item="Mouse", modalidade="online", data_compra=_iso(hoje - timedelta(days=5)),
          data_entrega=_iso(hoje - timedelta(days=1)))
    # Vendido: silêncio.
    criar(client, item="Vendido", modalidade="presencial", data_compra=_iso(hoje - timedelta(days=80)), situacao="vendido")
    # Seguro vencendo em 20 dias: avisa (mesma janela da garantia).
    criar(client, item="Celular", seguro_nome="Porto", seguro_ate=_iso(hoje + timedelta(days=20)))
    # Garantia longe: silêncio.
    criar(client, item="Longe", modalidade="presencial", data_compra=_iso(hoje), garantia_fabricante_meses=24)
    notas = [n for n in client.get("/api/notificacoes").get_json() if n["tipo"] == "inventario"]
    resumo = {(n["subtipo"], n["titulo"], n["dias"]) for n in notas}
    assert ("garantia", "Garantia: Fone", 10) in resumo
    assert ("arrependimento", "Arrependimento: Mouse", 6) in resumo
    assert ("seguro", "Seguro: Celular", 20) in resumo
    assert not any("Vendido" in n["titulo"] or "Longe" in n["titulo"] for n in notas)
    # Dispensar some
    chave = next(n["chave"] for n in notas if n["titulo"] == "Garantia: Fone")
    client.post("/api/notificacoes/lida", json={"chave": chave})
    assert chave not in {n["chave"] for n in client.get("/api/notificacoes").get_json()}


def test_busca_acha_pelos_campos_novos(client):
    criar(client, item="Notebook", marca="Dell", modelo="XPS 15", loja="Kabum", valor_compra=9000)
    r = client.get("/api/busca?q=XPS&fontes=equipamentos").get_json()
    assert [e["item"] for e in r["equipamentos"]["itens"]] == ["Notebook"]
    assert r["equipamentos"]["itens"][0]["valor"] == 9000


# ---- leitura da nota fiscal --------------------------------------------------
XML_NFE = """<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe32241205570714000825550015260181591083016612" versao="4.00">
<ide><dhEmi>2024-12-09T16:36:29-03:00</dhEmi></ide>
<emit><xNome>KABUM S.A.</xNome></emit>
<det nItem="1"><prod><xProd>PROCESSADOR AMD RYZEN 9 7950X3D, 5.7GHZ, AM5 - 100-100000908WOF</xProd><qCom>1.0000</qCom><vUnCom>5113.63</vUnCom><vProd>5113.63</vProd></prod>
<infAdProd>GARANTIA 12 MESES - N.SERIE OU IMEI 9MH7350U40168</infAdProd></det>
<det nItem="2"><prod><xProd>CABO HDMI 2M</xProd><qCom>2.0000</qCom><vUnCom>20.00</vUnCom><vProd>40.00</vProd></prod></det>
<total><ICMSTot><vNF>5189.20</vNF><vFrete>35.57</vFrete></ICMSTot></total>
<transp><transporta><xNome>AZUL</xNome></transporta></transp>
</infNFe></NFe></nfeProc>"""


def test_chave_nfe_valida():
    assert A.chave_nfe_valida("32241205570714000825550015260181591083016612")
    assert not A.chave_nfe_valida("32241205570714000825550015260181591083016613")  # DV errado
    assert not A.chave_nfe_valida("3224120557071400082599001526018159108301661")   # curta
    # A chave achada no fluxo de dígitos, mesmo intercalada com texto (o DANFE do pdfplumber).
    txt = "GALPAO 2 ARMZ 3 4 E 5 ENTRADA 1 CH 3 AV 2 E 2 D 4 E 1 A 2 C 0 E 5 SS 5 O 707 1400 0825 5500 1526 0181 5910 8301 6612 VIANA"
    assert A._achar_chave_nfe(txt) == "32241205570714000825550015260181591083016612"


def test_ler_nfe_xml(client):
    r = client.post("/api/inventario/ler_nfe", data={"file": (io.BytesIO(XML_NFE.encode()), "nota.xml", "text/xml")},
                    content_type="multipart/form-data")
    assert r.status_code == 200, r.get_data(as_text=True)
    j = r.get_json()
    assert j["chave"] == "32241205570714000825550015260181591083016612"
    assert j["loja"] == "Kabum S.A." and j["data"] == "2024-12-09" and j["valor_total"] == 5189.2 and j["online"]
    p1, p2 = j["produtos"]
    assert p1["nome"] == "Processador AMD Ryzen 9 7950X3D" and p1["modelo"] == "100-100000908WOF"
    assert p1["numero_serie"] == "9MH7350U40168" and p1["garantia_fabricante_meses"] == 12
    assert p2["nome"] == "Cabo Hdmi 2M" and p2["qtd"] == 2 and p2["valor_total"] == 40


def test_ler_nfe_recusa_o_que_nao_e_nota(client):
    r = client.post("/api/inventario/ler_nfe", data={"file": (io.BytesIO(b"oi"), "foto.jpg", "image/jpeg")},
                    content_type="multipart/form-data")
    assert r.status_code == 400 and "PDF" in r.get_json()["error"]


# Layout do DANFE da Amazon (o pdfplumber devolve nesta ordem): a descrição vem
# em linhas ANTES da linha do código, o código é alfanumérico (ASIN), a data de
# emissão fica na linha de baixo do rótulo e há observação fiscal em caixa
# mista no meio do bloco de produtos.
DANFE_AMAZON = """RECEBEMOS DE LOJA EXEMPLO LTDA OS PRODUTOS CONSTANTES NA NOTA FISCAL INDICADA AO LADO. NF-e
IDENTIFICAÇÃO DO EMITENTE DANFE
AV EXEMPLO, S/N - PARQUE 0 - ENTRADA 1 CHAVE DE ACESSO
CIDADE - 25585-021 3322 1115 4369 4000 1410 5500 1318 6091 3910 9960 3084
NOME / RAZÃO SOCIAL CNPJ / CPF DATA EMISSÃO
Fulano de Tal 000.000.000-00 21/11/2022
VALOR DO FRETE VALOR DO SEGURO DESCONTO OUTRAS DESPESAS ACESSÓRIAS VALOR TOTAL DO IPI VALOR TOTAL DA NOTA
R$0,00 R$0,00 R$0,00 R$0,00 R$0,00 R$5.292,00
TRANSPORTADOR / VOLUMES TRANSPORTADOS
0-EMITENTE
DADOS DOS PRODUTOS / SERVIÇOS
CÓDIGO DESCRIÇÃO DOS PRODUTOS / SERVIÇOS NCM/SH CST CFOP UNID QUANT.
PLACA DE VIDEO, PALIT, GEFORCE, RTX
3080, GAMINGPRO, 10GB, GDDR6X, 320 BITS,
LHR - NED3080019IA-132AA V1
Cobranca do "ICMS Destino" devido ao Estado a
B08JCVWTQ 85423190 700 6108 UN 1 5292,00 5.292,00 5.292,00 635,04 0,00 12 0 1.536,27
titulo de DIFAL afastada pela decisao proferida no
Y
CÁLCULO DO ISSQN
DADOS ADICIONAIS
"""


def test_ler_danfe_layout_amazon():
    r = A.ler_danfe_texto(DANFE_AMAZON)
    assert r["chave"] == "33221115436940001410550013186091391099603084"
    assert r["loja"] == "Loja Exemplo Ltda" and r["data"] == "2022-11-21" and r["valor_total"] == 5292.0
    assert r["online"] is True
    (p,) = r["produtos"]
    assert p["nome"] == "Placa de Video" and p["marca"] == "Palit" and p["modelo"] == "NED3080019IA-132AA V1"
    assert p["valor_total"] == 5292.0 and p["qtd"] == 1
    assert "Cobranca" not in p["descricao"] and "Y" != p["descricao"][-1]


# Impressão da consulta no Portal da NF-e (nfe.fazenda.gov.br): ficha com um
# rótulo por linha e o valor na linha de baixo; qtd com 4 casas, valor com 3.
PORTAL_NFE = """7/6/26, 7:18 AM Portal da Nota Fiscal Eletrônica
Chave de Acesso Número NF-e Versão
35 2606 02558157091613 55000 246281948 121993518 4 26065647 4.00
Dados da NF-e
Modelo Série Número Data de Emissão Data Saída/Entrada Valor Total da Nota Fiscal
55 0 26065647 23/06/2026 18:19:22-03:00 3.799,000
Emitente
CNPJ Nome / Razão Social Inscrição Estadual UF
02.558.157/0916-13 LOJA EXEMPLO S.A. 108383949112 SP
Destinatário
CPF Nome / Razão Social Inscrição Estadual UF
000.000.000-00 Fulano de Tal SP
Destino da operação Consumidor final Presença do Comprador
1 - Operação Interna 1 - Consumidor final 9 - Operação não presencial (outros)
Dados dos Produtos e Serviços
Num. Descrição Qtd. Unidade Valor(R$)
Comercial
1 UP2 CONSOLE PS5 825GB DIGITAL BR 1,0000 UNI 3.999,000
Valor do Desconto Valor Total do Frete Valor do Seguro
200,000
"""


def test_ler_impressao_do_portal_nfe():
    r = A.ler_portal_nfe_texto(PORTAL_NFE)
    assert r["chave"] == "35260602558157091613550002462819481219935184"
    assert r["loja"] == "Loja Exemplo S.A." and r["data"] == "2026-06-23" and r["valor_total"] == 3799.0
    assert r["online"] is True
    (p,) = r["produtos"]
    assert p["nome"] == "UP2 Console PS5 825GB Digital BR" and p["qtd"] == 1 and p["valor_total"] == 3999.0


# DANFE emitido pelo SAP da Samsung: borda "I " em toda linha, números em formato
# americano, sem canhoto "RECEBEMOS DE", data com pontos, a linha do produto
# termina nas alíquotas (qtd/valor vão pra linha de baixo, ilegível) e o modelo
# e os IMEIs ficam fora do bloco de produtos.
DANFE_SAMSUNG = """I . DANFE
I FABRICANTE EXEMPLO LTDA DOCUMENTO AUXILIAR DE
I Av. Exemplo 150 NOTA FISCAL ELETRÔNICA
I Fax: Nº 001400808 C 3 H 5 A 2 V 3 E 0 D 5 E 0 A 0 C E 2 S 8 S 0 O 2 7300 0218 5500 1190 9378 6517 9754 3236
I NOME / RAZAO SOCIAL CNPJ / CPF DATA DA EMISSAO
Fulano de Tal 000.000.000-00 26.05.2023
I VALOR DO FRETE VALOR DO SEGURO DESCONTO OUTRAS DESPESAS ACESSORIAS VALOR TOTAL DO IPI VALOR TOTAL DA NOTA
I 0.00 0.00 0.00 0.00 867.30 6,649.30
I NOME / RAZÃO SOCIAL FRETE POR CONTA COD. ANTT PLACA DO VEICULO UF CNPJ / CPF
I TRANSPORTADORA X 0 - EMITENTE 0 SP 24.574.383/0005-01
I DADOS DO PRODUTO/SERVIÇO
I COD.PROD. DESCRICAO DOS PRODUTOS / SERVICOS NCM CST CFOP UNID. QUANT. VLR UNIT VLR TOTAL
I SM-S918BZAKZTO Smartphone Galaxy S23 Ultra 5G 256GB 85171300 420 5105 PC 18.00 15.00
I Modelo: SM-S918B/DS Cor:Grafite /DCR - EAN: 1.000 5 0 ,782.00000 5782.00 4,433.09 797.96 867.30
7892509128445 - Cest: 2105301
DADOS ADICIONAIS
I DELIVERY: 7167728410 PED.CLIENTE: SMB-1 Cubagem: 0,004 m3 IMEI/SERIAL: 350175610185684 , 350259990185686
"""


def test_ler_danfe_layout_samsung():
    r = A.ler_danfe_texto(DANFE_SAMSUNG)
    assert r["chave"] == "35230500280273000218550011909378651797543236"
    assert r["loja"] == "Fabricante Exemplo Ltda" and r["data"] == "2023-05-26" and r["valor_total"] == 6649.3
    assert r["online"] is True
    (p,) = r["produtos"]
    assert p["nome"] == "Smartphone Galaxy S23 Ultra 5G 256GB" and p["modelo"] == "SM-S918B/DS"
    assert p["numero_serie"] == "350175610185684 / 350259990185686"
    assert p["qtd"] == 1 and p["valor_total"] == 6649.3   # sem qtd/valor legíveis: vale o total da nota


def test_num_br_aceita_os_dois_formatos():
    assert A._num_br("6,649.30") == 6649.3 and A._num_br("5.149,20") == 5149.2
    assert A._num_br("3.799,000") == 3799.0 and A._num_br("5782.00") == 5782.0
    assert A._num_br("1.000") == 1000.0 and A._num_br("1,0000") == 1.0
