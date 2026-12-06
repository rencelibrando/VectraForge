"""Abstract document preprocessor & chunk quality filter ports and registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Dict, List

from schemas.contracts import (
    DocumentChunk,
    DocumentQualityMetrics,
    KbProcessingConfig,
    NormalizedDocument,
)


class BaseDocumentPreprocessor(ABC):
    """Hexagonal port transforming a ``NormalizedDocument`` prior to chunking."""

    stage_name: str = ""

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        """Return True when this preprocessor stage should run for ``config``."""
        return True

    @abstractmethod
    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        """Clean, scrub, or enrich ``doc`` and update ``metrics`` in place."""
        ...


class BaseChunkFilter(ABC):
    """Hexagonal port filtering low-signal or duplicate chunks before embedding."""

    filter_name: str = ""

    @abstractmethod
    def filter_chunks(
        self,
        chunks: List[DocumentChunk],
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> List[DocumentChunk]:
        """Filter and re-index ``chunks`` according to ``config`` and record stats."""
        ...


class PreprocessorRegistry:
    """Registry mapping stage/filter names to concrete preprocessor adapters."""

    def __init__(self) -> None:
        self._stages: Dict[str, BaseDocumentPreprocessor] = {}
        self._filters: Dict[str, BaseChunkFilter] = {}

    def register(self, preprocessor: BaseDocumentPreprocessor) -> None:
        key = (preprocessor.stage_name or "").strip().lower()
        if not key:
            raise ValueError("Preprocessor must declare a non-empty stage_name.")
        self._stages[key] = preprocessor

    def register_preprocessor(self, preprocessor: BaseDocumentPreprocessor) -> None:
        self.register(preprocessor)

    def get(self, stage_name: str) -> BaseDocumentPreprocessor:
        key = (stage_name or "").strip().lower()
        adapter = self._stages.get(key)
        if adapter is None:
            available = ", ".join(self.list_stages()) or "<none>"
            raise KeyError(f"Unknown preprocessor '{key}'. Registered: {available}")
        return adapter

    def get_preprocessor(self, stage_name: str) -> BaseDocumentPreprocessor:
        return self.get(stage_name)

    def list_stages(self) -> List[str]:
        return sorted(self._stages.keys())

    def list_preprocessors(self) -> List[str]:
        return self.list_stages()

    def register_chunk_filter(self, chunk_filter: BaseChunkFilter) -> None:
        key = (chunk_filter.filter_name or "").strip().lower()
        if not key:
            raise ValueError("Chunk filter must declare a non-empty filter_name.")
        self._filters[key] = chunk_filter

    def get_chunk_filter(self, filter_name: str) -> BaseChunkFilter:
        key = (filter_name or "").strip().lower()
        adapter = self._filters.get(key)
        if adapter is None:
            available = ", ".join(self.list_chunk_filters()) or "<none>"
            raise KeyError(f"Unknown chunk filter '{key}'. Registered: {available}")
        return adapter

    def list_chunk_filters(self) -> List[str]:
        return sorted(self._filters.keys())
