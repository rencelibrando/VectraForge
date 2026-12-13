"""Abstract Hexagonal port, registry, and circuit breaker for remote embedding compute."""

from __future__ import annotations

import os
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, Iterable, List, Literal, Optional

from schemas.contracts import (
    EmbeddingComputeCircuitStatus,
    EmbeddingComputeProbeResponse,
    EmbeddingComputeTargetConfig,
)


class EmbeddingComputeError(RuntimeError):
    """Normalized failure raised by remote embedding compute adapters or circuit breaker."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 502,
        retryable: bool = True,
        target_id: Optional[str] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.retryable = retryable
        self.target_id = target_id


class EmbeddingDimensionMismatchError(EmbeddingComputeError):
    """Raised when a remote compute target returns vectors with unexpected dimensions."""

    def __init__(
        self,
        message: str,
        *,
        target_id: Optional[str] = None,
    ) -> None:
        super().__init__(
            "EMBEDDING_DIMENSION_MISMATCH",
            message,
            status_code=502,
            retryable=False,
            target_id=target_id,
        )


class EmbeddingComputeUnavailableError(EmbeddingComputeError):
    """Raised when remote compute is unreachable, disabled, or circuit-opened under fail_closed."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "EMBEDDING_COMPUTE_UNAVAILABLE",
        status_code: int = 503,
        retryable: bool = True,
        target_id: Optional[str] = None,
    ) -> None:
        super().__init__(
            code,
            message,
            status_code=status_code,
            retryable=retryable,
            target_id=target_id,
        )


class BaseEmbeddingComputeProvider(ABC):
    """Hexagonal port for remote cloud GPU / serverless embedding compute providers."""

    provider_key: str

    @abstractmethod
    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        """Execute a single remote embedding batch and return raw or normalized vectors."""
        ...

    @abstractmethod
    async def probe(
        self,
        target: EmbeddingComputeTargetConfig,
        *,
        catalog_model_id: str,
        remote_model_id: str,
        expected_dim: int,
    ) -> EmbeddingComputeProbeResponse:
        """Probe endpoint health, cold-start latency, and returned vector dimension."""
        ...


class EmbeddingComputeRegistry:
    """OCP registry mapping compute provider keys to ``BaseEmbeddingComputeProvider`` instances."""

    def __init__(self) -> None:
        self._providers: Dict[str, BaseEmbeddingComputeProvider] = {}

    def register(self, provider: BaseEmbeddingComputeProvider) -> None:
        """Register a compute provider adapter by its ``provider_key``."""
        key = (provider.provider_key or "").strip().lower()
        if not key:
            raise ValueError("Embedding compute provider_key must be non-empty.")
        self._providers[key] = provider

    def get(self, provider_key: str) -> BaseEmbeddingComputeProvider:
        """Return the registered compute adapter for ``provider_key``."""
        key = (provider_key or "").strip().lower()
        adapter = self._providers.get(key)
        if adapter is None:
            raise ValueError(f"Unsupported embedding compute provider: '{provider_key}'.")
        return adapter

    def has(self, provider_key: str) -> bool:
        """Return True if ``provider_key`` is registered."""
        return (provider_key or "").strip().lower() in self._providers

    def list_providers(self) -> List[str]:
        """Return sorted list of registered provider keys."""
        return sorted(self._providers.keys())


@dataclass
class _CircuitRecord:
    state: Literal["closed", "open", "half_open"] = "closed"
    consecutive_failures: int = 0
    opened_at: float = 0.0
    half_open_in_flight: bool = False
    last_error: Optional[str] = None
    total_requests: int = 0
    total_failures: int = 0


class EmbeddingComputeCircuitBreaker:
    """Per-target circuit breaker protecting on-prem workers from hanging remote GPUs."""

    def __init__(
        self,
        *,
        failure_threshold: Optional[int] = None,
        cooldown_seconds: Optional[float] = None,
        clock_fn=None,
    ) -> None:
        raw_threshold = (
            failure_threshold
            if failure_threshold is not None
            else int(os.getenv("EMBEDDING_COMPUTE_CIRCUIT_FAILURE_THRESHOLD", "5"))
        )
        raw_cooldown = (
            cooldown_seconds
            if cooldown_seconds is not None
            else float(os.getenv("EMBEDDING_COMPUTE_CIRCUIT_COOLDOWN_SECONDS", "30"))
        )
        self.failure_threshold = max(1, int(raw_threshold))
        self.cooldown_seconds = max(1.0, float(raw_cooldown))
        self._clock = clock_fn or time.monotonic
        self._lock = threading.Lock()
        self._records: Dict[str, _CircuitRecord] = {}

    def allow_request(self, target_id: str) -> bool:
        """Return True if a request is permitted, transitioning open -> half_open after cooldown."""
        now = float(self._clock())
        with self._lock:
            rec = self._records.setdefault(target_id, _CircuitRecord())
            rec.total_requests += 1
            if rec.state == "closed":
                return True
            if rec.state == "open":
                if (now - rec.opened_at) >= self.cooldown_seconds:
                    rec.state = "half_open"
                    rec.half_open_in_flight = True
                    return True
                return False
            # half_open: permit one in-flight probe at a time.
            if not rec.half_open_in_flight:
                rec.half_open_in_flight = True
                return True
            return False

    def record_success(self, target_id: str) -> None:
        """Reset failures and close the circuit after a successful remote call."""
        with self._lock:
            rec = self._records.setdefault(target_id, _CircuitRecord())
            rec.state = "closed"
            rec.consecutive_failures = 0
            rec.opened_at = 0.0
            rec.half_open_in_flight = False
            rec.last_error = None

    def record_failure(self, target_id: str, error: str, *, retryable: bool = True) -> None:
        """Record a remote compute failure and open the circuit when threshold is reached."""
        now = float(self._clock())
        clean_err = (error or "Remote embedding compute failure.")[:280]
        with self._lock:
            rec = self._records.setdefault(target_id, _CircuitRecord())
            rec.total_failures += 1
            rec.last_error = clean_err
            if rec.state == "half_open":
                rec.half_open_in_flight = False
                if retryable:
                    rec.state = "open"
                    rec.opened_at = now
                    rec.consecutive_failures = self.failure_threshold
                else:
                    rec.state = "closed"
                    rec.consecutive_failures = 0
                return
            if not retryable:
                return
            rec.consecutive_failures += 1
            if rec.consecutive_failures >= self.failure_threshold:
                rec.state = "open"
                rec.opened_at = now
                rec.half_open_in_flight = False

    def get_status(self, target_id: str) -> EmbeddingComputeCircuitStatus:
        """Return a typed snapshot of the target circuit state."""
        now = float(self._clock())
        with self._lock:
            rec = self._records.get(target_id, _CircuitRecord())
            remaining = 0.0
            if rec.state == "open":
                remaining = max(0.0, round(self.cooldown_seconds - (now - rec.opened_at), 2))
            return EmbeddingComputeCircuitStatus(
                target_id=target_id,
                state=rec.state,
                consecutive_failures=rec.consecutive_failures,
                cooldown_remaining_seconds=remaining,
                last_error=rec.last_error,
                total_requests=rec.total_requests,
                total_failures=rec.total_failures,
            )

    def list_statuses(self, target_ids: Iterable[str]) -> List[EmbeddingComputeCircuitStatus]:
        """Return circuit statuses for all requested target IDs."""
        return [self.get_status(tid) for tid in target_ids]

    def reset(self, target_id: Optional[str] = None) -> None:
        """Reset one target circuit or all recorded circuits."""
        with self._lock:
            if target_id is None:
                self._records.clear()
            else:
                self._records.pop(target_id, None)
