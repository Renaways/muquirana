"""PIN de abertura (exigir_pin, /api/pin*). O PIN é do ARQUIVO: some com o restore
e não vai pro banco de demonstração — os dois últimos testes cobrem isso."""
import io
import os
import shutil
import sqlite3

import pytest

import app as A

SENHA = "s3nh4-ok"


@pytest.fixture
def cliente(client):
    # A sessão precisa de secret_key (os outros testes nunca a tocam), e o
    # contador de falhas é do processo — zerado pra um teste não herdar o freio
    # do anterior.
    A.app.secret_key = "chave-de-teste"
    A._pin_zerar_falhas()
    r = client.post("/login", data={"usuario": "rena", "senha": SENHA, "confirmar_senha": SENHA})
    assert r.status_code == 302
    return client


def definir(cliente, pin="2468", **extra):
    return cliente.put("/api/pin", json={"pin": pin, "senha": SENHA, **extra})


def abrir_depois_da_tolerancia(cliente):
    """Carrega a casca como quem volta depois de PIN_TOLERANCIA_S parado."""
    with cliente.session_transaction() as s:
        s["pin_visto"] = 0
    return cliente.get("/")


def test_recarregar_dentro_da_tolerancia_nao_pede_o_pin(cliente):
    """F5, troca de tema, auto-atualização e PF/PJ recarregam a casca: pedir o PIN em
    cada um era o "fica pedindo toda hora"."""
    definir(cliente)
    casca = cliente.get("/")
    assert b'data-pin="1"' in casca.data and b'id="pin-veu"' not in casca.data
    assert cliente.get("/api/months").status_code == 200
    # Cada chamada renova o prazo.
    with cliente.session_transaction() as s:
        s["pin_visto"] = A.time.time() - A.PIN_TOLERANCIA_S + 60
    assert cliente.get("/api/months").status_code == 200
    assert b'id="pin-veu"' not in cliente.get("/").data


def test_sem_pin_nada_muda(cliente):
    assert cliente.get("/api/pin").get_json() == {"ligado": False}
    assert cliente.get("/api/months").status_code == 200
    # Sem PIN, verificar é um no-op que não falha — a tela nunca o chama, mas um
    # APK velho apontando pra um servidor novo não pode quebrar aqui.
    assert cliente.post("/api/pin/verificar", json={"pin": ""}).status_code == 200


def test_definir_exige_senha_e_formato(cliente):
    assert cliente.put("/api/pin", json={"pin": "2468"}).status_code == 400
    assert cliente.put("/api/pin", json={"pin": "2468", "senha": "errada"}).status_code == 403
    assert definir(cliente, pin="12").status_code == 400
    assert definir(cliente, pin="abcd").status_code == 400
    assert definir(cliente, pin="123456789").status_code == 400
    assert definir(cliente).status_code == 200
    assert cliente.get("/api/pin").get_json() == {"ligado": True}
    # Quem definiu já provou que sabe: a sessão nasce destrancada.
    assert cliente.get("/api/months").status_code == 200


def test_carregar_a_casca_tranca_e_verificar_destranca(cliente):
    definir(cliente)
    casca = abrir_depois_da_tolerancia(cliente)
    assert casca.status_code == 200
    assert b'data-pin="1"' in casca.data and b'id="pin-veu"' in casca.data
    r = cliente.get("/api/months")
    assert r.status_code == 423 and r.get_json()["trancado"] is True
    # As rotas do próprio PIN e a casca continuam passando.
    assert cliente.get("/api/pin").status_code == 200
    assert cliente.post("/api/pin/verificar", json={"pin": "0000"}).status_code == 403
    assert cliente.get("/api/months").status_code == 423
    assert cliente.post("/api/pin/verificar", json={"pin": "2468"}).status_code == 200
    assert cliente.get("/api/months").status_code == 200
    # Re-tranca pedida pela tela (voltou de escondido).
    assert cliente.post("/api/pin/trancar").status_code == 200
    assert cliente.get("/api/months").status_code == 423


def test_freio_apos_tentativas_seguidas(cliente):
    definir(cliente)
    abrir_depois_da_tolerancia(cliente)
    for _ in range(A.PIN_TENTATIVAS_LIVRES - 1):
        assert cliente.post("/api/pin/verificar", json={"pin": "0000"}).status_code == 403
    r = cliente.post("/api/pin/verificar", json={"pin": "0000"})
    assert r.status_code == 429 and r.get_json()["espera"] == A.PIN_ESPERA_BASE_S
    # Enquanto o freio vale, nem o PIN certo passa — é o que impede a força bruta.
    assert cliente.post("/api/pin/verificar", json={"pin": "2468"}).status_code == 429
    A._pin_zerar_falhas()
    assert cliente.post("/api/pin/verificar", json={"pin": "2468"}).status_code == 200


def test_trocar_e_remover_com_pin_atual_ou_senha(cliente):
    definir(cliente)
    assert cliente.put("/api/pin", json={"pin": "1357"}).status_code == 400
    assert cliente.put("/api/pin", json={"pin": "1357", "pin_atual": "0000"}).status_code == 403
    assert cliente.put("/api/pin", json={"pin": "1357", "pin_atual": "2468"}).status_code == 200
    abrir_depois_da_tolerancia(cliente)
    assert cliente.post("/api/pin/verificar", json={"pin": "2468"}).status_code == 403
    assert cliente.post("/api/pin/verificar", json={"pin": "1357"}).status_code == 200
    # Trocar pela senha (a recuperação de quem esqueceu).
    assert cliente.put("/api/pin", json={"pin": "9999", "senha": SENHA}).status_code == 200
    # Remover: sem nada → 400; com senha → some e o guard para de valer.
    assert cliente.delete("/api/pin", json={}).status_code == 400
    assert cliente.delete("/api/pin", json={"senha": SENHA}).status_code == 200
    assert cliente.get("/api/pin").get_json() == {"ligado": False}
    cliente.get("/")
    assert cliente.get("/api/months").status_code == 200


def test_rota_generica_de_config_nao_ve_nem_escreve_o_hash(cliente):
    definir(cliente)
    assert cliente.get("/api/config/pin_hash").status_code == 403
    assert cliente.put("/api/config/pin_hash", json={"valor": "x"}).status_code == 403
    assert cliente.get("/api/config/auth_senha_hash").status_code == 403
    assert cliente.get("/api/config/auth_usuario").get_json()["valor"] == "rena"


def test_rotas_de_cron_passam_trancadas(cliente, db):
    """O alerta das 8h roda com o app fechado — que é quando a tranca está de pé."""
    definir(cliente)
    abrir_depois_da_tolerancia(cliente)
    token = db.execute("SELECT valor FROM config WHERE chave='cron_token'").fetchone()["valor"]
    r = cliente.get(f"/api/notificacoes/sistema/pendentes?token={token}")
    assert r.status_code == 200, r.get_data(as_text=True)


def test_restore_traz_o_pin_do_arquivo(cliente, banco, tmp_path, monkeypatch):
    """PIN do arquivo, não da instalação: restaurar um backup SEM PIN desliga a
    tranca, e a senha (da instalação) continua a mesma."""
    # Um backup deste banco antes de existir PIN.
    backup = tmp_path / "backup.db"
    shutil.copy2(banco, backup)
    definir(cliente)
    assert cliente.get("/api/pin").get_json() == {"ligado": True}
    # /api/restore escreve em DB_PATH — aponta os dois pro banco do teste.
    monkeypatch.setattr(A, "DB_PATH", banco)
    r = cliente.post("/api/restore", data={
        "file": (io.BytesIO(backup.read_bytes()), "backup.db"), "senha": SENHA,
    }, content_type="multipart/form-data")
    assert r.status_code == 200, r.get_data(as_text=True)
    assert cliente.get("/api/pin").get_json() == {"ligado": False}
    con = sqlite3.connect(banco)
    chaves = {r[0] for r in con.execute("SELECT chave FROM config")}
    con.close()
    assert "auth_senha_hash" in chaves and "pin_hash" not in chaves


def test_copiar_credenciais_nao_leva_o_pin(cliente, banco, tmp_path):
    """O banco de demonstração recebe usuário/senha/secret_key, e NÃO o PIN."""
    definir(cliente)
    destino = str(tmp_path / "demo.db")
    A.init_db(destino)
    A.copiar_credenciais(banco, destino)
    con = sqlite3.connect(destino)
    chaves = {r[0] for r in con.execute("SELECT chave FROM config")}
    con.close()
    assert {"auth_usuario", "auth_senha_hash", "secret_key"} <= chaves
    assert "pin_hash" not in chaves


def test_trocar_pf_pj_com_o_mesmo_pin_nao_pede_de_novo(cliente, banco, tmp_path, monkeypatch):
    monkeypatch.setattr(A, "DB_PJ_PATH", str(tmp_path / "pj.db"))
    monkeypatch.setattr(A, "DB_PATH", banco)
    monkeypatch.setattr(A, "DEMO_FLAG_PATH", str(tmp_path / "demo_ativo"))
    monkeypatch.setattr(A, "_db_override", None)  # o override apontaria PF e PJ pro mesmo arquivo
    definir(cliente)
    assert cliente.put("/api/pj/habilitar", json={"ligado": True}).status_code == 200
    assert cliente.post("/api/pj").status_code == 200   # o PJ nasce com o PIN do PF
    assert cliente.get("/api/months").status_code == 200
    assert cliente.put("/api/pin", json={"pin": "1357", "pin_atual": "2468"}).status_code == 200
    assert cliente.delete("/api/pj").status_code == 200  # agora são PINs diferentes
    assert cliente.get("/api/months").status_code == 423

