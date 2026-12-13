"""RunPod Serverless handler wrapping VectraForge's WorkerModelManager."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional

from app import WorkerModelManager

_manager = WorkerModelManager()


async def _handle_async(job: Dict[str, Any]) -> Dict[str, Any]:
    job_input = job.get("input") or {}
    model = str(job_input.get("model") or "BAAI/bge-m3").strip()
    raw_input = job_input.get("input")
    texts: List[str] = [raw_input] if isinstance(raw_input, str) else list(raw_input or [])
    if not texts:
        return {"error": "input must contain at least one text."}

    raw_dim = job_input.get("dimensions")
    dimensions: Optional[int] = int(raw_dim) if raw_dim is not None else None
    vectors = await _manager.encode(model, texts, dimensions=dimensions)
    return {
        "object": "list",
        "model": model,
        "data": [
            {"object": "embedding", "index": idx, "embedding": vec}
            for idx, vec in enumerate(vectors)
        ],
    }


def handler(job: Dict[str, Any]) -> Dict[str, Any]:
    """RunPod serverless synchronous entrypoint."""
    return asyncio.run(_handle_async(job))


if __name__ == "__main__":
    import runpod  # type: ignore[import-not-found]

    runpod.serverless.start({"handler": handler})
