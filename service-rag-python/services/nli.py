"""Domain-agnostic optional NLI faithfulness verification via workspace BaseLLMProvider.

Computes standard RAGAS Faithfulness:
    F = |V_entailed| / |S_total|

Evaluates atomic factual claims extracted from a generated answer against retrieved
knowledge base chunks. Uses the workspace's configured ``BaseLLMProvider`` when
available and gracefully falls back to deterministic lexical entailment if the
model returns unparseable output or is unavailable.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import List, Literal, Optional, Sequence, Union

from schemas.contracts import ClaimVerdictItem, RetrievedChunk
from services.ports.llm import BaseLLMProvider

logger = logging.getLogger(__name__)

DEFAULT_NLI_THRESHOLD = 0.80
MAX_CLAIMS_EVALUATED = 12
MIN_CLAIM_CHARS = 16

_STOPWORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can",
        "could", "did", "do", "does", "for", "from", "had", "has", "have", "in",
        "into", "is", "it", "its", "may", "might", "must", "of", "on", "or",
        "shall", "should", "that", "the", "their", "them", "there", "these",
        "they", "this", "those", "to", "was", "were", "will", "with", "would",
    }
)

_DISCOURSE_PREFIXES = (
    "in summary",
    "in conclusion",
    "to summarize",
    "to conclude",
    "as mentioned",
    "as noted",
    "please note",
    "for more details",
    "for further information",
    "i hope this helps",
    "let me know if",
    "feel free to",
    "here is",
    "here are",
    "below is",
    "below are",
)

_NEGATION_RE = re.compile(
    r"\b(?:not|no|never|cannot|can't|won't|don't|doesn't|didn't|without|none|prohibited|forbidden)\b",
    re.IGNORECASE,
)


@dataclass
class FaithfulnessResult:
    """Aggregate faithfulness verification result for a generated answer."""

    score: float
    score_percent: float
    status: Literal["grounded", "unverified", "skipped"]
    claims_total: int
    claims_entailed: int
    claims_neutral: int
    claims_contradicted: int
    verdicts: List[ClaimVerdictItem] = field(default_factory=list)
    engine: Literal["llm", "lexical_fallback", "skipped"] = "llm"


def _strip_markdown_noise(text: str) -> str:
    cleaned = re.sub(r"```[\s\S]*?```", " ", text or "")
    cleaned = re.sub(r"!\[[^\]]*\]\([^)]+\)", " ", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
    cleaned = re.sub(r"(?m)^\s*#{1,6}\s+.*$", "", cleaned)
    cleaned = re.sub(r"(?m)^\s*[-*_]{3,}\s*$", "", cleaned)
    cleaned = re.sub(r"[`*_~]+", "", cleaned)
    return cleaned


def decompose_claims(text: str, *, max_claims: int = MAX_CLAIMS_EVALUATED) -> List[str]:
    """Split a generated answer into atomic factual statements for grounding checks."""
    cleaned = _strip_markdown_noise(text)
    if not cleaned.strip():
        return []

    raw_lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    claims: List[str] = []
    seen: set[str] = set()

    for line in raw_lines:
        stripped = re.sub(r"^(?:[-*•]|\d+[.)])\s+", "", line).strip()
        if not stripped:
            continue
        sentences = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(])", stripped)
        for sentence in sentences:
            candidate = " ".join(sentence.split()).strip()
            candidate = re.sub(r"\s*\[\d+\]\s*", " ", candidate).strip()
            if len(candidate) < MIN_CLAIM_CHARS or candidate.endswith("?"):
                continue
            low = candidate.lower()
            if any(low.startswith(prefix) for prefix in _DISCOURSE_PREFIXES):
                continue
            if low in seen:
                continue
            seen.add(low)
            claims.append(candidate)
            if len(claims) >= max_claims:
                return claims

    return claims


def _content_tokens(text: str) -> set[str]:
    tokens = set(re.findall(r"\b[a-z0-9]{2,}\b", (text or "").lower()))
    return tokens - _STOPWORDS


def _normalize_premises(chunks: Sequence[Union[RetrievedChunk, str]]) -> List[str]:
    premises: List[str] = []
    for item in chunks:
        text = item.content if isinstance(item, RetrievedChunk) else str(item or "")
        collapsed = " ".join(text.split()).strip()
        if collapsed:
            premises.append(collapsed)
    return premises


def score_faithfulness_lexical(
    answer: str,
    chunks: Sequence[Union[RetrievedChunk, str]],
    *,
    min_score_threshold: float = DEFAULT_NLI_THRESHOLD,
    max_claims: int = MAX_CLAIMS_EVALUATED,
) -> FaithfulnessResult:
    """Deterministic lexical entailment verifier used as fallback and for unit testing."""
    claims = decompose_claims(answer, max_claims=max_claims)
    premises = _normalize_premises(chunks)
    if not claims:
        return FaithfulnessResult(
            score=1.0,
            score_percent=100.0,
            status="skipped",
            claims_total=0,
            claims_entailed=0,
            claims_neutral=0,
            claims_contradicted=0,
            verdicts=[],
            engine="skipped",
        )

    if not premises:
        verdicts = [
            ClaimVerdictItem(
                claim=claim,
                verdict="neutral",
                rationale="No retrieved context chunks available to support this claim.",
            )
            for claim in claims
        ]
        return FaithfulnessResult(
            score=0.0,
            score_percent=0.0,
            status="unverified",
            claims_total=len(claims),
            claims_entailed=0,
            claims_neutral=len(claims),
            claims_contradicted=0,
            verdicts=verdicts,
            engine="lexical_fallback",
        )

    premise_token_sets = [_content_tokens(p) for p in premises]
    union_tokens: set[str] = set().union(*premise_token_sets)
    verdicts: List[ClaimVerdictItem] = []

    for claim in claims:
        c_tokens = _content_tokens(claim)
        if not c_tokens:
            verdicts.append(
                ClaimVerdictItem(
                    claim=claim,
                    verdict="neutral",
                    rationale="No factual tokens extracted from claim.",
                )
            )
            continue

        best_idx = 0
        best_cov = 0.0
        for idx, p_tokens in enumerate(premise_token_sets):
            cov = len(c_tokens & p_tokens) / len(c_tokens)
            if cov > best_cov:
                best_cov = cov
                best_idx = idx

        union_cov = len(c_tokens & union_tokens) / len(c_tokens)
        best_premise = premises[best_idx]
        claim_neg = bool(_NEGATION_RE.search(claim))
        premise_neg = bool(_NEGATION_RE.search(best_premise))

        if best_cov >= 0.55 and claim_neg != premise_neg:
            verdicts.append(
                ClaimVerdictItem(
                    claim=claim,
                    verdict="contradicted",
                    rationale="Polarity mismatch against highest-overlap excerpt.",
                )
            )
        elif best_cov >= 0.50 or union_cov >= 0.65:
            verdicts.append(
                ClaimVerdictItem(
                    claim=claim,
                    verdict="entailed",
                    rationale=f"Supported by retrieved context (overlap {max(best_cov, union_cov):.0%}).",
                )
            )
        else:
            verdicts.append(
                ClaimVerdictItem(
                    claim=claim,
                    verdict="neutral",
                    rationale=f"Insufficient lexical support in excerpts (overlap {union_cov:.0%}).",
                )
            )

    return _aggregate_verdicts(
        verdicts,
        min_score_threshold=min_score_threshold,
        engine="lexical_fallback",
    )


def _aggregate_verdicts(
    verdicts: List[ClaimVerdictItem],
    *,
    min_score_threshold: float,
    engine: Literal["llm", "lexical_fallback", "skipped"],
) -> FaithfulnessResult:
    total = len(verdicts)
    if total == 0:
        return FaithfulnessResult(
            score=1.0,
            score_percent=100.0,
            status="skipped",
            claims_total=0,
            claims_entailed=0,
            claims_neutral=0,
            claims_contradicted=0,
            verdicts=[],
            engine="skipped",
        )

    entailed = sum(1 for v in verdicts if v.verdict == "entailed")
    neutral = sum(1 for v in verdicts if v.verdict == "neutral")
    contradicted = sum(1 for v in verdicts if v.verdict == "contradicted")
    score = entailed / total
    score_percent = round(score * 100.0, 2)
    status: Literal["grounded", "unverified"] = (
        "grounded"
        if score >= float(min_score_threshold) and contradicted == 0
        else "unverified"
    )
    return FaithfulnessResult(
        score=score,
        score_percent=score_percent,
        status=status,
        claims_total=total,
        claims_entailed=entailed,
        claims_neutral=neutral,
        claims_contradicted=contradicted,
        verdicts=verdicts,
        engine=engine,
    )


def _extract_json_array(raw_text: str) -> Optional[List[dict]]:
    text = (raw_text or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fenced:
        text = fenced.group(1).strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("[")
        end = text.rfind("]")
        if start == -1 or end <= start:
            return None
        try:
            parsed = json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            return None

    if isinstance(parsed, dict) and isinstance(parsed.get("verdicts"), list):
        return [item for item in parsed["verdicts"] if isinstance(item, dict)]
    if isinstance(parsed, list):
        return [item for item in parsed if isinstance(item, dict)]
    return None


def _build_nli_messages(claims: Sequence[str], premises: Sequence[str]) -> List[dict]:
    context_text = "\n\n".join(
        f"[Excerpt {idx + 1}]\n{premise[:1200]}" for idx, premise in enumerate(premises[:10])
    )
    claims_text = "\n".join(f"{idx + 1}. {claim}" for idx, claim in enumerate(claims))
    system_msg = (
        "You are a strict factual grounding evaluator. For each numbered claim, decide "
        "whether the provided context excerpts entail it, contradict it, or do not provide "
        "enough evidence (neutral). Respond ONLY with a JSON array of objects, each having "
        'keys "index" (1-based int), "verdict" ("entailed" | "neutral" | "contradicted"), '
        'and "rationale" (short string).'
    )
    user_msg = (
        f"<context>\n{context_text}\n</context>\n\n"
        f"<claims>\n{claims_text}\n</claims>\n\n"
        "Return the JSON array now."
    )
    return [
        {"role": "system", "content": system_msg},
        {"role": "user", "content": user_msg},
    ]


async def score_faithfulness_async(
    answer: str,
    chunks: Sequence[Union[RetrievedChunk, str]],
    *,
    llm_provider: Optional[BaseLLMProvider] = None,
    min_score_threshold: float = DEFAULT_NLI_THRESHOLD,
    max_claims: int = MAX_CLAIMS_EVALUATED,
) -> FaithfulnessResult:
    """Evaluate answer faithfulness using the workspace LLM provider with lexical fallback."""
    claims = decompose_claims(answer, max_claims=max_claims)
    premises = _normalize_premises(chunks)

    if not claims:
        return FaithfulnessResult(
            score=1.0,
            score_percent=100.0,
            status="skipped",
            claims_total=0,
            claims_entailed=0,
            claims_neutral=0,
            claims_contradicted=0,
            verdicts=[],
            engine="skipped",
        )

    if not premises or llm_provider is None:
        return score_faithfulness_lexical(
            answer,
            premises,
            min_score_threshold=min_score_threshold,
            max_claims=max_claims,
        )

    try:
        raw_output = await llm_provider.complete_chat(
            _build_nli_messages(claims, premises),
            temperature=0.0,
            max_tokens=1024,
        )
        parsed = _extract_json_array(raw_output)
        if not parsed:
            raise ValueError("NLI model did not return a valid JSON verdict array.")

        by_index = {}
        for pos, item in enumerate(parsed):
            raw_idx = item.get("index", pos + 1)
            try:
                idx = int(raw_idx)
            except (TypeError, ValueError):
                idx = pos + 1
            verdict_raw = str(item.get("verdict", "neutral")).strip().lower()
            if verdict_raw not in ("entailed", "neutral", "contradicted"):
                verdict_raw = "neutral"
            by_index[idx] = (
                verdict_raw,
                str(item.get("rationale", "")).strip()[:240],
            )

        verdicts: List[ClaimVerdictItem] = []
        for idx, claim in enumerate(claims, start=1):
            verdict_label, rationale = by_index.get(
                idx,
                ("neutral", "Claim omitted from evaluator output."),
            )
            verdicts.append(
                ClaimVerdictItem(
                    claim=claim,
                    verdict=verdict_label,  # type: ignore[arg-type]
                    rationale=rationale,
                )
            )
        return _aggregate_verdicts(
            verdicts,
            min_score_threshold=min_score_threshold,
            engine="llm",
        )
    except Exception as exc:
        logger.warning("LLM NLI verification failed; using lexical fallback: %s", exc)
        return score_faithfulness_lexical(
            answer,
            premises,
            min_score_threshold=min_score_threshold,
            max_claims=max_claims,
        )
