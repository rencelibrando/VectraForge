"""Shared OCR image conversion, concurrency semaphore, and confidence filtering."""

from __future__ import annotations

import os
import threading
from contextlib import contextmanager
from typing import Any, Iterator, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image

from core.config import (
    OCR_BOX_MIN_CONFIDENCE,
    OCR_LANGUAGES,
    OCR_MAX_CONCURRENT,
    OCR_MIN_CONFIDENCE,
)
from schemas.contracts import OcrLine, OcrResult
from services.adapters.ocr.reading_order import sort_ocr_lines_reading_order

_semaphore_lock = threading.Lock()
_ocr_semaphore: Optional[threading.Semaphore] = None
_ocr_semaphore_capacity: int = 0


def get_ocr_semaphore() -> threading.Semaphore:
    """Return a shared bounded semaphore serializing concurrent OCR calls."""
    global _ocr_semaphore, _ocr_semaphore_capacity
    desired = max(1, int(os.getenv("OCR_MAX_CONCURRENT", str(OCR_MAX_CONCURRENT))))
    with _semaphore_lock:
        if _ocr_semaphore is None or _ocr_semaphore_capacity != desired:
            _ocr_semaphore = threading.Semaphore(desired)
            _ocr_semaphore_capacity = desired
        return _ocr_semaphore


@contextmanager
def acquire_ocr_slot() -> Iterator[None]:
    """Acquire a bounded OCR inference slot."""
    sem = get_ocr_semaphore()
    sem.acquire()
    try:
        yield
    finally:
        sem.release()


def parse_ocr_languages(raw: Optional[str | Sequence[str]] = None) -> List[str]:
    """Normalize a comma-separated string or sequence of language codes."""
    if raw is None:
        raw_str = os.getenv("OCR_LANGUAGES", OCR_LANGUAGES)
        items = [part.strip().lower() for part in raw_str.split(",") if part.strip()]
    elif isinstance(raw, str):
        items = [part.strip().lower() for part in raw.split(",") if part.strip()]
    else:
        items = [str(part).strip().lower() for part in raw if str(part).strip()]
    return items or ["en"]


def get_box_min_confidence(override: Optional[float] = None) -> float:
    if override is not None:
        return max(0.0, min(1.0, float(override)))
    return max(0.0, min(1.0, float(os.getenv("OCR_BOX_MIN_CONFIDENCE", str(OCR_BOX_MIN_CONFIDENCE)))))


def get_page_min_confidence(override: Optional[float] = None) -> float:
    if override is not None:
        return max(0.0, min(1.0, float(override)))
    return max(0.0, min(1.0, float(os.getenv("OCR_MIN_CONFIDENCE", str(OCR_MIN_CONFIDENCE)))))


def pil_image_to_bgr_array(image: Any) -> np.ndarray:
    """Convert a PIL Image or RGB/BGR numpy array to a contiguous uint8 BGR ndarray."""
    if isinstance(image, np.ndarray):
        arr = image
        if arr.ndim == 2:
            arr = np.stack([arr, arr, arr], axis=-1)
        elif arr.ndim == 3 and arr.shape[2] == 4:
            arr = arr[:, :, :3]
        return np.ascontiguousarray(arr, dtype=np.uint8)

    if not isinstance(image, Image.Image):
        raise TypeError(f"Expected PIL.Image.Image or numpy.ndarray, got {type(image).__name__}")

    working = image
    created = False
    try:
        if working.mode == "RGBA":
            bg = Image.new("RGB", working.size, (255, 255, 255))
            bg.paste(working, mask=working.split()[3])
            working = bg
            created = True
        elif working.mode != "RGB":
            working = working.convert("RGB")
            created = True
        rgb = np.asarray(working, dtype=np.uint8)
        # Convert RGB -> BGR expected by OpenCV / RapidOCR / PaddleOCR pipelines.
        return np.ascontiguousarray(rgb[:, :, ::-1])
    finally:
        if created:
            try:
                working.close()
            except Exception:
                pass


def normalize_polygon(raw_box: Any) -> List[List[float]]:
    """Normalize a 4-point polygon from numpy/list format into JSON-safe float pairs."""
    if raw_box is None:
        return []
    try:
        points = raw_box.tolist() if hasattr(raw_box, "tolist") else list(raw_box)
        normalized: List[List[float]] = []
        for pt in points:
            if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                normalized.append([round(float(pt[0]), 2), round(float(pt[1]), 2)])
        return normalized
    except Exception:
        return []


def build_ocr_result(
    raw_lines: Sequence[OcrLine],
    *,
    engine_name: str,
    languages: List[str],
    latency_ms: int,
    box_min_confidence: Optional[float] = None,
    page_min_confidence: Optional[float] = None,
    extra_warnings: Optional[List[str]] = None,
) -> OcrResult:
    """Filter low-confidence noise boxes, sort reading order, and flag weak pages."""
    box_threshold = get_box_min_confidence(box_min_confidence)
    page_threshold = get_page_min_confidence(page_min_confidence)
    warnings: List[str] = list(extra_warnings or [])

    kept_lines: List[OcrLine] = []
    dropped_count = 0
    for line in raw_lines:
        cleaned = (line.text or "").strip()
        if not cleaned:
            continue
        conf = max(0.0, min(1.0, float(line.confidence)))
        if conf < box_threshold:
            dropped_count += 1
            continue
        kept_lines.append(OcrLine(text=cleaned, confidence=conf, bbox=line.bbox))

    ordered_lines, text = sort_ocr_lines_reading_order(kept_lines)
    mean_conf = (
        round(sum(ln.confidence for ln in ordered_lines) / len(ordered_lines), 4)
        if ordered_lines
        else 0.0
    )

    if ordered_lines and mean_conf < page_threshold:
        warnings.append(
            f"Low OCR confidence ({mean_conf:.2f} < {page_threshold:.2f}) from {engine_name}; "
            "extracted text may contain scan errors."
        )
    elif not ordered_lines and dropped_count > 0:
        warnings.append(
            f"Dropped {dropped_count} low-confidence OCR region(s) below {box_threshold:.2f}."
        )

    return OcrResult(
        text=text,
        lines=ordered_lines,
        mean_confidence=mean_conf,
        engine=engine_name,
        languages=languages,
        warnings=warnings,
        latency_ms=max(0, int(latency_ms)),
    )


def clamp_confidence(value: Any) -> float:
    try:
        return max(0.0, min(1.0, float(value)))
    except (TypeError, ValueError):
        return 0.0


def split_raw_items(items: Sequence[Tuple[Any, str, Any]]) -> List[OcrLine]:
    return [
        OcrLine(
            text=str(text or "").strip(),
            confidence=clamp_confidence(score),
            bbox=normalize_polygon(box),
        )
        for box, text, score in items
        if str(text or "").strip()
    ]
