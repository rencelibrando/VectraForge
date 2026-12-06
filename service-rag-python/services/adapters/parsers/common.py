"""Shared helpers for structured document parser adapters."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageStat

from core.config import (
    MAX_OCR_PAGES,
    OCR_DOCUMENT_TIMEOUT_SECONDS,
    OCR_MAX_IMAGE_DIMENSION,
    OCR_RENDER_DPI,
)
from schemas.contracts import ExtractedSegment, NormalizedDocument

DEFAULT_MAX_EXTRACTED_CHARS = 5_000_000
DEFAULT_MAX_OCR_IMAGE_DIMENSION = OCR_MAX_IMAGE_DIMENSION


def get_max_extracted_chars(override: Optional[int] = None) -> int:
    if override is not None:
        return max(1, int(override))
    return max(1, int(os.getenv("MAX_EXTRACTED_CHARS", str(DEFAULT_MAX_EXTRACTED_CHARS))))


def get_max_ocr_pages(override: Optional[int] = None) -> int:
    if override is not None:
        return max(0, int(override))
    return max(0, int(os.getenv("MAX_OCR_PAGES", str(MAX_OCR_PAGES))))


def get_ocr_render_dpi(override: Optional[int] = None) -> int:
    if override is not None:
        return max(72, min(400, int(override)))
    return max(72, min(400, int(os.getenv("OCR_RENDER_DPI", str(OCR_RENDER_DPI)))))


def get_max_ocr_image_dimension(override: Optional[int] = None) -> int:
    if override is not None:
        return max(64, int(override))
    return max(
        64,
        int(os.getenv("OCR_MAX_IMAGE_DIMENSION", str(DEFAULT_MAX_OCR_IMAGE_DIMENSION))),
    )


def get_ocr_document_timeout_seconds(override: Optional[float] = None) -> float:
    if override is not None:
        return max(0.0, float(override))
    return max(
        0.0,
        float(os.getenv("OCR_DOCUMENT_TIMEOUT_SECONDS", str(OCR_DOCUMENT_TIMEOUT_SECONDS))),
    )


def downsample_pil_image(
    img: Image.Image,
    max_dimension: int = DEFAULT_MAX_OCR_IMAGE_DIMENSION,
) -> Tuple[Image.Image, Optional[str]]:
    """Downsample oversized images to bound OCR latency and memory.

    Returns ``(image, warning)``. When resized, a newly allocated Image is returned.
    """
    cap = max(64, int(max_dimension))
    orig_w, orig_h = img.width, img.height
    if max(orig_w, orig_h) <= cap:
        return img, None

    scale = cap / float(max(orig_w, orig_h))
    new_size = (
        max(1, int(round(orig_w * scale))),
        max(1, int(round(orig_h * scale))),
    )
    resized = img.resize(new_size, Image.Resampling.LANCZOS)
    warning = (
        f"Downsampled image from {orig_w}x{orig_h} to "
        f"{new_size[0]}x{new_size[1]} before OCR."
    )
    return resized, warning


def is_blank_pil_image(img: Image.Image, *, stddev_threshold: float = 3.5) -> bool:
    """Return True when a downsampled grayscale image has near-zero pixel variance."""
    try:
        thumb = img.convert("L")
        if max(thumb.width, thumb.height) > 256:
            thumb = thumb.resize((256, 256), Image.Resampling.BILINEAR)
        stddev = float(ImageStat.Stat(thumb).stddev[0])
        return stddev < stddev_threshold
    except Exception:
        return False


def block_overlaps_table(
    block_bbox: Sequence[float],
    table_bboxes: Sequence[Sequence[float]],
    *,
    margin: float = 4.0,
    min_containment: float = 0.70,
) -> bool:
    """Return True when a PyMuPDF text block lies substantially inside a detected table box."""
    if len(block_bbox) < 4 or not table_bboxes:
        return False
    bx0, by0, bx1, by1 = (
        float(block_bbox[0]),
        float(block_bbox[1]),
        float(block_bbox[2]),
        float(block_bbox[3]),
    )
    block_area = max(1.0, (bx1 - bx0) * (by1 - by0))
    for tbox in table_bboxes:
        if len(tbox) < 4:
            continue
        tx0 = float(tbox[0]) - margin
        ty0 = float(tbox[1]) - margin
        tx1 = float(tbox[2]) + margin
        ty1 = float(tbox[3]) + margin
        inter_w = max(0.0, min(bx1, tx1) - max(bx0, tx0))
        inter_h = max(0.0, min(by1, ty1) - max(by0, ty0))
        if (inter_w * inter_h) / block_area >= min_containment:
            return True
    return False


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
    metadata: Optional[Dict[str, Any]] = None,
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
        metadata=dict(metadata or {}),
    )
