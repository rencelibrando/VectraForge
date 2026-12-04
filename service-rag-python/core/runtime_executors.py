"""CPU runtime tuning, isolated CPU thread executor, priority inference gate, and request context."""

from __future__ import annotations

import asyncio
import contextvars
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Callable, Dict, Literal, Optional, TypeVar

from core.config import (
    CPU_EXECUTOR_MAX_WORKERS,
    TORCH_NUM_INTEROP_THREADS,
    TORCH_NUM_THREADS,
    resolve_embedding_device,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")

request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="")

_executor_lock = threading.Lock()
_cpu_executor: Optional[ThreadPoolExecutor] = None
_cpu_runtime_configured = False


def resolve_torch_thread_count() -> int:
    """Choose a bounded PyTorch intra-op thread count that avoids CPU oversubscription."""
    configured = int(os.getenv("TORCH_NUM_THREADS", str(TORCH_NUM_THREADS)) or "0")
    if configured > 0:
        return configured
    cpu_count = os.cpu_count() or 2
    return max(1, min(4, cpu_count // 2))


def configure_cpu_runtime() -> Dict[str, Any]:
    """Apply process-level CPU threading and tqdm/tokenizer hygiene during app startup."""
    global _cpu_runtime_configured
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TQDM_DISABLE", "1")

    device = resolve_embedding_device()
    torch_threads = resolve_torch_thread_count()
    interop_threads = max(
        1, int(os.getenv("TORCH_NUM_INTEROP_THREADS", str(TORCH_NUM_INTEROP_THREADS)))
    )

    if device == "cpu":
        os.environ.setdefault("OMP_NUM_THREADS", str(torch_threads))
        os.environ.setdefault("MKL_NUM_THREADS", str(torch_threads))

    applied_torch = False
    if device == "cpu":
        try:
            import torch

            torch.set_num_threads(torch_threads)
            try:
                torch.set_num_interop_threads(interop_threads)
            except RuntimeError:
                pass
            applied_torch = True
        except Exception as exc:
            logger.debug("Skipped torch thread configuration: %s", exc)

    _cpu_runtime_configured = True
    info = {
        "device": device,
        "torch_num_threads": torch_threads,
        "torch_num_interop_threads": interop_threads,
        "torch_configured": applied_torch,
        "cpu_executor_workers": max(
            1, int(os.getenv("CPU_EXECUTOR_MAX_WORKERS", str(CPU_EXECUTOR_MAX_WORKERS)))
        ),
    }
    logger.info(
        "Configured Python runtime (device=%s, torch_threads=%d, interop=%d, cpu_workers=%d)",
        info["device"],
        info["torch_num_threads"],
        info["torch_num_interop_threads"],
        info["cpu_executor_workers"],
    )
    return info


def get_cpu_executor() -> ThreadPoolExecutor:
    """Return a dedicated bounded executor for CPU-heavy embedding, reranking, and parsing."""
    global _cpu_executor
    if _cpu_executor is not None:
        return _cpu_executor

    with _executor_lock:
        if _cpu_executor is None:
            workers = max(
                1, int(os.getenv("CPU_EXECUTOR_MAX_WORKERS", str(CPU_EXECUTOR_MAX_WORKERS)))
            )
            _cpu_executor = ThreadPoolExecutor(
                max_workers=workers,
                thread_name_prefix="rag-cpu",
            )
        return _cpu_executor


def shutdown_cpu_executor() -> None:
    """Shut down the dedicated CPU thread pool cleanly on application exit."""
    global _cpu_executor
    with _executor_lock:
        if _cpu_executor is not None:
            _cpu_executor.shutdown(wait=False, cancel_futures=True)
            _cpu_executor = None


async def run_cpu(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """Run CPU-bound synchronous work on the dedicated bounded CPU executor."""
    loop = asyncio.get_running_loop()
    executor = get_cpu_executor()
    if kwargs:
        return await loop.run_in_executor(executor, lambda: fn(*args, **kwargs))
    return await loop.run_in_executor(executor, fn, *args)


class LocalCpuInferenceGate:
    """Priority-aware gate so live interactive queries preempt background ingestion on CPU."""

    def __init__(self, max_concurrent: int = 1) -> None:
        self._max_concurrent = max(1, int(max_concurrent))
        self._active = 0
        self._high_waiters = 0
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._cond: Optional[asyncio.Condition] = None

    def _get_condition(self) -> asyncio.Condition:
        running_loop = asyncio.get_running_loop()
        if self._cond is None or self._loop is not running_loop:
            self._loop = running_loop
            self._cond = asyncio.Condition()
            self._active = 0
            self._high_waiters = 0
        return self._cond

    @asynccontextmanager
    async def acquire(
        self, priority: Literal["high", "low"] = "high"
    ) -> AsyncIterator[None]:
        """Acquire a CPU inference slot, letting high-priority interactive queries go first."""
        cond = self._get_condition()
        is_high = priority == "high"
        async with cond:
            if is_high:
                self._high_waiters += 1
            try:
                while self._active >= self._max_concurrent or (
                    not is_high and self._high_waiters > 0
                ):
                    await cond.wait()
            finally:
                if is_high:
                    self._high_waiters = max(0, self._high_waiters - 1)
            self._active += 1
        try:
            yield
        finally:
            async with cond:
                self._active = max(0, self._active - 1)
                cond.notify_all()


local_cpu_inference_gate = LocalCpuInferenceGate(max_concurrent=1)
