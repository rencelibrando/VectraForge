"""Hexagonal port and registry for Eval Studio evaluation metrics."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from schemas.contracts import ContextState, EvalCase
from services.ports.llm import BaseLLMProvider

if TYPE_CHECKING:
    from core.queue_manager import QueryQueueManager


class EvalMetricScore(BaseModel):
    """Typed metric outcome produced by a ``BaseEvalMetric`` adapter."""

    model_config = ConfigDict(extra="forbid")

    metric_name: str
    score: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    passed: Optional[bool] = None
    rationale: str = ""
    details: Dict[str, Any] = Field(default_factory=dict)


@dataclass(frozen=True)
class EvalEvaluationInput:
    """Standardized input passed to every ``BaseEvalMetric`` adapter."""

    case: EvalCase
    state: ContextState
    judge_llm: Optional[BaseLLMProvider] = None
    queue_manager: Optional[QueryQueueManager] = None
    user_id: str = "eval-runner"


class BaseEvalMetric(ABC):
    """Abstract port for deterministic retrieval and LLM-as-a-Judge metrics."""

    name: str = "metric"
    category: Literal["retrieval", "generation"] = "retrieval"
    requires_judge_llm: bool = False

    @abstractmethod
    async def evaluate(self, eval_input: EvalEvaluationInput) -> EvalMetricScore:
        """Compute this metric for a single evaluated case."""
        ...


class EvalMetricRegistry:
    """Open/Closed registry for pluggable evaluation metrics."""

    def __init__(self) -> None:
        self._metrics: Dict[str, BaseEvalMetric] = {}

    def register(self, metric: BaseEvalMetric) -> None:
        name = str(getattr(metric, "name", "") or "").strip()
        if not name:
            raise ValueError("Metric name must be a non-empty string.")
        self._metrics[name] = metric

    def get(self, name: str) -> BaseEvalMetric:
        key = str(name or "").strip()
        if key not in self._metrics:
            raise KeyError(f"Unknown evaluation metric '{key}'.")
        return self._metrics[key]

    def list_names(self) -> List[str]:
        return list(self._metrics.keys())

    def list_metrics(
        self,
        *,
        category: Optional[Literal["retrieval", "generation"]] = None,
    ) -> List[BaseEvalMetric]:
        items = list(self._metrics.values())
        if category is None:
            return items
        return [m for m in items if m.category == category]

    async def evaluate_all(
        self,
        eval_input: EvalEvaluationInput,
        *,
        include_generation: bool = True,
    ) -> Dict[str, EvalMetricScore]:
        """Evaluate all registered metrics matching the active run mode."""
        results: Dict[str, EvalMetricScore] = {}
        for name, metric in self._metrics.items():
            if not include_generation and metric.category == "generation":
                continue
            results[name] = await metric.evaluate(eval_input)
        return results
