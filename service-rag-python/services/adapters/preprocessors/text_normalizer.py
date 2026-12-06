"""D1: Unicode NFKC normalization, control-char stripping, PDF de-hyphenation, and spacing compaction."""

from __future__ import annotations

import re
import unicodedata
from typing import List

from schemas.contracts import (
    DocumentQualityMetrics,
    ExtractedSegment,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.ports.preprocessor import BaseDocumentPreprocessor

_ZERO_WIDTH_CHARS = frozenset({"\u200b", "\u200c", "\u200d", "\ufeff", "\u2060", "\u00ad"})
_DEHYPHEN_RE = re.compile(r"([A-Za-z]{2,})-[ \t]*\n[ \t]*([a-z]{2,})")
_MULTI_BLANK_RE = re.compile(r"\n{3,}")
_MULTI_SPACE_RE = re.compile(r"[ \t]{2,}")


def _strip_control_chars(text: str) -> str:
    chars: List[str] = []
    for ch in text:
        if ch in _ZERO_WIDTH_CHARS or ch == "\x00":
            continue
        if ch in ("\n", "\t"):
            chars.append(ch)
            continue
        if unicodedata.category(ch).startswith("C"):
            continue
        chars.append(ch)
    return "".join(chars)


def _is_table_or_fence_line(line: str) -> bool:
    stripped = line.lstrip()
    return stripped.startswith("|") or stripped.startswith("```") or stripped.startswith("~~~")


def _dehyphenate_prose_blocks(text: str) -> str:
    """Join PDF cross-line hyphenated words outside fenced code blocks and Markdown tables."""
    lines = text.split("\n")
    out_lines: List[str] = []
    prose_buf: List[str] = []
    in_fence = False

    def flush_prose() -> None:
        if not prose_buf:
            return
        block = "\n".join(prose_buf)
        block = _DEHYPHEN_RE.sub(r"\1\2", block)
        out_lines.extend(block.split("\n"))
        prose_buf.clear()

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            flush_prose()
            in_fence = not in_fence
            out_lines.append(line)
            continue
        if in_fence or stripped.startswith("|"):
            flush_prose()
            out_lines.append(line)
            continue
        prose_buf.append(line)

    flush_prose()
    return "\n".join(out_lines)


def _compact_whitespace(text: str) -> str:
    """Trim trailing line spaces and collapse excessive blank lines safely."""
    lines = text.split("\n")
    cleaned: List[str] = []
    in_fence = False

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            cleaned.append(line.rstrip())
            continue
        if in_fence:
            cleaned.append(line.rstrip())
            continue
        trimmed = line.rstrip()
        if trimmed.lstrip().startswith("|"):
            cleaned.append(trimmed)
            continue
        # Preserve leading indentation for nested lists while compacting internal runs
        leading_len = len(trimmed) - len(trimmed.lstrip(" \t"))
        leading = trimmed[:leading_len]
        body = _MULTI_SPACE_RE.sub(" ", trimmed[leading_len:])
        cleaned.append(f"{leading}{body}")

    joined = "\n".join(cleaned)
    return _MULTI_BLANK_RE.sub("\n\n", joined).strip()


def normalize_text(text: str, *, dehyphenate_pdf: bool = False) -> str:
    """Normalize Unicode compatibility forms, strip control artifacts, and compact spacing."""
    if not text:
        return ""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    normalized = unicodedata.normalize("NFKC", normalized)
    normalized = _strip_control_chars(normalized)
    if dehyphenate_pdf:
        normalized = _dehyphenate_prose_blocks(normalized)
    return _compact_whitespace(normalized)


def _is_pdf_document(doc: NormalizedDocument) -> bool:
    if (doc.mime_type or "").lower() == "application/pdf":
        return True
    if (doc.filename or "").lower().endswith(".pdf"):
        return True
    return any("page_number" in seg.metadata for seg in doc.segments)


class TextNormalizer(BaseDocumentPreprocessor):
    """Repairs Unicode ligatures, invisible control characters, PDF hyphens, and blank-line runs."""

    stage_name = "text_normalizer"

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        return bool(config.text_normalization)

    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        if not self.is_enabled(config):
            return doc

        should_dehyphenate = bool(config.dehyphenate_pdf) and _is_pdf_document(doc)
        if not doc.segments:
            cleaned_full = normalize_text(doc.full_text, dehyphenate_pdf=should_dehyphenate)
            return doc.model_copy(update={"full_text": cleaned_full})

        cleaned_segments: List[ExtractedSegment] = []
        for seg in doc.segments:
            seg_dehyphenate = should_dehyphenate or (
                bool(config.dehyphenate_pdf) and "page_number" in seg.metadata
            )
            cleaned_text = normalize_text(seg.text, dehyphenate_pdf=seg_dehyphenate)
            if not cleaned_text:
                continue
            cleaned_segments.append(
                ExtractedSegment(text=cleaned_text, metadata=dict(seg.metadata))
            )

        full_text = "\n\n".join(s.text for s in cleaned_segments if s.text)
        return doc.model_copy(update={"segments": cleaned_segments, "full_text": full_text})
