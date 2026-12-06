"""D3: Ingestion-time PII scrubbing across extracted segments and headings before DB save."""

from __future__ import annotations

from typing import List, Set

from schemas.contracts import (
    DocumentQualityMetrics,
    ExtractedSegment,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.pipeline.pii import redact_pii_with_details
from services.ports.preprocessor import BaseDocumentPreprocessor


class IngestPiiScrubber(BaseDocumentPreprocessor):
    """Masks built-in and custom regex PII rules prior to chunking and persistence."""

    stage_name = "ingest_pii_scrubber"

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        return bool(config.ingest_pii_redaction.enabled)

    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        if not self.is_enabled(config):
            return doc

        pii_cfg = config.ingest_pii_redaction
        entities = list(pii_cfg.entities)
        custom_patterns = list(pii_cfg.custom_patterns)
        matched_entities: Set[str] = set(metrics.pii_redacted_entities)
        total_count = metrics.pii_redacted_count

        if not doc.segments:
            scrubbed_full, found, count = redact_pii_with_details(
                doc.full_text,
                entities,
                custom_patterns=custom_patterns,
            )
            matched_entities.update(found)
            total_count += count
            metrics.pii_redacted_entities = sorted(matched_entities)
            metrics.pii_redacted_count = total_count
            return doc.model_copy(update={"full_text": scrubbed_full})

        scrubbed_segments: List[ExtractedSegment] = []
        for seg in doc.segments:
            scrubbed_text, found, count = redact_pii_with_details(
                seg.text,
                entities,
                custom_patterns=custom_patterns,
            )
            matched_entities.update(found)
            total_count += count

            meta = dict(seg.metadata)
            raw_heading = meta.get("section_heading")
            if isinstance(raw_heading, str) and raw_heading:
                scrubbed_heading, h_found, h_count = redact_pii_with_details(
                    raw_heading,
                    entities,
                    custom_patterns=custom_patterns,
                )
                meta["section_heading"] = scrubbed_heading
                matched_entities.update(h_found)
                total_count += h_count

            if scrubbed_text.strip():
                scrubbed_segments.append(ExtractedSegment(text=scrubbed_text, metadata=meta))

        metrics.pii_redacted_entities = sorted(matched_entities)
        metrics.pii_redacted_count = total_count
        full_text = "\n\n".join(s.text for s in scrubbed_segments if s.text)
        return doc.model_copy(update={"segments": scrubbed_segments, "full_text": full_text})
