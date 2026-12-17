"""Orchestrator for Platform Owner remote cloud embedding compute offload."""

from __future__ import annotations

import asyncio
import logging
import math
import threading
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence, Tuple

import httpx
from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.db import get_db_connection, run_db
from schemas.contracts import (
    EmbeddingComputeFallbackPolicy,
    EmbeddingComputeMode,
    EmbeddingComputeProbeRequest,
    EmbeddingComputeProbeResponse,
    EmbeddingComputeRouteConfig,
    EmbeddingComputeStatusResponse,
    EmbeddingComputeTargetConfig,
    EmbeddingExecutionPolicy,
    EmbeddingModelSpec,
    WorkspaceEmbeddingComputeMode,
)
from services.adapters.embedding_compute import build_default_embedding_compute_registry
from services.adapters.llm_providers.base import redact_secret
from services.crypto import CryptoError, decrypt_secret
from services.ports.embedding_compute import (
    EmbeddingComputeCircuitBreaker,
    EmbeddingComputeError,
    EmbeddingComputeRegistry,
    EmbeddingComputeUnavailableError,
    EmbeddingDimensionMismatchError,
)
from services.ssrf import SSRFError, resolve_and_validate_url_async

logger = logging.getLogger(__name__)

EMBEDDING_COMPUTE_AAD_PREFIX = "platform_embedding_compute_target:"
WORKSPACE_EMBEDDING_COMPUTE_AAD_PREFIX = "workspace_embedding_compute_target:"


def _l2_normalize(vec: Sequence[float]) -> List[float]:
    floats = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in floats))
    if norm <= 0.0:
        return floats
    return [x / norm for x in floats]


def _coerce_dict(val: Any) -> Dict[str, Any]:
    return dict(val) if isinstance(val, dict) else {}


def _coerce_str_dict(val: Any) -> Dict[str, str]:
    if not isinstance(val, dict):
        return {}
    return {str(k): str(v) for k, v in val.items() if k is not None and v is not None}


@dataclass(frozen=True)
class OffloadResolution:
    """Resolved offload plan for a catalog ``EmbeddingModelSpec``."""

    should_offload: bool
    target: Optional[EmbeddingComputeTargetConfig] = None
    remote_model_id: Optional[str] = None
    unavailable_reason: Optional[str] = None
    target_id_hint: Optional[str] = None
    circuit_scope_key: Optional[str] = None
    fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"


@dataclass
class _WorkspaceComputeSnapshot:
    """In-memory snapshot of one workspace's embedding compute policy, targets, and routes."""

    mode: WorkspaceEmbeddingComputeMode = "inherit_platform"
    default_target_id: Optional[str] = None
    fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"
    targets: Dict[str, EmbeddingComputeTargetConfig] = None  # type: ignore[assignment]
    routes: Dict[str, EmbeddingComputeRouteConfig] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.targets is None:
            self.targets = {}
        if self.routes is None:
            self.routes = {}


class EmbeddingComputeManager:
    """Loads platform and per-workspace compute targets/routes and dispatches embeddings."""

    def __init__(
        self,
        *,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        registry: Optional[EmbeddingComputeRegistry] = None,
        circuit_breaker: Optional[EmbeddingComputeCircuitBreaker] = None,
        http_client: Optional[httpx.AsyncClient] = None,
        sleep_fn: Optional[Callable[[float], Any]] = None,
        catalog_lookup_fn: Optional[Callable[[str], Optional[EmbeddingModelSpec]]] = None,
    ) -> None:
        self._pool = connection_pool
        self._registry = registry or build_default_embedding_compute_registry(
            http_client=http_client,
            sleep_fn=sleep_fn,
        )
        self._circuit_breaker = circuit_breaker or EmbeddingComputeCircuitBreaker()
        self._catalog_lookup_fn = catalog_lookup_fn
        self._lock = threading.RLock()
        self._mode: EmbeddingComputeMode = "local_only"
        self._default_target_id: Optional[str] = None
        self._fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"
        self._targets: Dict[str, EmbeddingComputeTargetConfig] = {}
        self._routes: Dict[str, EmbeddingComputeRouteConfig] = {}
        self._workspaces: Dict[str, _WorkspaceComputeSnapshot] = {}
        self._fallback_activations: int = 0

    @property
    def mode(self) -> EmbeddingComputeMode:
        with self._lock:
            return self._mode

    @property
    def default_target_id(self) -> Optional[str]:
        with self._lock:
            return self._default_target_id

    @property
    def fallback_policy(self) -> EmbeddingComputeFallbackPolicy:
        with self._lock:
            return self._fallback_policy

    @property
    def registry(self) -> EmbeddingComputeRegistry:
        return self._registry

    @property
    def circuit_breaker(self) -> EmbeddingComputeCircuitBreaker:
        return self._circuit_breaker

    def set_snapshot(
        self,
        *,
        mode: EmbeddingComputeMode = "local_only",
        default_target_id: Optional[str] = None,
        fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed",
        targets: Optional[Sequence[EmbeddingComputeTargetConfig]] = None,
        routes: Optional[Sequence[EmbeddingComputeRouteConfig]] = None,
    ) -> None:
        """Replace in-memory platform compute state atomically (used by tests and DB loader)."""
        target_map = {t.id: t for t in (targets or [])}
        route_map = {r.model_id: r for r in (routes or [])}
        with self._lock:
            self._mode = mode
            self._default_target_id = default_target_id
            self._fallback_policy = fallback_policy
            self._targets = target_map
            self._routes = route_map

    def set_workspace_snapshot(
        self,
        workspace_id: str,
        *,
        mode: WorkspaceEmbeddingComputeMode = "inherit_platform",
        default_target_id: Optional[str] = None,
        fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed",
        targets: Optional[Sequence[EmbeddingComputeTargetConfig]] = None,
        routes: Optional[Sequence[EmbeddingComputeRouteConfig]] = None,
    ) -> None:
        """Replace in-memory compute state for a single workspace atomically."""
        ws = str(workspace_id or "").strip()
        if not ws:
            return
        snap = _WorkspaceComputeSnapshot(
            mode=mode,
            default_target_id=default_target_id,
            fallback_policy=fallback_policy,
            targets={t.id: t for t in (targets or [])},
            routes={r.model_id: r for r in (routes or [])},
        )
        with self._lock:
            self._workspaces[ws] = snap

    def record_fallback_activation(self) -> None:
        with self._lock:
            self._fallback_activations += 1

    def _decrypt_target_key(
        self,
        target_id: str,
        ciphertext: Optional[str],
        *,
        workspace_id: Optional[str] = None,
    ) -> Optional[str]:
        if not ciphertext or not str(ciphertext).strip():
            return None
        aad = (
            f"{WORKSPACE_EMBEDDING_COMPUTE_AAD_PREFIX}{workspace_id}:{target_id}"
            if workspace_id
            else f"{EMBEDDING_COMPUTE_AAD_PREFIX}{target_id}"
        )
        try:
            return decrypt_secret(str(ciphertext).strip(), aad)
        except CryptoError as exc:
            logger.warning(
                "Failed to decrypt credentials for embedding compute target %s: %s",
                target_id,
                exc,
            )
            return None

    def _row_to_target_config(
        self,
        row: Dict[str, Any],
        *,
        workspace_id: Optional[str] = None,
    ) -> EmbeddingComputeTargetConfig:
        tid = str(row["id"])
        api_key = self._decrypt_target_key(
            tid,
            row.get("encrypted_credentials"),
            workspace_id=workspace_id,
        )
        return EmbeddingComputeTargetConfig(
            id=tid,
            name=str(row["name"]),
            provider=str(row["provider"]),  # type: ignore[arg-type]
            endpoint_url=str(row["endpoint_url"]),
            api_key=api_key,
            credentials_hint=row.get("credentials_hint"),
            auth_header_name=str(row.get("auth_header_name") or "Authorization"),
            auth_header_prefix=str(
                row["auth_header_prefix"] if row.get("auth_header_prefix") is not None else "Bearer "
            ),
            custom_headers=_coerce_str_dict(row.get("custom_headers")),
            provider_config=_coerce_dict(row.get("provider_config")),
            model_overrides=_coerce_str_dict(row.get("model_overrides")),
            max_batch_size=int(row.get("max_batch_size") or 64),
            max_concurrent_requests=int(row.get("max_concurrent_requests") or 4),
            connect_timeout_seconds=float(row.get("connect_timeout_seconds") or 10.0),
            read_timeout_seconds=float(row.get("read_timeout_seconds") or 120.0),
            is_enabled=bool(row.get("is_enabled", True)),
            last_test_status=str(row.get("last_test_status") or "untested"),  # type: ignore[arg-type]
        )

    def load_from_db_sync(self) -> None:
        """Load platform and per-workspace compute modes, targets, and routes from PostgreSQL."""
        ws_settings_rows: List[Dict[str, Any]] = []
        ws_target_rows: List[Dict[str, Any]] = []
        ws_route_rows: List[Dict[str, Any]] = []
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT
                            embedding_compute_mode,
                            default_embedding_compute_target_id,
                            embedding_compute_fallback_policy
                        FROM public.platform_runtime_settings
                        WHERE id = 'default'
                        LIMIT 1
                        """
                    )
                    settings_row = cur.fetchone()

                    cur.execute(
                        """
                        SELECT
                            id::text AS id,
                            name,
                            provider,
                            endpoint_url,
                            encrypted_credentials,
                            credentials_hint,
                            auth_header_name,
                            auth_header_prefix,
                            custom_headers,
                            provider_config,
                            model_overrides,
                            max_batch_size,
                            max_concurrent_requests,
                            connect_timeout_seconds,
                            read_timeout_seconds,
                            is_enabled,
                            last_test_status
                        FROM public.embedding_compute_targets
                        ORDER BY created_at ASC
                        """
                    )
                    target_rows = cur.fetchall()

                    cur.execute(
                        """
                        SELECT
                            model_id,
                            target_id::text AS target_id,
                            remote_model_id
                        FROM public.embedding_compute_routes
                        """
                    )
                    route_rows = cur.fetchall()

                    cur.execute(
                        """
                        SELECT EXISTS (
                            SELECT 1 FROM information_schema.tables
                            WHERE table_schema = 'public'
                              AND table_name = 'workspace_embedding_compute_settings'
                        ) AS ws_tables_exist
                        """
                    )
                    has_ws_tables = bool((cur.fetchone() or {}).get("ws_tables_exist"))
                    if has_ws_tables:
                        cur.execute(
                            """
                            SELECT
                                workspace_id::text AS workspace_id,
                                embedding_compute_mode,
                                default_embedding_compute_target_id::text AS default_embedding_compute_target_id,
                                embedding_compute_fallback_policy
                            FROM public.workspace_embedding_compute_settings
                            """
                        )
                        ws_settings_rows = cur.fetchall()
                        cur.execute(
                            """
                            SELECT
                                id::text AS id,
                                workspace_id::text AS workspace_id,
                                name,
                                provider,
                                endpoint_url,
                                encrypted_credentials,
                                credentials_hint,
                                auth_header_name,
                                auth_header_prefix,
                                custom_headers,
                                provider_config,
                                model_overrides,
                                max_batch_size,
                                max_concurrent_requests,
                                connect_timeout_seconds,
                                read_timeout_seconds,
                                is_enabled,
                                last_test_status
                            FROM public.workspace_embedding_compute_targets
                            ORDER BY created_at ASC
                            """
                        )
                        ws_target_rows = cur.fetchall()
                        cur.execute(
                            """
                            SELECT
                                workspace_id::text AS workspace_id,
                                model_id,
                                target_id::text AS target_id,
                                remote_model_id
                            FROM public.workspace_embedding_compute_routes
                            """
                        )
                        ws_route_rows = cur.fetchall()
                conn.commit()
        except Exception as exc:
            logger.warning("Could not load embedding compute config from DB: %s", exc)
            return

        mode: EmbeddingComputeMode = "local_only"
        default_target_id: Optional[str] = None
        fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"
        if settings_row:
            raw_mode = str(settings_row.get("embedding_compute_mode") or "local_only")
            if raw_mode in ("local_only", "offload_all_local", "offload_selected"):
                mode = raw_mode  # type: ignore[assignment]
            raw_default = settings_row.get("default_embedding_compute_target_id")
            default_target_id = str(raw_default) if raw_default else None
            raw_fb = str(settings_row.get("embedding_compute_fallback_policy") or "fail_closed")
            if raw_fb in ("fail_closed", "fallback_to_local"):
                fallback_policy = raw_fb  # type: ignore[assignment]

        targets = [self._row_to_target_config(row) for row in target_rows]
        routes: List[EmbeddingComputeRouteConfig] = [
            EmbeddingComputeRouteConfig(
                model_id=str(row["model_id"]),
                target_id=str(row["target_id"]),
                remote_model_id=(str(row["remote_model_id"]).strip() if row.get("remote_model_id") else None),
            )
            for row in route_rows
        ]

        workspace_map: Dict[str, _WorkspaceComputeSnapshot] = {}
        for row in ws_settings_rows:
            ws_id = str(row["workspace_id"])
            ws_mode: WorkspaceEmbeddingComputeMode = "inherit_platform"
            raw_ws_mode = str(row.get("embedding_compute_mode") or "inherit_platform")
            if raw_ws_mode in ("inherit_platform", "local_only", "offload_all_local", "offload_selected"):
                ws_mode = raw_ws_mode  # type: ignore[assignment]
            ws_fb: EmbeddingComputeFallbackPolicy = "fail_closed"
            raw_ws_fb = str(row.get("embedding_compute_fallback_policy") or "fail_closed")
            if raw_ws_fb in ("fail_closed", "fallback_to_local"):
                ws_fb = raw_ws_fb  # type: ignore[assignment]
            workspace_map[ws_id] = _WorkspaceComputeSnapshot(
                mode=ws_mode,
                default_target_id=row.get("default_embedding_compute_target_id"),
                fallback_policy=ws_fb,
            )

        for row in ws_target_rows:
            ws_id = str(row["workspace_id"])
            snap = workspace_map.setdefault(ws_id, _WorkspaceComputeSnapshot())
            target_cfg = self._row_to_target_config(row, workspace_id=ws_id)
            snap.targets[target_cfg.id] = target_cfg

        for row in ws_route_rows:
            ws_id = str(row["workspace_id"])
            snap = workspace_map.setdefault(ws_id, _WorkspaceComputeSnapshot())
            route_cfg = EmbeddingComputeRouteConfig(
                model_id=str(row["model_id"]),
                target_id=str(row["target_id"]),
                remote_model_id=(str(row["remote_model_id"]).strip() if row.get("remote_model_id") else None),
            )
            snap.routes[route_cfg.model_id] = route_cfg

        self.set_snapshot(
            mode=mode,
            default_target_id=default_target_id,
            fallback_policy=fallback_policy,
            targets=targets,
            routes=routes,
        )
        with self._lock:
            self._workspaces = workspace_map

    async def reload(self, workspace_id: Optional[str] = None) -> EmbeddingComputeStatusResponse:
        """Reload compute targets, routes, and policy from PostgreSQL off the event loop."""
        await run_db(self.load_from_db_sync)
        return self.get_status_snapshot(workspace_id=workspace_id)

    def _resolve_remote_model_id(
        self,
        spec: EmbeddingModelSpec,
        target: EmbeddingComputeTargetConfig,
        route: Optional[EmbeddingComputeRouteConfig],
    ) -> str:
        if route and route.remote_model_id and route.remote_model_id.strip():
            return route.remote_model_id.strip()
        override = target.model_overrides.get(spec.id)
        if override and override.strip():
            return override.strip()
        return spec.model_name

    def resolve_offload_plan(
        self,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
    ) -> OffloadResolution:
        """Determine whether ``spec`` should run locally or offload for a workspace/platform."""
        if spec.deployment_type != "local":
            return OffloadResolution(should_offload=False)

        ws = (workspace_id or "").strip()
        with self._lock:
            ws_snap = self._workspaces.get(ws) if ws else None
            use_ws = ws_snap is not None and ws_snap.mode != "inherit_platform"
            if use_ws and ws_snap is not None:
                mode: str = ws_snap.mode
                default_target_id = ws_snap.default_target_id
                fallback_policy = ws_snap.fallback_policy
                targets = dict(ws_snap.targets)
                routes = dict(ws_snap.routes)
                scope_prefix = f"ws:{ws}"
            else:
                mode = self._mode
                default_target_id = self._default_target_id
                fallback_policy = self._fallback_policy
                targets = dict(self._targets)
                routes = dict(self._routes)
                scope_prefix = "platform"

        if mode == "local_only":
            return OffloadResolution(should_offload=False, fallback_policy=fallback_policy)

        route = routes.get(spec.id)
        if mode == "offload_selected":
            if route is None:
                return OffloadResolution(should_offload=False, fallback_policy=fallback_policy)
            target_id = route.target_id
        else:
            # offload_all_local: explicit per-model route overrides default target.
            target_id = route.target_id if route is not None else default_target_id
            if not target_id:
                return OffloadResolution(
                    should_offload=True,
                    fallback_policy=fallback_policy,
                    unavailable_reason=(
                        "embedding_compute_mode is 'offload_all_local' but no default compute target is configured."
                    ),
                )

        target = targets.get(target_id)
        if target is None:
            return OffloadResolution(
                should_offload=True,
                target_id_hint=target_id,
                fallback_policy=fallback_policy,
                unavailable_reason=f"Assigned embedding compute target '{target_id}' no longer exists.",
            )
        if not target.is_enabled:
            return OffloadResolution(
                should_offload=True,
                target_id_hint=target.id,
                fallback_policy=fallback_policy,
                unavailable_reason=f"Assigned embedding compute target '{target.name}' is disabled.",
            )

        remote_model_id = self._resolve_remote_model_id(spec, target, route)
        return OffloadResolution(
            should_offload=True,
            target=target,
            remote_model_id=remote_model_id,
            target_id_hint=target.id,
            circuit_scope_key=f"{scope_prefix}:{target.id}",
            fallback_policy=fallback_policy,
        )

    def resolve_target(
        self,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
    ) -> Optional[Tuple[EmbeddingComputeTargetConfig, str]]:
        """Return ``(target, remote_model_id)`` when ``spec`` resolves to an active remote target."""
        plan = self.resolve_offload_plan(spec, workspace_id=workspace_id)
        if plan.should_offload and plan.target is not None and plan.remote_model_id is not None:
            return plan.target, plan.remote_model_id
        return None

    def resolve_execution_policy(
        self,
        spec: EmbeddingModelSpec,
        *,
        workspace_id: Optional[str] = None,
    ) -> EmbeddingExecutionPolicy:
        """Return batching and CPU-gate bypass policy for ``spec``."""
        if spec.deployment_type != "local":
            return EmbeddingExecutionPolicy(is_remote=True, execution_mode="local")
        plan = self.resolve_offload_plan(spec, workspace_id=workspace_id)
        if plan.should_offload and plan.target is not None:
            return EmbeddingExecutionPolicy(
                is_remote=True,
                execution_mode="remote_compute",
                target_id=plan.target.id,
                target_name=plan.target.name,
                max_batch_size=plan.target.max_batch_size,
                max_concurrent_requests=plan.target.max_concurrent_requests,
            )
        if plan.should_offload and plan.fallback_policy == "fail_closed":
            return EmbeddingExecutionPolicy(
                is_remote=True,
                execution_mode="remote_compute",
                target_id=plan.target_id_hint,
            )
        return EmbeddingExecutionPolicy(
            is_remote=False,
            execution_mode="local",
            max_batch_size=16,
            max_concurrent_requests=1,
        )

    def _get_target_by_id(
        self,
        target_id: str,
        *,
        workspace_id: Optional[str] = None,
    ) -> Optional[EmbeddingComputeTargetConfig]:
        ws = (workspace_id or "").strip()
        with self._lock:
            if ws:
                ws_snap = self._workspaces.get(ws)
                if ws_snap is not None and target_id in ws_snap.targets:
                    return ws_snap.targets.get(target_id)
                return None
            return self._targets.get(target_id)

    async def _validate_target_url(self, target: EmbeddingComputeTargetConfig) -> None:
        try:
            await resolve_and_validate_url_async(target.endpoint_url)
        except SSRFError as exc:
            raise EmbeddingComputeError(
                "SSRF_BLOCKED",
                str(exc),
                status_code=400,
                retryable=False,
                target_id=target.id,
            ) from exc

    def _normalize_batch_vectors(
        self,
        raw_vectors: List[List[float]],
        *,
        expected_count: int,
        dim: int,
        spec: EmbeddingModelSpec,
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        if len(raw_vectors) != expected_count:
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Compute target '{target.name}' returned {len(raw_vectors)} vectors for {expected_count} inputs.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        normalized: List[List[float]] = []
        for vec in raw_vectors:
            if spec.supports_matryoshka and len(vec) >= dim:
                sliced = vec[:dim]
            elif len(vec) != dim:
                raise EmbeddingDimensionMismatchError(
                    f"Compute target '{target.name}' returned {len(vec)}-d vector for '{spec.id}', expected {dim}-d.",
                    target_id=target.id,
                )
            else:
                sliced = vec
            normalized.append(_l2_normalize(sliced))
        return normalized

    async def embed_with_target(
        self,
        texts: List[str],
        spec: EmbeddingModelSpec,
        *,
        mode: Literal["query", "passage"],
        dim: int,
        target: EmbeddingComputeTargetConfig,
        remote_model_id: str,
        circuit_scope_key: Optional[str] = None,
    ) -> List[List[float]]:
        """Dispatch ``texts`` to ``target`` with SSRF check, circuit breaker, and dim parity."""
        if not texts:
            return []

        await self._validate_target_url(target)

        breaker_key = circuit_scope_key or target.id
        if not self._circuit_breaker.allow_request(breaker_key):
            raise EmbeddingComputeUnavailableError(
                f"Circuit breaker is open for embedding compute target '{target.name}'.",
                target_id=target.id,
            )

        apply_prefixes = target.provider_config.get("apply_catalog_prefixes", True) is not False
        if apply_prefixes:
            prefix = spec.query_prefix if mode == "query" else spec.passage_prefix
            prepared = [f"{prefix}{t}" if prefix else t for t in texts]
        else:
            prepared = list(texts)

        adapter = self._registry.get(target.provider)
        batch_size = max(1, min(512, int(target.max_batch_size)))
        batches = [prepared[i : i + batch_size] for i in range(0, len(prepared), batch_size)]
        sem = asyncio.Semaphore(max(1, int(target.max_concurrent_requests)))

        async def run_batch(batch: List[str]) -> List[List[float]]:
            async with sem:
                raw = await adapter.embed_batch(
                    batch,
                    remote_model_id=remote_model_id,
                    mode=mode,
                    target_dim=dim if spec.supports_matryoshka else None,
                    target=target,
                )
                return self._normalize_batch_vectors(
                    raw,
                    expected_count=len(batch),
                    dim=dim,
                    spec=spec,
                    target=target,
                )

        try:
            if len(batches) == 1:
                result = await run_batch(batches[0])
            else:
                nested = await asyncio.gather(*(run_batch(b) for b in batches))
                result = [vec for group in nested for vec in group]
        except EmbeddingComputeError as exc:
            self._circuit_breaker.record_failure(
                breaker_key,
                redact_secret(exc.message, target.api_key),
                retryable=exc.retryable,
            )
            raise
        except Exception as exc:
            safe_msg = redact_secret(str(exc), target.api_key)
            self._circuit_breaker.record_failure(breaker_key, safe_msg, retryable=True)
            raise EmbeddingComputeUnavailableError(
                f"Compute target '{target.name}' failed: {safe_msg}",
                target_id=target.id,
            ) from exc

        self._circuit_breaker.record_success(breaker_key)
        return result

    async def probe_target(
        self,
        req: EmbeddingComputeProbeRequest,
        *,
        catalog_spec: Optional[EmbeddingModelSpec] = None,
    ) -> EmbeddingComputeProbeResponse:
        """Probe a saved or draft compute target, checking SSRF, reachability, and vector dims."""
        spec = catalog_spec
        if spec is None and self._catalog_lookup_fn is not None:
            try:
                spec = self._catalog_lookup_fn(req.catalog_model_id)
            except Exception:
                spec = None

        ws = (req.workspace_id or "").strip() or None
        api_key = req.api_key
        saved_target = (
            self._get_target_by_id(req.target_id, workspace_id=ws) if req.target_id else None
        )
        if not api_key and saved_target is not None:
            api_key = saved_target.api_key
        elif not api_key and req.target_id:
            await self.reload(workspace_id=ws)
            saved_target = self._get_target_by_id(req.target_id, workspace_id=ws)
            if saved_target is not None:
                api_key = saved_target.api_key

        target = EmbeddingComputeTargetConfig(
            id=req.target_id or "probe-draft",
            name=req.name or (saved_target.name if saved_target else "Probe Target"),
            provider=req.provider,
            endpoint_url=req.endpoint_url,
            api_key=api_key,
            auth_header_name=req.auth_header_name,
            auth_header_prefix=req.auth_header_prefix,
            custom_headers=dict(req.custom_headers),
            provider_config=dict(req.provider_config),
            model_overrides=dict(req.model_overrides),
            max_batch_size=req.max_batch_size,
            max_concurrent_requests=req.max_concurrent_requests,
            connect_timeout_seconds=req.connect_timeout_seconds,
            read_timeout_seconds=req.read_timeout_seconds,
            is_enabled=True,
        )

        expected_dim = int(req.expected_dim or (spec.dimensions if spec else 1024))
        remote_model_id = (
            (req.remote_model_id or "").strip()
            or target.model_overrides.get(req.catalog_model_id, "").strip()
            or (spec.model_name if spec else req.catalog_model_id)
        )

        try:
            await self._validate_target_url(target)
        except EmbeddingComputeError as exc:
            return EmbeddingComputeProbeResponse(
                ok=False,
                provider=target.provider,
                catalog_model_id=req.catalog_model_id,
                remote_model_id=remote_model_id,
                latency_ms=0,
                expected_dimensions=expected_dim,
                dimension_match=False,
                error_code=exc.code,
                error=exc.message,
            )

        adapter = self._registry.get(target.provider)
        response = await adapter.probe(
            target,
            catalog_model_id=req.catalog_model_id,
            remote_model_id=remote_model_id,
            expected_dim=expected_dim,
        )

        # Support Matryoshka catalog models when the remote endpoint returns native full dims.
        if (
            not response.ok
            and response.discovered_dimensions is not None
            and spec is not None
            and spec.supports_matryoshka
            and response.discovered_dimensions >= expected_dim
            and (
                response.discovered_dimensions == spec.dimensions
                or expected_dim in spec.matryoshka_dims
            )
        ):
            response = response.model_copy(
                update={
                    "ok": True,
                    "dimension_match": True,
                    "error_code": None,
                    "error": None,
                }
            )

        probe_breaker_key = (
            f"ws:{ws}:{req.target_id}" if (ws and req.target_id) else (f"platform:{req.target_id}" if req.target_id else None)
        )
        if probe_breaker_key:
            if response.ok:
                self._circuit_breaker.record_success(probe_breaker_key)
            elif response.error_code not in ("SSRF_BLOCKED", "PROVIDER_AUTH_FAILED", "EMBEDDING_DIMENSION_MISMATCH"):
                self._circuit_breaker.record_failure(
                    probe_breaker_key,
                    response.error or "Probe failed",
                    retryable=True,
                )
        return response

    def get_status_snapshot(
        self,
        *,
        workspace_id: Optional[str] = None,
    ) -> EmbeddingComputeStatusResponse:
        """Return non-sensitive live status and circuit-breaker telemetry."""
        ws = (workspace_id or "").strip() or None
        with self._lock:
            fallback_activations = self._fallback_activations
            if ws is not None:
                ws_snap = self._workspaces.get(ws)
                mode: WorkspaceEmbeddingComputeMode = ws_snap.mode if ws_snap else "inherit_platform"
                default_id = ws_snap.default_target_id if ws_snap else None
                fallback_policy = ws_snap.fallback_policy if ws_snap else "fail_closed"
                targets_dict = dict(ws_snap.targets) if ws_snap else {}
                routes_count = len(ws_snap.routes) if ws_snap else 0
                scope_prefix = f"ws:{ws}"
            else:
                mode = self._mode
                default_id = self._default_target_id
                fallback_policy = self._fallback_policy
                targets_dict = dict(self._targets)
                routes_count = len(self._routes)
                scope_prefix = "platform"

        target_ids = list(targets_dict.keys())
        enabled_count = sum(1 for t in targets_dict.values() if t.is_enabled)
        scoped_keys = [f"{scope_prefix}:{tid}" for tid in target_ids]
        circuits = [
            c.model_copy(update={"target_id": tid})
            for tid, c in zip(target_ids, self._circuit_breaker.list_statuses(scoped_keys))
        ]

        return EmbeddingComputeStatusResponse(
            workspace_id=ws,
            mode=mode,
            default_target_id=default_id,
            fallback_policy=fallback_policy,
            targets_count=len(target_ids),
            enabled_targets_count=enabled_count,
            routes_count=routes_count,
            fallback_activations=fallback_activations,
            circuits=circuits,
        )
