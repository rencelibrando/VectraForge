"""Shared helpers for structured document parser adapters."""

from __future__ import annotations

import os
import shutil
from typing import List, Optional, Tuple

from schemas.contracts import ExtractedSegment, NormalizedDocument

DEFAULT_MAX_EXTRACTED_CHARS = 5_000_000


def get_max_extracted_chars(override: Optional[int] = None) -> int:
    if override is not None:
        return max(1, int(override))
    return max(1, int(os.getenv("MAX_EXTRACTED_CHARS", str(DEFAULT_MAX_EXTRACTED_CHARS))))


def get_max_ocr_pages(override: Optional[int] = None) -> int:
    if override is not None:
        return max(0, int(override))
    return max(0, int(os.getenv("MAX_OCR_PAGES", "50")))


def configure_tesseract() -> Optional[str]:
    """Resolve Tesseract command via ``TESSERACT_CMD`` env var or ``PATH`` (zero hardcoded paths)."""
    import pytesseract

    env_cmd = os.getenv("TESSERACT_CMD", "").strip()
    if env_cmd and os.path.exists(env_cmd):
        pytesseract.pytesseract.tesseract_cmd = env_cmd
        return env_cmd

    found = shutil.which("tesseract")
    if found:
        pytesseract.pytesseract.tesseract_cmd = found
        return found

    return None


def decode_text_bytes(file_bytes: bytes) -> Tuple[str, Optional[str]]:
    """Decode raw bytes with UTF-8/BOM first, falling back safely to latin-1."""
    if not file_bytes:
        return "", None
    for encoding in ("utf-8-sig", "utf-8"):
        try:
            return file_bytes.decode(encoding), None
        except UnicodeDecodeError:
            continue
    return (
        file_bytes.decode("latin-1", errors="replace"),
        "File was not valid UTF-8; decoded using latin-1 fallback.",
    )


def enforce_char_budget(
    segments: List[ExtractedSegment],
    warnings: List[str],
    *,
    max_chars: Optional[int] = None,
) -> Tuple[List[ExtractedSegment], str]:
    """Cap extracted character volume at ``max_chars`` and emit a transparent warning if truncated."""
    limit = get_max_extracted_chars(max_chars)
    kept: List[ExtractedSegment] = []
    used = 0
    truncated = False

    for seg in segments:
        cleaned = (seg.text or "").strip()
        if not cleaned:
            continue
        remaining = limit - used
        if remaining <= 0:
            truncated = True
            break
        if len(cleaned) > remaining:
            kept.append(
                ExtractedSegment(
                    text=cleaned[:remaining].rstrip(),
                    metadata=dict(seg.metadata),
                )
            )
            used = limit
            truncated = True
            break
        kept.append(ExtractedSegment(text=cleaned, metadata=dict(seg.metadata)))
        used += len(cleaned)

    if truncated:
        warnings.append(
            f"Document text exceeded the {limit:,}-character guardrail and was truncated."
        )

    full_text = "\n\n".join(s.text for s in kept if s.text)
    return kept, full_text


def build_normalized_document(
    *,
    document_id: str,
    workspace_id: str,
    kb_id: str,
    filename: str,
    mime_type: Optional[str],
    segments: List[ExtractedSegment],
    warnings: List[str],
    max_chars: Optional[int] = None,
) -> NormalizedDocument:
    """Apply guardrails and construct a strict ``NormalizedDocument``."""
    capped_segments, full_text = enforce_char_budget(
        segments, warnings, max_chars=max_chars
    )
    return NormalizedDocument(
        document_id=document_id,
        workspace_id=workspace_id,
        kb_id=kb_id,
        filename=filename,
        mime_type=mime_type,
        segments=capped_segments,
        warnings=warnings,
        full_text=full_text,
    )
