"""Deterministic retrieval and abstention metrics for Eval Studio."""

from __future__ import annotations

import math
from typing import Iterable, Optional, Set, Tuple

from schemas.contracts import CitationItem, EvalCase, RetrievedChunk
from services.ports.evaluation import BaseEvalMetric, EvalEvaluationInput, EvalMetricScore


def _extract_page_number(metadata: dict) -> Optional[int]:
    raw = (metadata or {}).get("page_number")
    if raw is None or isinstance(raw, bool):
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def _normalized_targets(case: EvalCase) -> Tuple[Set[str], Set[int]]:
    doc_ids = {str(d).strip() for d in case.expected_document_ids if str(d or "").strip()}
    pages = {int(p) for p in case.expected_pages}
    return doc_ids, pages


def _item_matches(
    doc_id: str,
    page_number: Optional[int],
    expected_docs: Set[str],
    expected_pages: Set[int],
) -> bool:
    if expected_docs and doc_id not in expected_docs:
        return False
    if expected_pages and (page_number is None or page_number not in expected_pages):
        return False
    return bool(expected_docs or expected_pages)


def _target_key(
    doc_id: str,
    page_number: Optional[int],
    expected_docs: Set[str],
    expected_pages: Set[int],
) -> str:
    if len(expected_docs) == 1 and expected_pages:
        return f"{doc_id}:p{page_number}"
    if expected_docs:
        return doc_id
    return f"p{page_number}"


def _expected_target_count(expected_docs: Set[str], expected_pages: Set[int]) -> int:
    if len(expected_docs) == 1 and expected_pages:
        return len(expected_pages)
    if expected_docs:
        return len(expected_docs)
    return len(expected_pages)


def _chunk_match_positions(
    chunks: Iterable[RetrievedChunk],
    expected_docs: Set[str],
    expected_pages: Set[int],
) -> Tuple[list[bool], Set[str]]:
    matches: list[bool] = []
    hit_keys: Set[str] = set()
    for chunk in chunks:
        doc_id = str(chunk.document_id)
        page = _extract_page_number(chunk.metadata)
        matched = _item_matches(doc_id, page, expected_docs, expected_pages)
        matches.append(matched)
        if matched:
            hit_keys.add(_target_key(doc_id, page, expected_docs, expected_pages))
    return matches, hit_keys


class RecallAtKMetric(BaseEvalMetric):
    """Fraction of expected documents/pages found in top-K retrieved chunks."""

    name = "recall_at_k"
    category = "retrieval"

    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        expected_docs, expected_pages = _normalized_targets(eval_input.case)
        total_targets = _expected_target_count(expected_docs, expected_pages)
        if total_targets == 0:
            return EvalMetricScore(
                metric_name=self.name,
                score=None,
                rationale="No expected documents or pages specified on case.",
            )

        _, hit_keys = _chunk_match_positions(
            eval_input.state.selected_chunks,
            expected_docs,
            expected_pages,
        )
        score = round(min(1.0, len(hit_keys) / total_targets), 4)
        return EvalMetricScore(
            metric_name=self.name,
            score=score,
            details={"matched_targets": len(hit_keys), "total_targets": total_targets},
        )


class MrrMetric(BaseEvalMetric):
    """Mean Reciprocal Rank (1/rank of first matching chunk)."""

    name = "mrr"
    category = "retrieval"

    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        expected_docs, expected_pages = _normalized_targets(eval_input.case)
        if not expected_docs and not expected_pages:
            return EvalMetricScore(
                metric_name=self.name,
                score=None,
                rationale="No expected documents or pages specified on case.",
            )

        matches, _ = _chunk_match_positions(
            eval_input.state.selected_chunks,
            expected_docs,
            expected_pages,
        )
        for idx, is_hit in enumerate(matches, start=1):
            if is_hit:
                return EvalMetricScore(
                    metric_name=self.name,
                    score=round(1.0 / idx, 4),
                    details={"first_hit_rank": idx},
                )
        return EvalMetricScore(
            metric_name=self.name,
            score=0.0,
            details={"first_hit_rank": None},
        )


class NdcgMetric(BaseEvalMetric):
    """Normalized Discounted Cumulative Gain with unique target credit (bounded [0, 1])."""

    name = "ndcg"
    category = "retrieval"

    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        expected_docs, expected_pages = _normalized_targets(eval_input.case)
        total_targets = _expected_target_count(expected_docs, expected_pages)
        if total_targets == 0:
            return EvalMetricScore(
                metric_name=self.name,
                score=None,
                rationale="No expected documents or pages specified on case.",
            )

        chunks = eval_input.state.selected_chunks
        if not chunks:
            return EvalMetricScore(metric_name=self.name, score=0.0)

        seen_targets: Set[str] = set()
        dcg = 0.0
        for idx, chunk in enumerate(chunks, start=1):
            doc_id = str(chunk.document_id)
            page = _extract_page_number(chunk.metadata)
            if not _item_matches(doc_id, page, expected_docs, expected_pages):
                continue
            key = _target_key(doc_id, page, expected_docs, expected_pages)
            if key in seen_targets:
                continue
            seen_targets.add(key)
            dcg += 1.0 / math.log2(idx + 1)

        ideal_count = min(len(chunks), total_targets)
        idcg = sum(1.0 / math.log2(rank + 1) for rank in range(1, ideal_count + 1))
        if idcg <= 0.0:
            return EvalMetricScore(metric_name=self.name, score=0.0)

        return EvalMetricScore(
            metric_name=self.name,
            score=round(min(1.0, dcg / idcg), 4),
        )


class CitationHitMetric(BaseEvalMetric):
    """Verifies at least one emitted citation points to an expected document/page."""

    name = "citation_hit"
    category = "retrieval"

    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        expected_docs, expected_pages = _normalized_targets(eval_input.case)
        if not expected_docs and not expected_pages:
            return EvalMetricScore(
                metric_name=self.name,
                score=None,
                passed=None,
                rationale="No expected documents or pages specified on case.",
            )

        citations: list[CitationItem] = list(eval_input.state.citations or [])
        hit = any(
            _item_matches(
                str(citation.document_id),
                citation.page_number,
                expected_docs,
                expected_pages,
            )
            for citation in citations
        )
        return EvalMetricScore(
            metric_name=self.name,
            score=1.0 if hit else 0.0,
            passed=hit,
            details={"citation_count": len(citations)},
        )


class AbstentionAccuracyMetric(BaseEvalMetric):
    """Checks abstention behavior for out-of-scope vs answerable cases."""

    name = "abstention_correct"
    category = "retrieval"

    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        state = eval_input.state
        if state.mode == "retrieve":
            actual_abstained = bool(state.abstained or len(state.selected_chunks) == 0)
        else:
            actual_abstained = bool(state.abstained)

        expected = bool(eval_input.case.expect_abstention)
        passed = actual_abstained == expected
        return EvalMetricScore(
            metric_name=self.name,
            score=1.0 if passed else 0.0,
            passed=passed,
            details={"expected_abstention": expected, "actual_abstained": actual_abstained},
        )
