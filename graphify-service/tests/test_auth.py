"""The service refuses every request without GRAPHIFY_SERVICE_SECRET, and a
wrong secret with it. Run: pip install -r requirements.txt pytest && pytest tests
"""
import importlib
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

INDEX_BODY = {
    "repo_url": "https://github.com/example/repo",
    "github_token": "placeholder",
    "repo_id": 1,
    "callback_url": "https://example.invalid/callback",
}
QUERY_BODY = {"graph": {"nodes": [], "edges": []}, "query": "anything"}


def load(monkeypatch, secret):
    if secret is None:
        monkeypatch.delenv("GRAPHIFY_SERVICE_SECRET", raising=False)
    else:
        monkeypatch.setenv("GRAPHIFY_SERVICE_SECRET", secret)
    import main
    return TestClient(importlib.reload(main).app)


def test_unset_secret_refuses_everything(monkeypatch):
    client = load(monkeypatch, None)
    assert client.post("/index", json=INDEX_BODY).status_code == 503
    assert client.post("/index", json=INDEX_BODY, headers={"x-service-secret": ""}).status_code == 503
    assert client.post("/index", json=INDEX_BODY, headers={"x-service-secret": "guess"}).status_code == 503
    assert client.post("/query", json=QUERY_BODY).status_code == 503
    assert client.get("/health").status_code == 503


def test_set_secret_refuses_missing_or_wrong(monkeypatch):
    client = load(monkeypatch, "s3cret-for-test")
    assert client.post("/index", json=INDEX_BODY).status_code == 401
    assert client.post("/index", json=INDEX_BODY, headers={"x-service-secret": "wrong"}).status_code == 401
    assert client.post("/query", json=QUERY_BODY, headers={"x-service-secret": "wrong"}).status_code == 401


def test_set_secret_health_is_status_only(monkeypatch):
    client = load(monkeypatch, "s3cret-for-test")
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}
