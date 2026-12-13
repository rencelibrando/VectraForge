"""E3: RunPod Serverless v2 & OpenAI-compatible RunPod GPU worker adapter."""

from __future__ import annotations

import re
import time
from typing import Any, Dict, List, Literal, Optional

from schemas.contracts import EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.ports.embedding_compute import EmbeddingComputeError

_RUNPOD_TRAILING_ACTION_RE = re.compile(r"/(runsync|run|status(?:/[^/]+)?)/?$")


class RunPodServerlessComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Adapter supporting RunPod /runsync + /status polling and RunPod OpenAI-compat mode."""

    provider_key: str = "runpod_serverless"

    def _normalize_runpod_base(self, endpoint_url: str) -> str:
        clean = endpoint_url.strip().rstrip("/")
        return _RUNPOD_TRAILING_ACTION_RE.sub("", clean)

    def _extract_runpod_vectors(
        self,
        output: Any,
        *,
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        if isinstance(output, dict):
            if "data" in output:
                return parse_vector_matrix(output["data"], provider=self.provider_key, target_id=target.id)
            if "embeddings" in output:
                return parse_vector_matrix(output["embeddings"], provider=self.provider_key, target_id=target.id)
            if "vectors" in output:
                return parse_vector_matrix(output["vectors"], provider=self.provider_key, target_id=target.id)
        return parse_vector_matrix(output, provider=self.provider_key, target_id=target.id)

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        wire_format = str(target.provider_config.get("wire_format") or "runpod").strip().lower()
        if wire_format == "openai":
            clean = target.endpoint_url.strip().rstrip("/")
            if clean.endswith("/embeddings"):
                url = clean
            elif clean.endswith("/v1"):
                url = f"{clean}/embeddings"
            else:
                url = f"{clean}/openai/v1/embeddings"
            body = await self._request_json(
                "POST",
                url,
                target=target,
                json_body={"model": remote_model_id, "input": texts},
            )
            vectors = parse_vector_matrix(body, provider=self.provider_key, target_id=target.id)
            if len(vectors) != len(texts):
                raise EmbeddingComputeError(
                    "PROVIDER_BAD_RESPONSE",
                    f"Expected {len(texts)} vectors from RunPod OpenAI endpoint, got {len(vectors)}.",
                    status_code=502,
                    retryable=False,
                    target_id=target.id,
                )
            return vectors

        base = self._normalize_runpod_base(target.endpoint_url)
        runsync_url = f"{base}/runsync"
        input_payload: Dict[str, Any] = {
            "model": remote_model_id,
            "input": texts,
            "mode": mode,
        }
        if target_dim is not None and bool(target.provider_config.get("send_dimensions", False)):
            input_payload["dimensions"] = int(target_dim)

        resp_body = await self._request_json(
            "POST",
            runsync_url,
            target=target,
            json_body={"input": input_payload},
        )
        if not isinstance(resp_body, dict):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                "RunPod /runsync response must be a JSON object.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )

        status = str(resp_body.get("status") or "").strip().upper()
        if status == "COMPLETED" or ("output" in resp_body and not status):
            vectors = self._extract_runpod_vectors(resp_body.get("output"), target=target)
            if len(vectors) != len(texts):
                raise EmbeddingComputeError(
                    "PROVIDER_BAD_RESPONSE",
                    f"Expected {len(texts)} vectors from RunPod output, got {len(vectors)}.",
                    status_code=502,
                    retryable=False,
                    target_id=target.id,
                )
            return vectors

        if status in ("IN_QUEUE", "IN_PROGRESS"):
            job_id = str(resp_body.get("id") or "").strip()
            if not job_id:
                raise EmbeddingComputeError(
                    "PROVIDER_BAD_RESPONSE",
                    "RunPod returned queued status without a job id.",
                    status_code=502,
                    retryable=True,
                    target_id=target.id,
                )
            poll_ms = max(100, min(5000, int(target.provider_config.get("poll_interval_ms") or 500)))
            max_wait = float(
                target.provider_config.get("max_wait_seconds") or target.read_timeout_seconds
            )
            deadline = time.monotonic() + max(5.0, max_wait)
            status_url = f"{base}/status/{job_id}"

            while time.monotonic() < deadline:
                await self._sleep_fn(poll_ms / 1000.0)
                polled = await self._request_json("GET", status_url, target=target)
                if not isinstance(polled, dict):
                    continue
                polled_status = str(polled.get("status") or "").strip().upper()
                if polled_status == "COMPLETED":
                    vectors = self._extract_runpod_vectors(polled.get("output"), target=target)
                    if len(vectors) != len(texts):
                        raise EmbeddingComputeError(
                            "PROVIDER_BAD_RESPONSE",
                            f"Expected {len(texts)} vectors from RunPod status output, got {len(vectors)}.",
                            status_code=502,
                            retryable=False,
                            target_id=target.id,
                        )
                    return vectors
                if polled_status in ("FAILED", "CANCELLED", "TIMED_OUT"):
                    err_detail = str(polled.get("error") or polled_status)
                    raise EmbeddingComputeError(
                        "RUNPOD_JOB_FAILED",
                        f"RunPod job {job_id} ended with {polled_status}: {err_detail}",
                        status_code=502,
                        retryable=True,
                        target_id=target.id,
                    )

            raise EmbeddingComputeError(
                "PROVIDER_TIMEOUT",
                f"RunPod job {job_id} did not complete within {max_wait:.0f}s.",
                status_code=504,
                retryable=True,
                target_id=target.id,
            )

        err_msg = str(resp_body.get("error") or status or "Unknown RunPod error")
        raise EmbeddingComputeError(
            "RUNPOD_JOB_FAILED",
            f"RunPod compute request failed: {err_msg}",
            status_code=502,
            retryable=True,
            target_id=target.id,
        )
