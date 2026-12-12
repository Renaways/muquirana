import io
import json

import app as A


def _release(tag, apk=True):
    corpo = {"tag_name": tag, "body": "Novidades", "published_at": "2026-12-12T10:00:00Z",
             "html_url": "https://github.com/x/y/releases/tag/" + tag,
             "assets": [{"name": "Financeiro.apk", "browser_download_url": "https://github.com/x/y/a.apk"}] if apk else []}
    return lambda *a, **k: io.BytesIO(json.dumps(corpo).encode())


def test_versao_tupla_compara_numeros():
    assert A.versao_tupla("v1.10.0") > A.versao_tupla("1.9.9")
    assert A.versao_tupla("1.1.0") == (1, 1, 0)


def test_atualizacao_disponivel(client, monkeypatch):
    monkeypatch.setattr(A.urllib.request, "urlopen", _release("v99.0.0"))
    r = client.get("/api/atualizacao?forcar=1").get_json()
    assert r["ok"] and r["disponivel"] and r["ultima"] == "99.0.0" and r["url_apk"].endswith(".apk")


def test_sem_versao_nova_ou_sem_apk(client, monkeypatch):
    monkeypatch.setattr(A.urllib.request, "urlopen", _release("v" + A.APP_VERSAO))
    assert not client.get("/api/atualizacao?forcar=1").get_json()["disponivel"]
    monkeypatch.setattr(A.urllib.request, "urlopen", _release("v99.0.0", apk=False))
    assert not client.get("/api/atualizacao?forcar=1").get_json()["disponivel"]


def test_local_nao_usa_rede(client, monkeypatch):
    def explode(*a, **k):
        raise AssertionError("não devia ir à rede")
    monkeypatch.setattr(A.urllib.request, "urlopen", explode)
    assert client.get("/api/atualizacao?local=1").get_json()["atual"] == A.APP_VERSAO


def test_privacidade_renderiza_tabela():
    html = A.markdown_simples("# T\n\n| a | b |\n|---|---|\n| **x** | y |\n\n- item\n")
    assert "<h1>T</h1>" in html and "<th>a</th>" in html and "<td><b>x</b></td>" in html and "<li>item</li>" in html


def test_privacidade_publica(client):
    A.app.testing = False  # exercita o guard de login de verdade
    try:
        r = client.get("/privacidade")
        assert r.status_code == 200 and "LGPD" in r.get_data(as_text=True)
    finally:
        A.app.testing = True


def test_backup_carimba_data(client, monkeypatch, tmp_path):
    monkeypatch.setattr(A, "DB_PATH", A._caminho_pf())  # send_file lê DB_PATH cru
    assert client.get("/api/backup").status_code == 200
    assert client.get("/api/config/ultimo_backup").get_json()["valor"] == A.date.today().isoformat()
