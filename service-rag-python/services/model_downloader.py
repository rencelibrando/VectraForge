"""On-demand Hugging Face local embedding model downloader with live progress tracking."""

from __future__ import annotations

import asyncio
import logging
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    default_embedding_catalog_registry,
    get_hf_hub_cache_dir,
    is_hf_model_cached,
    is_hf_offline_mode,
    is_remote_code_allowed,
)

logger = logging.getLogger(__name__)

SnapshotDownloaderFn = Callable[[str, Path], str]
DownloadStatus = Literal["downloading", "completed", "error"]

_DOWNLOAD_LOCKS: Dict[str, asyncio.Lock] = {}
_PROGRESS_LOCK = threading.Lock()
_PROGRESS_STATES: Dict[str, "DownloadProgressState"] = {}
_ACTIVE_TASKS: Dict[str, asyncio.Task] = {}
_COMPLETED_TTL_SECONDS = 300.0


class ModelDownloadError(Exception):
    """Typed domain error raised when a local model download cannot proceed."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = int(status_code)
        self.code = str(code)
        self.message = str(message)


class LocalModelDownloadRequest(BaseModel):
    """Validated payload for POST /models/download."""

    model_config = ConfigDict(extra="forbid")

    model_id: str = Field(min_length=1, max_length=200)
    background: bool = False


class LocalModelDownloadResponse(BaseModel):
    """Result returned by POST /models/download."""

    model_config = ConfigDict(extra="forbid")

    model_id: str
    model_name: str
    status: DownloadStatus = "completed"
    is_downloaded: bool
    already_cached: bool
    download_ms: int = Field(ge=0)
    cache_dir: str


class LocalModelDeleteResponse(BaseModel):
    """Result returned by DELETE /models/cache."""

    model_config = ConfigDict(extra="forbid")

    model_id: str
    model_name: str
    is_downloaded: bool
    already_deleted: bool
    freed_bytes: int = Field(ge=0)


class DownloadProgressState(BaseModel):
    """Live progress snapshot for a local embedding model download."""

    model_config = ConfigDict(extra="forbid")

    model_id: str
    model_name: str
    status: DownloadStatus
    progress_percent: int = Field(ge=0, le=100)
    downloaded_bytes: int = Field(ge=0)
    total_bytes: int = Field(ge=0)
    files_completed: int = Field(ge=0)
    total_files: int = Field(ge=0)
    message: str
    elapsed_ms: int = Field(ge=0)
    error: Optional[str] = None
    updated_at: float = 0.0


def _get_model_lock(model_name: str) -> asyncio.Lock:
    lock = _DOWNLOAD_LOCKS.get(model_name)
    if lock is None:
        lock = asyncio.Lock()
        _DOWNLOAD_LOCKS[model_name] = lock
    return lock


def _set_progress(
    model_id: str,
    *,
    model_name: str,
    status: DownloadStatus,
    progress_percent: int,
    downloaded_bytes: int = 0,
    total_bytes: int = 0,
    files_completed: int = 0,
    total_files: int = 0,
    message: str = "",
    started_at: float,
    error: Optional[str] = None,
) -> DownloadProgressState:
    now = time.monotonic()
    state = DownloadProgressState(
        model_id=model_id,
        model_name=model_name,
        status=status,
        progress_percent=max(0, min(100, int(progress_percent))),
        downloaded_bytes=max(0, int(downloaded_bytes)),
        total_bytes=max(0, int(total_bytes)),
        files_completed=max(0, int(files_completed)),
        total_files=max(0, int(total_files)),
        message=message,
        elapsed_ms=max(0, int((now - started_at) * 1000)),
        error=error,
        updated_at=now,
    )
    with _PROGRESS_LOCK:
        _PROGRESS_STATES[model_id] = state
    return state


def get_download_progress_list(model_id: Optional[str] = None) -> List[DownloadProgressState]:
    """Return active and recently completed download progress states."""
    now = time.monotonic()
    with _PROGRESS_LOCK:
        stale_keys = [
            key
            for key, st in _PROGRESS_STATES.items()
            if st.status != "downloading" and (now - st.updated_at) > _COMPLETED_TTL_SECONDS
        ]
        for key in stale_keys:
            _PROGRESS_STATES.pop(key, None)

        if model_id:
            clean = model_id.strip()
            item = _PROGRESS_STATES.get(clean)
            if item is None:
                return []
            if item.status == "downloading":
                elapsed = max(0, int((now - (item.updated_at - item.elapsed_ms / 1000.0)) * 1000))
                return [item.model_copy(update={"elapsed_ms": elapsed})]
            return [item]

        items = list(_PROGRESS_STATES.values())

    items.sort(key=lambda s: (0 if s.status == "downloading" else 1, -s.updated_at))
    return items


def clear_download_progress_for_tests() -> None:
    """Clear in-memory progress state (test helper)."""
    with _PROGRESS_LOCK:
        _PROGRESS_STATES.clear()
    _ACTIVE_TASKS.clear()


def _build_hf_progress_tqdm(model_id: str, model_name: str, started_at: float):
    """Build a tqdm-compatible tracker class for huggingface_hub.snapshot_download."""
    tracker_lock = threading.Lock()
    stats: Dict[str, int] = {
        "transfer_bytes": 0,
        "transfer_total": 0,
        "reconstruct_bytes": 0,
        "reconstruct_total": 0,
        "files_completed": 0,
        "total_files": 0,
    }

    def _emit_locked(message: str) -> None:
        total_bytes = max(stats["transfer_total"], stats["reconstruct_total"])
        downloaded_bytes = min(
            total_bytes if total_bytes > 0 else stats["transfer_bytes"],
            max(stats["transfer_bytes"], stats["reconstruct_bytes"]),
        )
        total_files = stats["total_files"]
        files_completed = min(total_files, stats["files_completed"]) if total_files > 0 else 0

        if total_bytes > 0:
            pct = min(99, int((downloaded_bytes / total_bytes) * 100))
        elif total_files > 0:
            pct = min(99, int((files_completed / total_files) * 100))
        else:
            pct = 0

        _set_progress(
            model_id,
            model_name=model_name,
            status="downloading",
            progress_percent=pct,
            downloaded_bytes=downloaded_bytes,
            total_bytes=total_bytes,
            files_completed=files_completed,
            total_files=total_files,
            message=message,
            started_at=started_at,
        )

    class _TrackerTqdm:
        def __init__(self, *args, **kwargs) -> None:
            self._name = str(kwargs.get("name") or "")
            self._unit = str(kwargs.get("unit") or "")
            self._desc = str(kwargs.get("desc") or "")
            self.n = int(kwargs.get("initial") or 0)
            self.total = int(kwargs.get("total") or 0)
            self._is_transfer = self._name == "huggingface_hub.snapshot_download.transfer"
            self._is_reconstruct = self._name == "huggingface_hub.snapshot_download"
            self._is_files = (
                not self._is_transfer
                and not self._is_reconstruct
                and self._unit != "B"
            )
            with tracker_lock:
                if self._is_transfer:
                    stats["transfer_total"] = max(stats["transfer_total"], self.total)
                elif self._is_reconstruct:
                    stats["reconstruct_total"] = max(stats["reconstruct_total"], self.total)
                elif self._is_files:
                    stats["total_files"] = max(stats["total_files"], self.total)
                _emit_locked(self._desc or f"Downloading {model_name}...")

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback) -> None:
            self.close()

        def __iter__(self):
            return iter(())

        def update(self, n: int | float | None = 1) -> None:
            delta = int(n or 0)
            if delta == 0:
                return
            self.n += delta
            with tracker_lock:
                if self._is_transfer:
                    stats["transfer_bytes"] = max(0, self.n)
                    stats["transfer_total"] = max(stats["transfer_total"], int(self.total or 0))
                elif self._is_reconstruct:
                    stats["reconstruct_bytes"] = max(0, self.n)
                    stats["reconstruct_total"] = max(
                        stats["reconstruct_total"], int(self.total or 0)
                    )
                elif self._is_files:
                    stats["files_completed"] = max(0, self.n)
                    stats["total_files"] = max(stats["total_files"], int(self.total or 0))
                _emit_locked(self._desc or f"Downloading {model_name}...")

        def refresh(self) -> None:
            with tracker_lock:
                if self._is_transfer:
                    stats["transfer_total"] = max(stats["transfer_total"], int(self.total or 0))
                elif self._is_reconstruct:
                    stats["reconstruct_total"] = max(
                        stats["reconstruct_total"], int(self.total or 0)
                    )
                elif self._is_files:
                    stats["total_files"] = max(stats["total_files"], int(self.total or 0))
                _emit_locked(self._desc or f"Downloading {model_name}...")

        def set_description(self, desc: str | None = None, refresh: bool = True) -> None:
            if desc:
                self._desc = str(desc)
            if refresh:
                self.refresh()

        def set_description_str(self, desc: str | None = None, refresh: bool = True) -> None:
            self.set_description(desc, refresh=refresh)

        def set_postfix_str(self, _s: str = "", refresh: bool = False) -> None:
            if refresh:
                self.refresh()

        def close(self) -> None:
            pass

    return _TrackerTqdm


def _default_snapshot_downloader(
    model_name: str,
    cache_dir: Path,
    *,
    model_id: Optional[str] = None,
    started_at: Optional[float] = None,
) -> str:
    from huggingface_hub import snapshot_download

    cache_dir.mkdir(parents=True, exist_ok=True)
    kwargs: dict = {
        "repo_id": model_name,
        "cache_dir": cache_dir,
        "local_files_only": False,
    }
    if model_id and started_at is not None:
        kwargs["tqdm_class"] = _build_hf_progress_tqdm(model_id, model_name, started_at)
    return str(snapshot_download(**kwargs))


async def _validate_download_target(
    model_id: str,
    *,
    catalog_registry: EmbeddingCatalogRegistry,
    cache_dir: Path,
):
    clean_id = (model_id or "").strip()
    if not clean_id:
        raise ModelDownloadError(400, "INVALID_MODEL_ID", "model_id must be non-empty.")

    try:
        spec = await catalog_registry.get_spec(clean_id)
    except KeyError as exc:
        raise ModelDownloadError(
            404,
            "MODEL_NOT_FOUND",
            f"Unknown or disabled embedding model '{clean_id}'.",
        ) from exc

    if spec.deployment_type != "local":
        raise ModelDownloadError(
            400,
            "NOT_LOCAL_MODEL",
            f"Model '{spec.id}' uses '{spec.deployment_type}' and does not require local download.",
        )

    if spec.requires_remote_code and not is_remote_code_allowed():
        raise ModelDownloadError(
            403,
            "REMOTE_CODE_DISABLED",
            "Downloading this model requires ALLOW_TRUST_REMOTE_CODE_MODELS=true in Runtime & Queue.",
        )

    if not is_hf_model_cached(spec.model_name, cache_dir=cache_dir) and is_hf_offline_mode():
        raise ModelDownloadError(
            409,
            "OFFLINE_MODE_ENABLED",
            "Hugging Face offline mode is enabled. Disable Offline Mode in Settings -> Runtime & Queue to download models.",
        )
    return spec


async def _execute_download(
    spec,
    *,
    resolved_cache_dir: Path,
    downloader_fn: Optional[SnapshotDownloaderFn],
    started_at: float,
) -> LocalModelDownloadResponse:
    lock = _get_model_lock(spec.model_name)
    async with lock:
        if is_hf_model_cached(spec.model_name, cache_dir=resolved_cache_dir):
            _set_progress(
                spec.id,
                model_name=spec.model_name,
                status="completed",
                progress_percent=100,
                message=f"{spec.model_name} is cached locally.",
                started_at=started_at,
            )
            return LocalModelDownloadResponse(
                model_id=spec.id,
                model_name=spec.model_name,
                status="completed",
                is_downloaded=True,
                already_cached=True,
                download_ms=0,
                cache_dir=str(resolved_cache_dir),
            )

        if is_hf_offline_mode():
            msg = "Hugging Face offline mode is enabled. Disable Offline Mode in Settings -> Runtime & Queue to download models."
            _set_progress(
                spec.id,
                model_name=spec.model_name,
                status="error",
                progress_percent=0,
                message=msg,
                started_at=started_at,
                error=msg,
            )
            raise ModelDownloadError(409, "OFFLINE_MODE_ENABLED", msg)

        _set_progress(
            spec.id,
            model_name=spec.model_name,
            status="downloading",
            progress_percent=0,
            message=f"Connecting to Hugging Face for {spec.model_name}...",
            started_at=started_at,
        )
        logger.info(
            "Downloading local embedding model '%s' into %s",
            spec.model_name,
            resolved_cache_dir,
        )
        try:
            if downloader_fn is not None:
                await asyncio.to_thread(downloader_fn, spec.model_name, resolved_cache_dir)
            else:
                await asyncio.to_thread(
                    _default_snapshot_downloader,
                    spec.model_name,
                    resolved_cache_dir,
                    model_id=spec.id,
                    started_at=started_at,
                )
        except Exception as exc:
            err_msg = f"Failed to download '{spec.model_name}' from Hugging Face: {exc}"
            logger.warning("Failed to download model '%s': %s", spec.model_name, exc)
            _set_progress(
                spec.id,
                model_name=spec.model_name,
                status="error",
                progress_percent=0,
                message=err_msg,
                started_at=started_at,
                error=err_msg,
            )
            raise ModelDownloadError(502, "DOWNLOAD_FAILED", err_msg) from exc

        elapsed_ms = max(0, int((time.monotonic() - started_at) * 1000))
        if not is_hf_model_cached(spec.model_name, cache_dir=resolved_cache_dir):
            err_msg = (
                f"Download finished for '{spec.model_name}' but no cached snapshot was found on disk."
            )
            _set_progress(
                spec.id,
                model_name=spec.model_name,
                status="error",
                progress_percent=0,
                message=err_msg,
                started_at=started_at,
                error=err_msg,
            )
            raise ModelDownloadError(502, "DOWNLOAD_INCOMPLETE", err_msg)

        with _PROGRESS_LOCK:
            prev = _PROGRESS_STATES.get(spec.id)
        _set_progress(
            spec.id,
            model_name=spec.model_name,
            status="completed",
            progress_percent=100,
            downloaded_bytes=prev.total_bytes or prev.downloaded_bytes if prev else 0,
            total_bytes=prev.total_bytes if prev else 0,
            files_completed=prev.total_files or prev.files_completed if prev else 0,
            total_files=prev.total_files if prev else 0,
            message=f"Downloaded {spec.model_name}.",
            started_at=started_at,
        )
        logger.info(
            "Downloaded local embedding model '%s' in %dms",
            spec.model_name,
            elapsed_ms,
        )
        return LocalModelDownloadResponse(
            model_id=spec.id,
            model_name=spec.model_name,
            status="completed",
            is_downloaded=True,
            already_cached=False,
            download_ms=elapsed_ms,
            cache_dir=str(resolved_cache_dir),
        )


async def download_local_embedding_model(
    model_id: str,
    *,
    catalog_registry: EmbeddingCatalogRegistry = default_embedding_catalog_registry,
    downloader_fn: Optional[SnapshotDownloaderFn] = None,
    cache_dir: Optional[Path] = None,
    background: bool = False,
) -> LocalModelDownloadResponse:
    """Download a catalogued local Hugging Face embedding model into the hub cache."""
    resolved_cache_dir = cache_dir or get_hf_hub_cache_dir()
    spec = await _validate_download_target(
        model_id,
        catalog_registry=catalog_registry,
        cache_dir=resolved_cache_dir,
    )
    started_at = time.monotonic()

    if background:
        if is_hf_model_cached(spec.model_name, cache_dir=resolved_cache_dir):
            _set_progress(
                spec.id,
                model_name=spec.model_name,
                status="completed",
                progress_percent=100,
                message=f"{spec.model_name} is already cached locally.",
                started_at=started_at,
            )
            return LocalModelDownloadResponse(
                model_id=spec.id,
                model_name=spec.model_name,
                status="completed",
                is_downloaded=True,
                already_cached=True,
                download_ms=0,
                cache_dir=str(resolved_cache_dir),
            )

        existing_task = _ACTIVE_TASKS.get(spec.id)
        if existing_task is not None and not existing_task.done():
            return LocalModelDownloadResponse(
                model_id=spec.id,
                model_name=spec.model_name,
                status="downloading",
                is_downloaded=False,
                already_cached=False,
                download_ms=0,
                cache_dir=str(resolved_cache_dir),
            )

        _set_progress(
            spec.id,
            model_name=spec.model_name,
            status="downloading",
            progress_percent=0,
            message=f"Starting download for {spec.model_name}...",
            started_at=started_at,
        )

        async def _bg_runner() -> None:
            try:
                await _execute_download(
                    spec,
                    resolved_cache_dir=resolved_cache_dir,
                    downloader_fn=downloader_fn,
                    started_at=started_at,
                )
            except ModelDownloadError:
                pass
            except Exception as exc:
                logger.warning("Unexpected background download error for %s: %s", spec.id, exc)
            finally:
                _ACTIVE_TASKS.pop(spec.id, None)

        _ACTIVE_TASKS[spec.id] = asyncio.create_task(_bg_runner())
        return LocalModelDownloadResponse(
            model_id=spec.id,
            model_name=spec.model_name,
            status="downloading",
            is_downloaded=False,
            already_cached=False,
            download_ms=0,
            cache_dir=str(resolved_cache_dir),
        )

    return await _execute_download(
        spec,
        resolved_cache_dir=resolved_cache_dir,
        downloader_fn=downloader_fn,
        started_at=started_at,
    )


def _compute_dir_size_bytes(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for root, _dirs, files in path.walk() if hasattr(path, "walk") else []:
        for fname in files:
            try:
                fpath = root / fname
                if not fpath.is_symlink():
                    total += fpath.stat().st_size
            except OSError:
                continue
    if not hasattr(path, "walk"):
        import os

        for dirpath, _dirnames, filenames in os.walk(path, followlinks=False):
            for fname in filenames:
                try:
                    fpath = Path(dirpath) / fname
                    if not fpath.is_symlink():
                        total += fpath.stat().st_size
                except OSError:
                    continue
    return total


def _remove_cached_repo_sync(repo_dir: Path, locks_dir: Path) -> int:
    freed = _compute_dir_size_bytes(repo_dir)
    if repo_dir.exists():
        shutil.rmtree(repo_dir)
    if locks_dir.exists():
        shutil.rmtree(locks_dir, ignore_errors=True)
    return freed


async def delete_local_embedding_model(
    model_id: str,
    *,
    catalog_registry: EmbeddingCatalogRegistry = default_embedding_catalog_registry,
    cache_dir: Optional[Path] = None,
    embedder: Optional[Any] = None,
) -> LocalModelDeleteResponse:
    """Delete a cached local Hugging Face embedding model from disk and evict memory."""
    clean_id = (model_id or "").strip()
    if not clean_id:
        raise ModelDownloadError(400, "INVALID_MODEL_ID", "model_id must be non-empty.")

    try:
        spec = await catalog_registry.get_spec(clean_id)
    except KeyError as exc:
        raise ModelDownloadError(
            404,
            "MODEL_NOT_FOUND",
            f"Unknown or disabled embedding model '{clean_id}'.",
        ) from exc

    if spec.deployment_type != "local":
        raise ModelDownloadError(
            400,
            "NOT_LOCAL_MODEL",
            f"Model '{spec.id}' uses '{spec.deployment_type}' and has no local disk cache.",
        )

    lock = _get_model_lock(spec.model_name)
    active_task = _ACTIVE_TASKS.get(spec.id)
    if lock.locked() or (active_task is not None and not active_task.done()):
        raise ModelDownloadError(
            409,
            "DOWNLOAD_IN_PROGRESS",
            f"Cannot delete '{spec.model_name}' while a download is in progress.",
        )

    resolved_cache_dir = (cache_dir or get_hf_hub_cache_dir()).resolve()
    folder_name = f"models--{spec.model_name.strip().replace('/', '--')}"
    repo_dir = resolved_cache_dir / folder_name
    locks_dir = resolved_cache_dir / ".locks" / folder_name

    if repo_dir.exists():
        resolved_repo = repo_dir.resolve()
        if resolved_repo.parent != resolved_cache_dir:
            raise ModelDownloadError(
                400,
                "INVALID_CACHE_PATH",
                "Refusing to delete a cache directory outside the Hugging Face hub cache.",
            )

    async with lock:
        if embedder is not None and hasattr(embedder, "evict_local_model"):
            await embedder.evict_local_model(spec.model_name)

        if not repo_dir.exists():
            with _PROGRESS_LOCK:
                _PROGRESS_STATES.pop(spec.id, None)
            return LocalModelDeleteResponse(
                model_id=spec.id,
                model_name=spec.model_name,
                is_downloaded=False,
                already_deleted=True,
                freed_bytes=0,
            )

        try:
            freed_bytes = await asyncio.to_thread(_remove_cached_repo_sync, repo_dir, locks_dir)
        except Exception as exc:
            logger.warning("Failed to delete cached model '%s': %s", spec.model_name, exc)
            raise ModelDownloadError(
                500,
                "CACHE_DELETE_FAILED",
                f"Failed to delete cached files for '{spec.model_name}': {exc}",
            ) from exc

        with _PROGRESS_LOCK:
            _PROGRESS_STATES.pop(spec.id, None)

        logger.info(
            "Deleted cached local embedding model '%s' (freed %d bytes)",
            spec.model_name,
            freed_bytes,
        )
        return LocalModelDeleteResponse(
            model_id=spec.id,
            model_name=spec.model_name,
            is_downloaded=False,
            already_deleted=False,
            freed_bytes=freed_bytes,
        )
