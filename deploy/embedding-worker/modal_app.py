"""Modal serverless GPU web endpoint template for VectraForge embeddings."""

from __future__ import annotations

import os
from typing import Any, Dict

import modal  # type: ignore[import-not-found]

from app import EmbeddingsRequest, WorkerModelManager, _verify_api_key

APP_NAME = os.getenv("MODAL_APP_NAME", "vectraforge-embedding-worker")
GPU_TYPE = os.getenv("MODAL_GPU_TYPE", "L4")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        "fastapi>=0.110.0,<1.0.0",
        "pydantic>=2.6.0,<3.0.0",
        "torch>=2.2.0,<3.0.0",
        "sentence-transformers>=3.0.0,<4.0.0",
    )
    .add_local_file("app.py", remote_path="/root/app.py")
)

modal_app = modal.App(APP_NAME)
model_volume = modal.Volume.from_name("vectraforge-hf-cache", create_if_missing=True)


@modal_app.cls(
    image=image,
    gpu=GPU_TYPE,
    volumes={"/data/hf_cache": model_volume},
    scaledown_window=120,
    secrets=[modal.Secret.from_name("vectraforge-worker-secret")],
)
class EmbeddingWorkerService:
    @modal.enter()
    def startup(self) -> None:
        os.environ["HF_HOME"] = "/data/hf_cache"
        self.manager = WorkerModelManager(device="cuda")

    @modal.fastapi_endpoint(method="POST")
    async def embed(self, payload: EmbeddingsRequest, authorization: str = "") -> Dict[str, Any]:
        expected = os.getenv("EMBEDDING_WORKER_API_KEY", "").strip()
        _verify_api_key(authorization, None, expected)
        texts = [payload.input] if isinstance(payload.input, str) else list(payload.input)
        vectors = await self.manager.encode(payload.model, texts, dimensions=payload.dimensions)
        return {
            "object": "list",
            "model": payload.model,
            "data": [
                {"object": "embedding", "index": idx, "embedding": vec}
                for idx, vec in enumerate(vectors)
            ],
        }
