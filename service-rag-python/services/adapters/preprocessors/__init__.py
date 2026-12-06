"""Concrete document preprocessors, chunk filters, and composable preprocessing pipeline."""

from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

from schemas.contracts import (
    DocumentChunk,
    DocumentQualityMetrics,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.adapters.preprocessors.boilerplate_filter import BoilerplateFilter
from services.adapters.preprocessors.chunk_quality_filter import ChunkQualityFilter
from services.adapters.preprocessors.ingest_pii_scrubber import IngestPiiScrubber
from services.adapters.preprocessors.metadata_enricher import MetadataEnricher
from services.adapters.preprocessors.tabular_serializer import (
    TabularSerializerPreprocessor,
    clean_table_matrix,
    convert_markdown_tables_to_row_kv,
    serialize_table,
)
from services.adapters.preprocessors.text_normalizer import TextNormalizer
from services.ports.preprocessor import PreprocessorRegistry

DEFAULT_PREPROCESSOR_ORDER: Tuple[str, ...] = (
    "text_normalizer",
    "boilerplate_filter",
    "ingest_pii_scrubber",
    "tabular_serializer",
    "metadata_enricher",
)


def build_default_preprocessor_registry() -> PreprocessorRegistry:
    """Instantiate a ``PreprocessorRegistry`` with all Phase 8 D1-D6 adapters."""
    registry = PreprocessorRegistry()
    for stage in (
        TextNormalizer(),
        BoilerplateFilter(),
        IngestPiiScrubber(),
        TabularSerializerPreprocessor(),
        MetadataEnricher(),
    ):
        registry.register(stage)
    registry.register_chunk_filter(ChunkQualityFilter())
    return registry


class DocumentPreprocessingPipeline:
    """Executes registered D1-D5 preprocessors and D6 chunk filters from ``PreprocessorRegistry``."""

    def __init__(
        self,
        registry: PreprocessorRegistry,
        *,
        stage_order: Sequence[str] = DEFAULT_PREPROCESSOR_ORDER,
        chunk_filter_name: str = "chunk_quality_filter",
    ) -> None:
        self._registry = registry
        self._stage_order = tuple(stage_order)
        self._chunk_filter_name = chunk_filter_name

    def process(
        self,
        doc: NormalizedDocument,
        config: Optional[KbProcessingConfig] = None,
        initial_metrics: Optional[DocumentQualityMetrics] = None,
    ) -> Tuple[NormalizedDocument, DocumentQualityMetrics]:
        """Run enabled document preprocessors in order and return ``(doc, metrics)``."""
        cfg = config or KbProcessingConfig()
        metrics = initial_metrics.model_copy(deep=True) if initial_metrics else DocumentQualityMetrics()

        # Seed parser-level layout telemetry when present on the NormalizedDocument.
        doc_meta = doc.metadata or {}
        if metrics.tables_extracted == 0 and isinstance(doc_meta.get("tables_extracted"), int):
            metrics.tables_extracted = max(0, int(doc_meta["tables_extracted"]))
        if metrics.blank_pages_skipped == 0 and isinstance(doc_meta.get("blank_pages_skipped"), int):
            metrics.blank_pages_skipped = max(0, int(doc_meta["blank_pages_skipped"]))
        if metrics.embedded_images_ocred == 0 and isinstance(doc_meta.get("embedded_images_ocred"), int):
            metrics.embedded_images_ocred = max(0, int(doc_meta["embedded_images_ocred"]))

        current = doc
        for stage_name in self._stage_order:
            stage = self._registry.get(stage_name)
            if stage.is_enabled(cfg):
                current = stage.process(current, cfg, metrics)
        return current, metrics

    def filter_chunks(
        self,
        chunks: List[DocumentChunk],
        config: Optional[KbProcessingConfig],
        metrics: DocumentQualityMetrics,
    ) -> List[DocumentChunk]:
        """Run the registered chunk quality filter over emitted chunks."""
        cfg = config or KbProcessingConfig()
        chunk_filter = self._registry.get_chunk_filter(self._chunk_filter_name)
        return chunk_filter.filter_chunks(chunks, cfg, metrics)


def build_default_preprocessing_pipeline(
    registry: Optional[PreprocessorRegistry] = None,
) -> DocumentPreprocessingPipeline:
    """Build the default D1-D6 preprocessing pipeline."""
    return DocumentPreprocessingPipeline(registry or build_default_preprocessor_registry())


__all__ = [
    "BoilerplateFilter",
    "ChunkQualityFilter",
    "DEFAULT_PREPROCESSOR_ORDER",
    "DocumentPreprocessingPipeline",
    "IngestPiiScrubber",
    "MetadataEnricher",
    "TabularSerializerPreprocessor",
    "TextNormalizer",
    "build_default_preprocessing_pipeline",
    "build_default_preprocessor_registry",
    "clean_table_matrix",
    "convert_markdown_tables_to_row_kv",
    "serialize_table",
]
