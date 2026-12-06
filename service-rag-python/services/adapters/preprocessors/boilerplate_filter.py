"""D2: Repeating header/footer, page-number, and TOC dot-leader boilerplate removal."""

from __future__ import annotations

import math
import re
from collections import Counter
from typing import Dict, List, Set

from schemas.contracts import (
    DocumentQualityMetrics,
    ExtractedSegment,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.ports.preprocessor import BaseDocumentPreprocessor

_PAGE_NUMBER_LINE_RE = re.compile(
    r"^(?:page\s+\d{1,5}(?:\s*(?:of|/)\s*\d{1,5})?|[-–—]?\s*\d{1,4}\s*[-–—]?|\d{1,4}\s*/\s*\d{1,4})$",
    re.IGNORECASE,
)
_TOC_DOT_LEADER_RE = re.compile(
    r"^[^\n]{3,100}?(?:\.{5,}|(?:\.\s){4,})\s*\d{1,4}\s*$"
)
_LEADING_HEADING_HASH_RE = re.compile(r"^#{1,6}\s+")
_DIGITS_RE = re.compile(r"\d+")
_WS_RE = re.compile(r"\s+")
_EDGE_WINDOW = 2
_MAX_BOILERPLATE_LINE_LEN = 140


def _normalize_edge_line(line: str) -> str:
    stripped = _LEADING_HEADING_HASH_RE.sub("", line.strip())
    if not stripped or stripped.startswith("|") or len(stripped) > _MAX_BOILERPLATE_LINE_LEN:
        return ""
    norm = _DIGITS_RE.sub("#", stripped.lower())
    return _WS_RE.sub(" ", norm).strip()


def _is_standalone_page_number(line: str) -> bool:
    stripped = _LEADING_HEADING_HASH_RE.sub("", line.strip())
    if not stripped or stripped.startswith("|") or len(stripped) > 40:
        return False
    return bool(_PAGE_NUMBER_LINE_RE.match(stripped))


def _collect_repeating_edge_patterns(
    segments: List[ExtractedSegment],
    min_ratio: float,
) -> tuple[Set[str], Set[str]]:
    """Detect normalized lines repeating at top or bottom across pages."""
    page_count = len(segments)
    if page_count < 4:
        return set(), set()

    min_pages = max(3, math.ceil(page_count * min_ratio))
    top_counts: Counter[str] = Counter()
    bottom_counts: Counter[str] = Counter()

    for seg in segments:
        non_empty = [ln for ln in seg.text.splitlines() if ln.strip()]
        if not non_empty:
            continue
        top_norms = {
            norm for norm in (_normalize_edge_line(ln) for ln in non_empty[:_EDGE_WINDOW]) if norm
        }
        bottom_norms = {
            norm for norm in (_normalize_edge_line(ln) for ln in non_empty[-_EDGE_WINDOW:]) if norm
        }
        for norm in top_norms:
            top_counts[norm] += 1
        for norm in bottom_norms:
            bottom_counts[norm] += 1

    repeating_top = {norm for norm, cnt in top_counts.items() if cnt >= min_pages}
    repeating_bottom = {norm for norm, cnt in bottom_counts.items() if cnt >= min_pages}
    return repeating_top, repeating_bottom


def _strip_toc_from_lines(lines: List[str]) -> tuple[List[str], int]:
    kept_lines: List[str] = []
    stripped_toc = 0
    for ln in lines:
        if _TOC_DOT_LEADER_RE.match(ln.strip()):
            stripped_toc += 1
            continue
        kept_lines.append(ln)
    return kept_lines, stripped_toc


def _strip_header_footer_from_lines(
    lines: List[str],
    *,
    repeating_top: Set[str],
    repeating_bottom: Set[str],
    allow_page_number_strip: bool,
) -> tuple[List[str], int]:
    if not lines:
        return lines, 0
    non_empty_indices = [i for i, ln in enumerate(lines) if ln.strip()]
    top_indices = set(non_empty_indices[:_EDGE_WINDOW])
    bottom_indices = set(non_empty_indices[-_EDGE_WINDOW:])
    remove_indices: Set[int] = set()

    for idx in top_indices:
        norm = _normalize_edge_line(lines[idx])
        if norm in repeating_top or (
            allow_page_number_strip and _is_standalone_page_number(lines[idx])
        ):
            remove_indices.add(idx)

    for idx in bottom_indices:
        norm = _normalize_edge_line(lines[idx])
        if norm in repeating_bottom or (
            allow_page_number_strip and _is_standalone_page_number(lines[idx])
        ):
            remove_indices.add(idx)

    if not remove_indices:
        return lines, 0
    kept = [ln for idx, ln in enumerate(lines) if idx not in remove_indices]
    return kept, len(remove_indices)


class BoilerplateFilter(BaseDocumentPreprocessor):
    """Strips repeating headers/footers across pages, page numbers, and TOC dot leaders."""

    stage_name = "boilerplate_filter"

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        return bool(config.strip_headers_footers or config.strip_toc_lines)

    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        if not self.is_enabled(config):
            return doc

        if not doc.segments:
            lines = doc.full_text.splitlines()
            if config.strip_toc_lines:
                lines, toc_cnt = _strip_toc_from_lines(lines)
                metrics.stripped_toc_lines_count += toc_cnt
            if config.strip_headers_footers:
                lines, hf_cnt = _strip_header_footer_from_lines(
                    lines,
                    repeating_top=set(),
                    repeating_bottom=set(),
                    allow_page_number_strip=False,
                )
                metrics.stripped_headers_footers_count += hf_cnt
            cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
            return doc.model_copy(update={"full_text": cleaned})

        # Strip TOC dot-leader lines before measuring edge header/footer document frequencies
        stage_segments: List[ExtractedSegment] = []
        for seg in doc.segments:
            lines = seg.text.splitlines()
            if config.strip_toc_lines:
                lines, toc_cnt = _strip_toc_from_lines(lines)
                metrics.stripped_toc_lines_count += toc_cnt
            text_after_toc = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
            if text_after_toc:
                stage_segments.append(
                    ExtractedSegment(text=text_after_toc, metadata=dict(seg.metadata))
                )

        if not config.strip_headers_footers:
            full_text = "\n\n".join(s.text for s in stage_segments if s.text)
            return doc.model_copy(update={"segments": stage_segments, "full_text": full_text})

        repeating_top, repeating_bottom = _collect_repeating_edge_patterns(
            stage_segments,
            float(config.header_footer_min_page_ratio),
        )
        allow_page_nums = len(stage_segments) >= 2

        updated_segments: List[ExtractedSegment] = []
        for seg in stage_segments:
            lines, hf_cnt = _strip_header_footer_from_lines(
                seg.text.splitlines(),
                repeating_top=repeating_top,
                repeating_bottom=repeating_bottom,
                allow_page_number_strip=allow_page_nums,
            )
            metrics.stripped_headers_footers_count += hf_cnt
            cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
            if not cleaned:
                continue
            meta: Dict[str, object] = dict(seg.metadata)
            updated_segments.append(ExtractedSegment(text=cleaned, metadata=meta))

        full_text = "\n\n".join(s.text for s in updated_segments if s.text)
        return doc.model_copy(update={"segments": updated_segments, "full_text": full_text})
