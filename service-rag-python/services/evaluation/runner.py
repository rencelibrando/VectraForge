"""Durable Eval Studio runner with ephemeral config overrides and cancellation."""

from __future__ import annotations

import asyncio
import json
import logging
import math
from abc import ABC, abstractmethod
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence, Tuple

from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.config import EVAL_CASE_CONCURRENCY, MAX_EVAL_CASES_PER_RUN
from core.db import get_db_connection, run_db
from core.queue_manager import QueryQueueManager, queue_manager
from schemas.contracts import (
    ContextState,
    EvalAggregateMetrics,
    EvalCase,
    EvalCaseResult,
    EvalConfigOverrides,
    EvalRunConfig,
    EvalRunStatus,
    RetrievedChunk,
)
from services.adapters.embeddings.registry import EmbeddingCatalogRegistry
from services.adapters.llm_providers.factory import LLMProviderFactory
from services.evaluation.judge_metrics import (
    AnswerCorrectnessMetric,
    AnswerRelevancyMetric,
    FaithfulnessEvalMetric,
)
from services.evaluation.retrieval_metrics import (
    AbstentionAccuracyMetric,
    CitationHitMetric,
    MrrMetric,
    NdcgMetric,
    RecallAtKMetric,
)
from services.pipeline import (
    PipelineRuntime,
    build_chat_pipeline,
    build_retrieval_pipeline,
)
from services.ports.embedder import BaseEmbedder
from services.ports.evaluation import EvalEvaluationInput, EvalMetricRegistry
from services.ports.llm import BaseLLMProvider
from services.ports.reranker import RerankerRegistry
from services.ports.vector_store import BaseVectorStore
from services.rag_context_loader import ResolvedRagContext, load_rag_context

logger = logging.getLogger(__name__)

ContextLoaderFn = Callable[..., Awaitable[Tuple[ResolvedRagContext, Optional[BaseLLMProvider]]]]


def build_default_eval_metric_registry() -> EvalMetricRegistry:
    """Build the default Eval Studio metric registry (retrieval + LLM judge)."""
    registry = EvalMetricRegistry()
    registry.register(RecallAtKMetric())
    registry.register(MrrMetric())
    registry.register(NdcgMetric())
    registry.register(CitationHitMetric())
    registry.register(AbstentionAccuracyMetric())
    registry.register(FaithfulnessEvalMetric())
    registry.register(AnswerRelevancyMetric())
    registry.register(AnswerCorrectnessMetric())
    return registry


def _percentile_ms(sorted_values: Sequence[int], percentile: float) -> int:
    if not sorted_values:
        return 0
    if len(sorted_values) == 1:
        return int(sorted_values[0])
    pos = max(0.0, min(1.0, percentile)) * (len(sorted_values) - 1)
    low = int(math.floor(pos))
    high = int(math.ceil(pos))
    if low == high:
        return int(sorted_values[low])
    weight = pos - low
    return int(round(sorted_values[low] * (1.0 - weight) + sorted_values[high] * weight))


def _mean_float(values: Sequence[Optional[float]]) -> Optional[float]:
    valid = [float(v) for v in values if v is not None]
    if not valid:
        return None
    return round(sum(valid) / len(valid), 4)


def _mean_bool(values: Sequence[Optional[bool]]) -> Optional[float]:
    valid = [1.0 if v else 0.0 for v in values if v is not None]
    if not valid:
        return None
    return round(sum(valid) / len(valid), 4)


def compute_aggregate_metrics(
    results: Sequence[EvalCaseResult],
    *,
    total_cases: int,
) -> EvalAggregateMetrics:
    """Compute aggregate quality metrics and latency percentiles over case results."""
    latencies = sorted(max(0, int(r.latency_ms)) for r in results)
    error_cases = sum(1 for r in results if r.error_message)
    return EvalAggregateMetrics(
        total_cases=max(0, int(total_cases)),
        completed_cases=len(results),
        error_cases=error_cases,
        recall_at_k=_mean_float([r.recall_at_k for r in results]),
        mrr=_mean_float([r.mrr for r in results]),
        ndcg=_mean_float([r.ndcg for r in results]),
        citation_hit_rate=_mean_bool([r.citation_hit for r in results]),
        abstention_accuracy=_mean_bool([r.abstention_correct for r in results]),
        faithfulness=_mean_float([r.faithfulness_score for r in results]),
        answer_relevancy=_mean_float([r.answer_relevancy_score for r in results]),
        answer_correctness=_mean_float([r.answer_correctness_score for r in results]),
        p50_latency_ms=_percentile_ms(latencies, 0.50),
        p95_latency_ms=_percentile_ms(latencies, 0.95),
        total_input_tokens=sum(max(0, int(r.input_tokens)) for r in results),
        total_output_tokens=sum(max(0, int(r.output_tokens)) for r in results),
    )


def _serialize_retrieved_chunks(chunks: Sequence[RetrievedChunk]) -> List[Dict[str, Any]]:
    serialized: List[Dict[str, Any]] = []
    for chunk in chunks[:20]:
        meta = chunk.metadata or {}
        serialized.append(
            {
                "chunk_id": chunk.chunk_id,
                "document_id": chunk.document_id,
                "filename": chunk.filename,
                "page_number": meta.get("page_number"),
                "similarity": round(float(chunk.vector_similarity), 4),
                "rerank_score": (
                    round(float(chunk.rerank_score), 4)
                    if chunk.rerank_score is not None
                    else None
                ),
                "content": chunk.content[:500],
            }
        )
    return serialized


def _parse_str_array(raw: Any) -> List[str]:
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        return [str(x).strip() for x in raw if str(x or "").strip()]
    if isinstance(raw, str):
        text = raw.strip()
        if text.startswith("{") and text.endswith("}"):
            inner = text[1:-1].strip()
            if not inner:
                return []
            return [part.strip().strip('"') for part in inner.split(",") if part.strip()]
        return [text] if text else []
    return []


def _parse_int_array(raw: Any) -> List[int]:
    if raw is None:
        return []
    items = raw if isinstance(raw, (list, tuple)) else _parse_str_array(raw)
    result: List[int] = []
    for item in items:
        try:
            result.append(int(item))
        except (TypeError, ValueError):
            continue
    return result


class BaseEvalStore(ABC):
    """Repository port abstracting Eval Studio persistence."""

    @abstractmethod
    async def load_run_with_cases(
        self, eval_run_id: str, max_cases: int
    ) -> Tuple[EvalRunConfig, EvalRunStatus, List[EvalCase]]:
        ...

    @abstractmethod
    async def mark_run_running(self, eval_run_id: str, total_cases: int) -> bool:
        ...

    @abstractmethod
    async def is_run_cancelled(self, eval_run_id: str) -> bool:
        ...

    @abstractmethod
    async def save_case_result(self, result: EvalCaseResult) -> None:
        ...

    @abstractmethod
    async def list_run_results(self, eval_run_id: str) -> List[EvalCaseResult]:
        ...

    @abstractmethod
    async def finalize_run(
        self,
        eval_run_id: str,
        status: EvalRunStatus,
        aggregate_metrics: EvalAggregateMetrics,
        error_message: Optional[str] = None,
    ) -> None:
        ...


class InMemoryEvalStore(BaseEvalStore):
    """In-memory repository used for fast deterministic unit and runner tests."""

    def __init__(self) -> None:
        self._runs: Dict[str, EvalRunConfig] = {}
        self._statuses: Dict[str, EvalRunStatus] = {}
        self._cases: Dict[str, List[EvalCase]] = {}
        self._results: Dict[str, Dict[str, EvalCaseResult]] = {}
        self._aggregates: Dict[str, EvalAggregateMetrics] = {}
        self._errors: Dict[str, Optional[str]] = {}

    def seed_run(self, config: EvalRunConfig, cases: Sequence[EvalCase]) -> None:
        self._runs[config.run_id] = config
        self._statuses[config.run_id] = "queued"
        self._cases[config.run_id] = list(cases)
        self._results[config.run_id] = {}

    def mark_cancelled(self, eval_run_id: str) -> None:
        if eval_run_id in self._statuses:
            self._statuses[eval_run_id] = "cancelled"

    def get_results(self, eval_run_id: str) -> List[EvalCaseResult]:
        return list(self._results.get(eval_run_id, {}).values())

    def get_summary(self, eval_run_id: str) -> Dict[str, Any]:
        agg = self._aggregates.get(eval_run_id, EvalAggregateMetrics())
        return {
            "run_id": eval_run_id,
            "status": self._statuses.get(eval_run_id, "failed"),
            "aggregate_metrics": agg.model_dump(),
            "error_message": self._errors.get(eval_run_id),
        }

    async def load_run_with_cases(
        self, eval_run_id: str, max_cases: int
    ) -> Tuple[EvalRunConfig, EvalRunStatus, List[EvalCase]]:
        if eval_run_id not in self._runs:
            raise LookupError(f"Eval run '{eval_run_id}' not found.")
        return (
            self._runs[eval_run_id],
            self._statuses[eval_run_id],
            list(self._cases.get(eval_run_id, []))[:max_cases],
        )

    async def mark_run_running(self, eval_run_id: str, total_cases: int) -> bool:
        if self._statuses.get(eval_run_id) == "cancelled":
            return False
        self._statuses[eval_run_id] = "running"
        return True

    async def is_run_cancelled(self, eval_run_id: str) -> bool:
        return self._statuses.get(eval_run_id) == "cancelled"

    async def save_case_result(self, result: EvalCaseResult) -> None:
        bucket = self._results.setdefault(result.run_id, {})
        bucket[result.case_id] = result

    async def list_run_results(self, eval_run_id: str) -> List[EvalCaseResult]:
        return self.get_results(eval_run_id)

    async def finalize_run(
        self,
        eval_run_id: str,
        status: EvalRunStatus,
        aggregate_metrics: EvalAggregateMetrics,
        error_message: Optional[str] = None,
    ) -> None:
        if self._statuses.get(eval_run_id) == "cancelled":
            self._aggregates[eval_run_id] = aggregate_metrics
            return
        self._statuses[eval_run_id] = status
        self._aggregates[eval_run_id] = aggregate_metrics
        self._errors[eval_run_id] = error_message


class PgEvalStore(BaseEvalStore):
    """PostgreSQL implementation of ``BaseEvalStore``."""

    def __init__(self, connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None) -> None:
        self._pool = connection_pool

    def _load_run_with_cases_sync(
        self, eval_run_id: str, max_cases: int
    ) -> Tuple[EvalRunConfig, EvalRunStatus, List[EvalCase]]:
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, workspace_id, kb_id, dataset_id, baseline_run_id, name,
                           mode, status, index_version, llm_connection_id,
                           judge_llm_connection_id, config_snapshot
                    FROM public.eval_runs
                    WHERE id = %s::uuid
                    LIMIT 1
                    """,
                    (eval_run_id,),
                )
                run_row = cur.fetchone()
                if not run_row:
                    raise LookupError(f"Eval run '{eval_run_id}' not found.")
                run_dict = dict(run_row)
                cur.execute(
                    """
                    SELECT id, workspace_id, dataset_id, question, expected_answer,
                           expected_document_ids::text[] AS expected_document_ids,
                           expected_pages, expect_abstention,
                           metadata_filter, tags
                    FROM public.eval_cases
                    WHERE workspace_id = %s::uuid
                      AND dataset_id = %s::uuid
                    ORDER BY created_at ASC
                    LIMIT %s
                    """,
                    (str(run_dict["workspace_id"]), str(run_dict["dataset_id"]), max_cases),
                )
                case_rows = [dict(r) for r in cur.fetchall()]
            conn.commit()

        snapshot = run_dict.get("config_snapshot") or {}
        raw_overrides = (
            snapshot.get("config_overrides")
            if isinstance(snapshot, dict) and isinstance(snapshot.get("config_overrides"), dict)
            else {}
        )
        overrides = EvalConfigOverrides.model_validate(
            {
                k: v
                for k, v in raw_overrides.items()
                if k
                in {
                    "llm_connection_id",
                    "judge_llm_connection_id",
                    "system_prompt",
                    "retrieval_config",
                    "prompt_config",
                    "generation_config",
                    "guardrail_config",
                }
            }
        )
        run_cfg = EvalRunConfig(
            run_id=str(run_dict["id"]),
            workspace_id=str(run_dict["workspace_id"]),
            kb_id=str(run_dict["kb_id"]),
            dataset_id=str(run_dict["dataset_id"]),
            baseline_run_id=(
                str(run_dict["baseline_run_id"]) if run_dict.get("baseline_run_id") else None
            ),
            name=str(run_dict["name"]),
            mode=run_dict["mode"],
            index_version=int(run_dict["index_version"]),
            llm_connection_id=(
                str(run_dict["llm_connection_id"])
                if run_dict.get("llm_connection_id")
                else overrides.llm_connection_id
            ),
            judge_llm_connection_id=(
                str(run_dict["judge_llm_connection_id"])
                if run_dict.get("judge_llm_connection_id")
                else overrides.judge_llm_connection_id
            ),
            config_overrides=overrides,
        )
        cases = [
            EvalCase(
                id=str(row["id"]),
                workspace_id=str(row["workspace_id"]),
                dataset_id=str(row["dataset_id"]),
                question=str(row["question"]),
                expected_answer=row.get("expected_answer"),
                expected_document_ids=_parse_str_array(row.get("expected_document_ids")),
                expected_pages=_parse_int_array(row.get("expected_pages")),
                expect_abstention=bool(row.get("expect_abstention", False)),
                metadata_filter=row.get("metadata_filter"),
                tags=_parse_str_array(row.get("tags")),
            )
            for row in case_rows
        ]
        return run_cfg, run_dict["status"], cases

    async def load_run_with_cases(
        self, eval_run_id: str, max_cases: int
    ) -> Tuple[EvalRunConfig, EvalRunStatus, List[EvalCase]]:
        return await run_db(self._load_run_with_cases_sync, eval_run_id, max_cases)

    def _mark_run_running_sync(self, eval_run_id: str, total_cases: int) -> bool:
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE public.eval_runs
                    SET status = 'running',
                        total_cases = %s,
                        started_at = COALESCE(started_at, NOW()),
                        error_message = NULL,
                        updated_at = NOW()
                    WHERE id = %s::uuid
                      AND status IN ('queued', 'running')
                    RETURNING id
                    """,
                    (total_cases, eval_run_id),
                )
                updated = cur.fetchone() is not None
            conn.commit()
        return updated

    async def mark_run_running(self, eval_run_id: str, total_cases: int) -> bool:
        return await run_db(self._mark_run_running_sync, eval_run_id, total_cases)

    def _is_run_cancelled_sync(self, eval_run_id: str) -> bool:
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT status FROM public.eval_runs WHERE id = %s::uuid LIMIT 1",
                    (eval_run_id,),
                )
                row = cur.fetchone()
            conn.commit()
        return row is None or str(row[0]) == "cancelled"

    async def is_run_cancelled(self, eval_run_id: str) -> bool:
        return await run_db(self._is_run_cancelled_sync, eval_run_id)

    def _save_case_result_sync(self, result: EvalCaseResult) -> None:
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    WITH upserted AS (
                        INSERT INTO public.eval_results (
                            workspace_id, run_id, case_id, question, generated_answer, abstained,
                            retrieved_chunks, citations, recall_at_k, mrr, ndcg,
                            citation_hit, abstention_correct, faithfulness_score,
                            answer_relevancy_score, answer_correctness_score,
                            judge_rationale, stage_timings_ms, latency_ms,
                            input_tokens, output_tokens, error_message
                        )
                        VALUES (
                            %s::uuid, %s::uuid, %s::uuid, %s, %s, %s,
                            %s::jsonb, %s::jsonb, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s::jsonb, %s::jsonb, %s,
                            %s, %s, %s
                        )
                        ON CONFLICT (run_id, case_id) DO UPDATE SET
                            generated_answer = EXCLUDED.generated_answer,
                            abstained = EXCLUDED.abstained,
                            retrieved_chunks = EXCLUDED.retrieved_chunks,
                            citations = EXCLUDED.citations,
                            recall_at_k = EXCLUDED.recall_at_k,
                            mrr = EXCLUDED.mrr,
                            ndcg = EXCLUDED.ndcg,
                            citation_hit = EXCLUDED.citation_hit,
                            abstention_correct = EXCLUDED.abstention_correct,
                            faithfulness_score = EXCLUDED.faithfulness_score,
                            answer_relevancy_score = EXCLUDED.answer_relevancy_score,
                            answer_correctness_score = EXCLUDED.answer_correctness_score,
                            judge_rationale = EXCLUDED.judge_rationale,
                            stage_timings_ms = EXCLUDED.stage_timings_ms,
                            latency_ms = EXCLUDED.latency_ms,
                            input_tokens = EXCLUDED.input_tokens,
                            output_tokens = EXCLUDED.output_tokens,
                            error_message = EXCLUDED.error_message
                        RETURNING (xmax = 0) AS inserted
                    )
                    UPDATE public.eval_runs
                    SET completed_cases = completed_cases + (
                            SELECT CASE WHEN inserted THEN 1 ELSE 0 END FROM upserted
                        ),
                        updated_at = NOW()
                    WHERE id = %s::uuid
                    """,
                    (
                        result.workspace_id,
                        result.run_id,
                        result.case_id,
                        result.question,
                        result.generated_answer,
                        result.abstained,
                        json.dumps(result.retrieved_chunks),
                        json.dumps([c.model_dump() for c in result.citations]),
                        result.recall_at_k,
                        result.mrr,
                        result.ndcg,
                        result.citation_hit,
                        result.abstention_correct,
                        result.faithfulness_score,
                        result.answer_relevancy_score,
                        result.answer_correctness_score,
                        json.dumps(result.judge_rationale),
                        json.dumps(result.stage_timings_ms),
                        result.latency_ms,
                        result.input_tokens,
                        result.output_tokens,
                        result.error_message,
                        result.run_id,
                    ),
                )
            conn.commit()

    async def save_case_result(self, result: EvalCaseResult) -> None:
        await run_db(self._save_case_result_sync, result)

    def _list_run_results_sync(self, eval_run_id: str) -> List[EvalCaseResult]:
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, workspace_id, run_id, case_id, question, generated_answer,
                           abstained, retrieved_chunks, citations, recall_at_k, mrr, ndcg,
                           citation_hit, abstention_correct, faithfulness_score,
                           answer_relevancy_score, answer_correctness_score,
                           judge_rationale, stage_timings_ms, latency_ms,
                           input_tokens, output_tokens, error_message
                    FROM public.eval_results
                    WHERE run_id = %s::uuid
                    ORDER BY created_at ASC
                    """,
                    (eval_run_id,),
                )
                rows = [dict(r) for r in cur.fetchall()]
            conn.commit()
        return [
            EvalCaseResult(
                id=str(row["id"]),
                workspace_id=str(row["workspace_id"]),
                run_id=str(row["run_id"]),
                case_id=str(row["case_id"]),
                question=str(row["question"]),
                generated_answer=row.get("generated_answer"),
                abstained=bool(row.get("abstained", False)),
                retrieved_chunks=list(row.get("retrieved_chunks") or []),
                citations=list(row.get("citations") or []),
                recall_at_k=row.get("recall_at_k"),
                mrr=row.get("mrr"),
                ndcg=row.get("ndcg"),
                citation_hit=row.get("citation_hit"),
                abstention_correct=row.get("abstention_correct"),
                faithfulness_score=row.get("faithfulness_score"),
                answer_relevancy_score=row.get("answer_relevancy_score"),
                answer_correctness_score=row.get("answer_correctness_score"),
                judge_rationale=dict(row.get("judge_rationale") or {}),
                stage_timings_ms=dict(row.get("stage_timings_ms") or {}),
                latency_ms=int(row.get("latency_ms") or 0),
                input_tokens=int(row.get("input_tokens") or 0),
                output_tokens=int(row.get("output_tokens") or 0),
                error_message=row.get("error_message"),
            )
            for row in rows
        ]

    async def list_run_results(self, eval_run_id: str) -> List[EvalCaseResult]:
        return await run_db(self._list_run_results_sync, eval_run_id)

    def _finalize_run_sync(
        self,
        eval_run_id: str,
        status: EvalRunStatus,
        aggregate_metrics: EvalAggregateMetrics,
        error_message: Optional[str] = None,
    ) -> None:
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE public.eval_runs
                    SET status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE %s END,
                        completed_cases = (
                            SELECT COUNT(*)::int FROM public.eval_results WHERE run_id = %s::uuid
                        ),
                        aggregate_metrics = %s::jsonb,
                        error_message = COALESCE(%s, error_message),
                        completed_at = COALESCE(completed_at, NOW()),
                        updated_at = NOW()
                    WHERE id = %s::uuid
                    """,
                    (
                        status,
                        eval_run_id,
                        json.dumps(aggregate_metrics.model_dump()),
                        error_message,
                        eval_run_id,
                    ),
                )
            conn.commit()

    async def finalize_run(
        self,
        eval_run_id: str,
        status: EvalRunStatus,
        aggregate_metrics: EvalAggregateMetrics,
        error_message: Optional[str] = None,
    ) -> None:
        await run_db(
            self._finalize_run_sync,
            eval_run_id,
            status,
            aggregate_metrics,
            error_message,
        )


class EvalRunExecutor:
    """Executes an Eval Studio run against ``RagPipeline`` with ephemeral config overrides."""

    def __init__(
        self,
        *,
        vector_store: BaseVectorStore,
        embedder: BaseEmbedder,
        reranker_registry: RerankerRegistry,
        embedding_catalog: Optional[EmbeddingCatalogRegistry] = None,
        llm_factory: Optional[LLMProviderFactory] = None,
        metric_registry: Optional[EvalMetricRegistry] = None,
        queue_mgr: Optional[QueryQueueManager] = None,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        eval_store: Optional[BaseEvalStore] = None,
        context_loader: Optional[ContextLoaderFn] = None,
        case_concurrency: Optional[int] = None,
        max_cases_per_run: Optional[int] = None,
    ) -> None:
        self._vector_store = vector_store
        self._embedder = embedder
        self._reranker_registry = reranker_registry
        self._embedding_catalog = embedding_catalog
        self._llm_factory = llm_factory
        self._metric_registry = metric_registry or build_default_eval_metric_registry()
        self._queue_manager = queue_mgr or queue_manager
        self._pool = connection_pool
        self._store: BaseEvalStore = eval_store or PgEvalStore(connection_pool=connection_pool)
        self._context_loader = context_loader or self._default_context_loader
        self._case_concurrency = max(
            1,
            min(8, int(case_concurrency if case_concurrency is not None else EVAL_CASE_CONCURRENCY)),
        )
        self._max_cases_per_run = max(
            1,
            int(max_cases_per_run if max_cases_per_run is not None else MAX_EVAL_CASES_PER_RUN),
        )

    async def _default_context_loader(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        llm_connection_id: Optional[str] = None,
        judge_llm_connection_id: Optional[str] = None,
        config_overrides: Optional[Dict[str, Any]] = None,
        require_chat_llm: bool = False,
    ) -> Tuple[ResolvedRagContext, Optional[BaseLLMProvider]]:
        ctx = await load_rag_context(
            workspace_id=workspace_id,
            kb_id=kb_id,
            llm_connection_id=llm_connection_id,
            judge_llm_connection_id=judge_llm_connection_id,
            config_overrides=config_overrides,
            disable_memory=True,
            require_chat_llm=require_chat_llm,
            embedding_registry=self._embedding_catalog,
            llm_factory=self._llm_factory,
            connection_pool=self._pool,
        )
        return ctx, ctx.judge_llm

    async def _evaluate_single_case(
        self,
        *,
        run_cfg: EvalRunConfig,
        case: EvalCase,
        ctx: ResolvedRagContext,
        judge_llm: Optional[BaseLLMProvider],
        pipeline: Any,
    ) -> EvalCaseResult:
        kb = ctx.kb
        r_cfg = dict(kb.get("retrieval_config") or {})
        pipeline_mode = "chat" if run_cfg.mode == "full_rag" else "retrieve"

        initial_state = ContextState(
            workspace_id=run_cfg.workspace_id,
            kb_id=run_cfg.kb_id,
            kb_name=str(kb.get("name") or ""),
            company_name=ctx.company_name,
            index_version=int(kb["active_index_version"]),
            embedding_model_id=str(kb["embedding_model_id"]),
            embedding_dim=int(kb["embedding_dim"]),
            embedding_connection_id=(
                str(kb["embedding_connection_id"]) if kb.get("embedding_connection_id") else None
            ),
            session_id=None,
            mode=pipeline_mode,  # type: ignore[arg-type]
            query=case.question,
            metadata_filter=case.metadata_filter,
            bypass_cache=True,
            exclude_expired_documents=bool(r_cfg.get("exclude_expired_documents", True)),
            system_prompt=str(kb.get("system_prompt") or ""),
            retrieval_config=r_cfg,
            prompt_config=dict(kb.get("prompt_config") or {}),
            generation_config=dict(kb.get("generation_config") or {}),
            guardrail_config=dict(kb.get("guardrail_config") or {}),
            include_citations=True,
            queried_kb_ids=[run_cfg.kb_id],
        )
        runtime = PipelineRuntime(
            vector_store=self._vector_store,
            embedder=self._embedder,
            reranker_registry=self._reranker_registry,
            embedding_spec=ctx.embedding_spec,
            embedding_api_key=ctx.embedding_api_key,
            embedding_base_url=ctx.embedding_base_url,
            embedding_auth_header_name=ctx.embedding_auth_header_name,
            embedding_auth_header_prefix=ctx.embedding_auth_header_prefix,
            embedding_custom_headers=ctx.embedding_custom_headers,
            reranker_api_key=ctx.reranker_api_key,
            reranker_model_id=ctx.reranker_model_id,
            reranker_base_url=ctx.reranker_base_url,
            semantic_cache=None,
            bypass_cache=True,
            queried_kb_ids=[run_cfg.kb_id],
            rewrite_llm=ctx.rewrite_llm,
            primary_llm=ctx.primary_llm,
            fallback_llm=ctx.fallback_llm,
            queue_manager=self._queue_manager,
            user_id="eval-runner",
        )

        try:
            final_state = await pipeline.execute(initial_state, runtime)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            err_text = str(exc)[:300] or "Pipeline execution error"
            return EvalCaseResult(
                workspace_id=run_cfg.workspace_id,
                run_id=run_cfg.run_id,
                case_id=case.id,
                question=case.question,
                error_message=err_text,
            )

        include_gen = run_cfg.mode == "full_rag"
        scores = await self._metric_registry.evaluate_all(
            EvalEvaluationInput(
                case=case,
                state=final_state,
                judge_llm=judge_llm,
                queue_manager=self._queue_manager,
            ),
            include_generation=include_gen,
        )

        judge_rationale: Dict[str, str] = {}
        for key in ("faithfulness", "answer_relevancy", "answer_correctness"):
            if key in scores and scores[key].rationale:
                judge_rationale[key] = scores[key].rationale

        return EvalCaseResult(
            workspace_id=run_cfg.workspace_id,
            run_id=run_cfg.run_id,
            case_id=case.id,
            question=case.question,
            generated_answer=final_state.generated_text if include_gen else None,
            abstained=bool(final_state.abstained),
            retrieved_chunks=_serialize_retrieved_chunks(final_state.selected_chunks),
            citations=list(final_state.citations),
            recall_at_k=scores["recall_at_k"].score if "recall_at_k" in scores else None,
            mrr=scores["mrr"].score if "mrr" in scores else None,
            ndcg=scores["ndcg"].score if "ndcg" in scores else None,
            citation_hit=scores["citation_hit"].passed if "citation_hit" in scores else None,
            abstention_correct=(
                scores["abstention_correct"].passed if "abstention_correct" in scores else None
            ),
            faithfulness_score=scores["faithfulness"].score if "faithfulness" in scores else None,
            answer_relevancy_score=(
                scores["answer_relevancy"].score if "answer_relevancy" in scores else None
            ),
            answer_correctness_score=(
                scores["answer_correctness"].score if "answer_correctness" in scores else None
            ),
            judge_rationale=judge_rationale,
            stage_timings_ms=dict(final_state.stage_timings_ms or {}),
            latency_ms=int(final_state.latency_ms or 0),
            input_tokens=int(final_state.input_tokens or 0),
            output_tokens=int(final_state.output_tokens or 0),
        )

    async def execute_run(self, eval_run_id: str) -> Dict[str, Any]:
        """Execute an eval run end-to-end with cooperative cancellation and aggregation."""
        run_cfg, current_status, cases = await self._store.load_run_with_cases(
            eval_run_id, self._max_cases_per_run
        )
        if current_status == "cancelled":
            existing = await self._store.list_run_results(eval_run_id)
            agg = compute_aggregate_metrics(existing, total_cases=len(cases))
            await self._store.finalize_run(eval_run_id, "cancelled", agg)
            return {
                "run_id": eval_run_id,
                "status": "cancelled",
                "aggregate_metrics": agg.model_dump(),
            }

        started = await self._store.mark_run_running(eval_run_id, len(cases))
        if not started:
            existing = await self._store.list_run_results(eval_run_id)
            agg = compute_aggregate_metrics(existing, total_cases=len(cases))
            await self._store.finalize_run(eval_run_id, "cancelled", agg)
            return {
                "run_id": eval_run_id,
                "status": "cancelled",
                "aggregate_metrics": agg.model_dump(),
            }

        if not cases:
            empty_agg = compute_aggregate_metrics([], total_cases=0)
            await self._store.finalize_run(eval_run_id, "completed", empty_agg)
            return {
                "run_id": eval_run_id,
                "status": "completed",
                "aggregate_metrics": empty_agg.model_dump(),
            }

        try:
            ctx, judge_llm = await self._context_loader(
                workspace_id=run_cfg.workspace_id,
                kb_id=run_cfg.kb_id,
                llm_connection_id=run_cfg.llm_connection_id,
                judge_llm_connection_id=run_cfg.judge_llm_connection_id,
                config_overrides=run_cfg.config_overrides.model_dump(exclude_none=True),
                require_chat_llm=(run_cfg.mode == "full_rag"),
            )
        except Exception as exc:
            err_msg = str(exc)[:400] or "Failed to load evaluation context."
            empty_agg = compute_aggregate_metrics([], total_cases=len(cases))
            await self._store.finalize_run(
                eval_run_id, "failed", empty_agg, error_message=err_msg
            )
            raise

        pipeline = (
            build_chat_pipeline() if run_cfg.mode == "full_rag" else build_retrieval_pipeline()
        )
        semaphore = asyncio.Semaphore(self._case_concurrency)
        cancel_requested = False

        async def _run_case_guarded(case: EvalCase) -> None:
            nonlocal cancel_requested
            async with semaphore:
                if cancel_requested or await self._store.is_run_cancelled(eval_run_id):
                    cancel_requested = True
                    return
                case_result = await self._evaluate_single_case(
                    run_cfg=run_cfg,
                    case=case,
                    ctx=ctx,
                    judge_llm=judge_llm,
                    pipeline=pipeline,
                )
                await self._store.save_case_result(case_result)

        await asyncio.gather(*(_run_case_guarded(case) for case in cases))

        final_results = await self._store.list_run_results(eval_run_id)
        agg = compute_aggregate_metrics(final_results, total_cases=len(cases))
        was_cancelled = cancel_requested or await self._store.is_run_cancelled(eval_run_id)
        final_status: EvalRunStatus = "cancelled" if was_cancelled else "completed"
        await self._store.finalize_run(eval_run_id, final_status, agg)
        logger.info(
            "Eval run %s finished status=%s completed=%d/%d mode=%s",
            eval_run_id,
            final_status,
            len(final_results),
            len(cases),
            run_cfg.mode,
        )
        return {
            "run_id": eval_run_id,
            "status": final_status,
            "aggregate_metrics": agg.model_dump(),
        }
