"""Native PaddleOCR 3.x adapter (``OCR_ENGINE=paddleocr``) for optional production builds."""

from __future__ import annotations

import importlib.util
import logging
import os
import threading
import time
from typing import Any, List, Optional, Tuple

from core.config import OCR_ENABLE_MKLDNN, OCR_MODEL_DIR, OCR_MODEL_VARIANT, OCR_USE_ANGLE_CLS
from schemas.contracts import OcrLine, OcrResult
from services.adapters.ocr.common import (
    acquire_ocr_slot,
    build_ocr_result,
    clamp_confidence,
    normalize_polygon,
    parse_ocr_languages,
    pil_image_to_bgr_array,
)
from services.ports.ocr import BaseOcrEngine, OcrEngineError, OcrEngineUnavailableError

logger = logging.getLogger(__name__)


def _extract_paddle_v3_items(raw_output: Any) -> List[OcrLine]:
    """Parse PaddleOCR 3.x ``.predict()`` result objects or dicts into ``OcrLine`` items."""
    lines: List[OcrLine] = []
    if not raw_output:
        return lines

    pages = raw_output if isinstance(raw_output, (list, tuple)) else [raw_output]
    for page in pages:
        if page is None:
            continue

        # PaddleOCR 3.x returns OCRResult mapping or object with .res / dict keys
        payload = page
        if hasattr(page, "res") and isinstance(getattr(page, "res"), dict):
            payload = page.res
        elif hasattr(page, "json") and isinstance(getattr(page, "json"), dict):
            payload = page.json.get("res", page.json)

        if isinstance(payload, dict) or hasattr(payload, "get"):
            rec_texts = payload.get("rec_texts") or []
            rec_scores = payload.get("rec_scores") or []
            dt_polys = payload.get("dt_polys")
            if dt_polys is None:
                dt_polys = payload.get("rec_polys") or payload.get("rec_boxes") or []

            for idx, text in enumerate(rec_texts):
                cleaned = str(text or "").strip()
                if not cleaned:
                    continue
                score = rec_scores[idx] if idx < len(rec_scores) else 0.0
                box = dt_polys[idx] if idx < len(dt_polys) else []
                lines.append(
                    OcrLine(
                        text=cleaned,
                        confidence=clamp_confidence(score),
                        bbox=normalize_polygon(box),
                    )
                )
    return lines


class PaddleOcrNativeEngine(BaseOcrEngine):
    """Lazy-loaded native PaddleOCR 3.x engine (requires ``requirements-ocr-paddle.txt``)."""

    engine_name = "paddleocr"

    def __init__(
        self,
        *,
        languages: Optional[List[str]] = None,
        model_dir: Optional[str] = None,
        model_variant: Optional[str] = None,
        use_angle_cls: Optional[bool] = None,
        enable_mkldnn: Optional[bool] = None,
        box_min_confidence: Optional[float] = None,
        page_min_confidence: Optional[float] = None,
    ) -> None:
        self._languages = parse_ocr_languages(languages)
        self._model_dir = (
            model_dir if model_dir is not None else os.getenv("OCR_MODEL_DIR", OCR_MODEL_DIR)
        ).strip()
        self._model_variant = (
            model_variant
            if model_variant is not None
            else os.getenv("OCR_MODEL_VARIANT", OCR_MODEL_VARIANT)
        ).strip().lower()
        self._use_angle_cls = (
            use_angle_cls
            if use_angle_cls is not None
            else os.getenv("OCR_USE_ANGLE_CLS", str(OCR_USE_ANGLE_CLS).lower()).strip().lower()
            == "true"
        )
        self._enable_mkldnn = (
            enable_mkldnn
            if enable_mkldnn is not None
            else os.getenv("OCR_ENABLE_MKLDNN", str(OCR_ENABLE_MKLDNN).lower()).strip().lower()
            == "true"
        )
        self._box_min_confidence = box_min_confidence
        self._page_min_confidence = page_min_confidence
        self._init_lock = threading.Lock()
        self._engine: Any = None

    @property
    def is_loaded(self) -> bool:
        return self._engine is not None

    def is_available(self) -> bool:
        return (
            importlib.util.find_spec("paddleocr") is not None
            and importlib.util.find_spec("paddle") is not None
        )

    def unload(self) -> None:
        with self._init_lock:
            self._engine = None

    def preload_models(self) -> None:
        """Eagerly download and initialize PaddleOCR 3.x models into ``model_dir``."""
        self._ensure_engine()

    def _resolve_model_names(self) -> Tuple[str, str]:
        if self._model_variant == "server":
            return "PP-OCRv5_server_det", "PP-OCRv5_server_rec"
        # PP-OCRv5 mobile models fit comfortably within the 3 GB single-node memory budget.
        return "PP-OCRv5_mobile_det", "PP-OCRv5_mobile_rec"

    def _ensure_engine(self) -> Any:
        if self._engine is not None:
            return self._engine

        with self._init_lock:
            if self._engine is not None:
                return self._engine

            os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
            if self._model_dir:
                os.environ.setdefault("PADDLE_PDX_CACHE_HOME", self._model_dir)

            try:
                from paddleocr import PaddleOCR
            except ImportError as exc:
                raise OcrEngineUnavailableError(
                    "Native PaddleOCR backend is not installed. Install "
                    "requirements-ocr-paddle.txt or set OCR_ENGINE=paddleocr_onnx."
                ) from exc

            det_name, rec_name = self._resolve_model_names()
            kwargs: dict[str, Any] = {
                "text_detection_model_name": det_name,
                "text_recognition_model_name": rec_name,
                "use_doc_orientation_classify": False,
                "use_doc_unwarping": False,
                "use_textline_orientation": self._use_angle_cls,
                "enable_mkldnn": self._enable_mkldnn,
            }

            logger.info(
                "Initializing PaddleOCR 3.x engine (det=%s, rec=%s, mkldnn=%s, angle_cls=%s)",
                det_name,
                rec_name,
                self._enable_mkldnn,
                self._use_angle_cls,
            )
            try:
                self._engine = PaddleOCR(**kwargs)
            except TypeError:
                # Forward-compatible fallback if a minor PaddleOCR 3.x release renames optional flags.
                self._engine = PaddleOCR(
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=self._use_angle_cls,
                    enable_mkldnn=self._enable_mkldnn,
                )
            return self._engine

    def recognize(
        self,
        image: Any,
        *,
        languages: Optional[List[str]] = None,
    ) -> OcrResult:
        started = time.perf_counter()
        active_langs = parse_ocr_languages(languages) if languages else list(self._languages)
        bgr = pil_image_to_bgr_array(image)
        engine = self._ensure_engine()

        with acquire_ocr_slot():
            try:
                raw_output = engine.predict(bgr)
            except Exception as exc:
                raise OcrEngineError(f"PaddleOCR recognition failed: {exc}") from exc

        elapsed_ms = int((time.perf_counter() - started) * 1000)
        raw_lines = _extract_paddle_v3_items(raw_output)
        return build_ocr_result(
            raw_lines,
            engine_name=self.engine_name,
            languages=active_langs,
            latency_ms=elapsed_ms,
            box_min_confidence=self._box_min_confidence,
            page_min_confidence=self._page_min_confidence,
        )
