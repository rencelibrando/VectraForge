"""Unit tests for the standalone deploy/embedding-worker FastAPI microservice."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any, List

from fastapi.testclient import TestClient

_APP_PATH = Path(__file__).resolve().parents[1] / "app.py"
_SPEC = importlib.util.spec_from_file_location("vectraforge_embedding_worker_app", _APP_PATH)
assert _SPEC is not None and _SPEC.loader is not None
_MODULE = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _MODULE
_SPEC.loader.exec_module(_MODULE)

WorkerModelManager = _MODULE.WorkerModelManager
create_worker_app = _MODULE.create_worker_app


class _FakeSentenceTransformer:
    def __init__(self, dim: int = 8) -> None:
        self.dim = dim

    def encode(self, texts: List[str], **_kwargs: Any) -> List[List[float]]:
        return [[float(idx + 1)] + [0.0] * (self.dim - 1) for idx, _ in enumerate(texts)]


def _build_test_client() -> TestClient:
    loaded_names: List[str] = []

    def fake_loader(model_name: str, _device: str, _trust_remote: bool) -> Any:
        loaded_names.append(model_name)
        return _FakeSentenceTransformer(dim=8)

    mgr = WorkerModelManager(
        allowed_models=["BAAI/bge-m3", "BAAI/bge-small-en-v1.5"],
        max_loaded_models=1,
        device="cpu",
        model_loader=fake_loader,
    )
    app = create_worker_app(model_manager=mgr, api_key="worker-test-secret")
    client = TestClient(app)
    client.loaded_names = loaded_names  # type: ignore[attr-defined]
    return client


def test_worker_health_auth_allowlist_and_embeddings() -> None:
    client = _build_test_client()

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"
    assert health.json()["device"] == "cpu"

    assert client.get("/v1/models").status_code == 401
    assert client.post("/v1/embeddings", json={"model": "BAAI/bge-m3", "input": ["hi"]}).status_code == 401

    auth_headers = {"X-Embedding-Compute-Key": "worker-test-secret"}
    models_resp = client.get("/v1/models", headers=auth_headers)
    assert models_resp.status_code == 200
    assert [m["id"] for m in models_resp.json()["data"]] == [
        "BAAI/bge-m3",
        "BAAI/bge-small-en-v1.5",
    ]

    forbidden = client.post(
        "/v1/embeddings",
        headers=auth_headers,
        json={"model": "evil/unlisted-model", "input": ["hi"]},
    )
    assert forbidden.status_code == 403

    bad_empty = client.post(
        "/v1/embeddings",
        headers=auth_headers,
        json={"model": "BAAI/bge-m3", "input": []},
    )
    assert bad_empty.status_code == 400

    ok_resp = client.post(
        "/v1/embeddings",
        headers={"Authorization": "Bearer worker-test-secret"},
        json={"model": "BAAI/bge-m3", "input": ["hello", "world"], "dimensions": 4},
    )
    assert ok_resp.status_code == 200
    body = ok_resp.json()
    assert body["model"] == "BAAI/bge-m3"
    assert len(body["data"]) == 2
    assert all(len(item["embedding"]) == 4 for item in body["data"])

    # Trigger LRU eviction (max_loaded_models=1) by loading second allowlisted model.
    second_resp = client.post(
        "/v1/embeddings",
        headers=auth_headers,
        json={"model": "BAAI/bge-small-en-v1.5", "input": "single"},
    )
    assert second_resp.status_code == 200
    assert client.loaded_names == ["BAAI/bge-m3", "BAAI/bge-small-en-v1.5"]  # type: ignore[attr-defined]
    assert client.get("/health").json()["loaded_models"] == ["BAAI/bge-small-en-v1.5"]
