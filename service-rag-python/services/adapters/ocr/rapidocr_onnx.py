"""ONNXRuntime-backed PaddleOCR (PP-OCRv5) adapter via RapidOCR 3.x (local dev default)."""

from __future__ import annotations

import importlib.util
import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional

from core.config import OCR_MODEL_DIR, OCR_MODEL_VARIANT, OCR_USE_ANGLE_CLS
from core.runtime_executors import resolve_torch_thread_count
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

_PPOCRV5_MOBILE_REC_LANGS = frozenset(
    {
        "ch",
        "en",
        "latin",
        "korean",
        "eslav",
        "th",
        "el",
        "arabic",
        "cyrillic",
        "devanagari",
        "ta",
        "te",
    }
)


def _resolve_rec_lang(languages: List[str], variant: str) -> str:
    """Map configured OCR_LANGUAGES into a supported PP-OCRv5 recognition language key."""
    if variant == "server":
        return "ch"
    if not languages:
        return "en"
    if len(languages) == 1:
        lang = languages[0]
        if lang in ("zh", "zh_cn", "zh-cn"):
            return "ch"
        if lang in ("ko",):
            return "korean"
        if lang in ("ar",):
            return "arabic"
        if lang in _PPOCRV5_MOBILE_REC_LANGS:
            return lang
        return "latin"
    # Multi-language mixes (for example en,tl or en,es) route to latin or multilingual ch.
    if any(code in ("ch", "zh", "zh_cn", "zh-cn", "ja", "japan") for code in languages):
        return "ch"
    return "latin"


def _extract_rapidocr_lines(raw_result: Any) -> List[OcrLine]:
    """Normalize RapidOCR 3.x ``RapidOCROutput`` into typed ``OcrLine`` entries."""
    if raw_result is None:
        return []

    boxes = getattr(raw_result, "boxes", None)
    txts = getattr(raw_result, "txts", None)
    scores = getattr(raw_result, "scores", None)

    if txts is None:
        return []

    lines: List[OcrLine] = []
    for idx, text in enumerate(txts):
        cleaned = str(text or "").strip()
        if not cleaned:
            continue
        score = scores[idx] if scores is not None and idx < len(scores) else 0.0
        box = boxes[idx] if boxes is not None and idx < len(boxes) else []
        lines.append(
            OcrLine(
                text=cleaned,
                confidence=clamp_confidence(score),
                bbox=normalize_polygon(box),
            )
        )
    return lines


class RapidOcrOnnxEngine(BaseOcrEngine):
    """Lightweight PaddleOCR PP-OCRv5 adapter executing ONNX weights via ONNXRuntime."""

    engine_name = "paddleocr_onnx"

    def __init__(
        self,
        *,
        languages: Optional[List[str]] = None,
        model_dir: Optional[str] = None,
        model_variant: Optional[str] = None,
        use_angle_cls: Optional[bool] = None,
        intra_op_threads: Optional[int] = None,
        box_min_confidence: Optional[float] = None,
        page_min_confidence: Optional[float] = None,
    ) -> None:
        self._languages = parse_ocr_languages(languages)
        self._model_dir = (
            model_dir if model_dir is not None else os.getenv("OCR_MODEL_DIR", OCR_MODEL_DIR)
        ).strip()
        raw_variant = (
            model_variant
            if model_variant is not None
            else os.getenv("OCR_MODEL_VARIANT", OCR_MODEL_VARIANT)
        ).strip().lower()
        self._model_variant = "server" if raw_variant == "server" else "mobile"
        self._use_angle_cls = (
            use_angle_cls
            if use_angle_cls is not None
            else os.getenv("OCR_USE_ANGLE_CLS", str(OCR_USE_ANGLE_CLS).lower()).strip().lower()
            == "true"
        )
        self._intra_op_threads = intra_op_threads
        self._box_min_confidence = box_min_confidence
        self._page_min_confidence = page_min_confidence
        self._init_lock = threading.Lock()
        self._engine: Any = None

    @property
    def is_loaded(self) -> bool:
        return self._engine is not None

    def is_available(self) -> bool:
        return (
            importlib.util.find_spec("rapidocr") is not None
            and importlib.util.find_spec("onnxruntime") is not None
        )

    def unload(self) -> None:
        with self._init_lock:
            self._engine = None

    def preload_models(self) -> None:
        """Eagerly download and load det/cls/rec ONNX sessions into ``model_dir``."""
        engine = self._ensure_engine()
        engine._load_det_model()
        engine._load_cls_model()
        engine._load_rec_model()

    def _build_params(self) -> Dict[str, Any]:
        from rapidocr import EngineType, LangCls, LangDet, LangRec, ModelType, OCRVersion

        threads = (
            max(1, int(self._intra_op_threads))
            if self._intra_op_threads is not None
            else resolve_torch_thread_count()
        )
        rec_lang_key = _resolve_rec_lang(self._languages, self._model_variant)
        rec_lang_enum = LangRec(rec_lang_key)
        model_type_enum = (
            ModelType.SERVER if self._model_variant == "server" else ModelType.MOBILE
        )

        params: Dict[str, Any] = {
            # Perform confidence filtering cleanly in build_ocr_result with split thresholds.
            "Global.text_score": 0.0,
            "Global.use_det": True,
            "Global.use_cls": self._use_angle_cls,
            "Global.use_rec": True,
            "Global.log_level": "warning",
            "EngineConfig.onnxruntime.intra_op_num_threads": threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Det.ocr_version": OCRVersion.PPOCRV5,
            "Det.lang_type": LangDet.MULTI,
            "Det.model_type": model_type_enum,
            "Cls.engine_type": EngineType.ONNXRUNTIME,
            "Cls.ocr_version": OCRVersion.PPOCRV5,
            "Cls.lang_type": LangCls.CH,
            "Cls.model_type": ModelType.MOBILE,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
            "Rec.lang_type": rec_lang_enum,
            "Rec.model_type": model_type_enum,
        }
        if self._model_dir:
            os.makedirs(self._model_dir, exist_ok=True)
            params["Global.model_root_dir"] = self._model_dir
        return params

    def _ensure_engine(self) -> Any:
        if self._engine is not None:
            return self._engine

        with self._init_lock:
            if self._engine is not None:
                return self._engine

            try:
                from rapidocr import RapidOCR
            except ImportError as exc:
                raise OcrEngineUnavailableError(
                    "RapidOCR ONNX backend is not installed. Install rapidocr and onnxruntime."
                ) from exc

            params = self._build_params()
            logger.info(
                "Initializing RapidOCR PP-OCRv5 ONNX engine (variant=%s, rec_lang=%s, threads=%s, angle_cls=%s)",
                self._model_variant,
                params["Rec.lang_type"],
                params["EngineConfig.onnxruntime.intra_op_num_threads"],
                self._use_angle_cls,
            )
            self._engine = RapidOCR(params=params)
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
                raw_result = engine(bgr, use_cls=self._use_angle_cls)
            except Exception as exc:
                raise OcrEngineError(f"RapidOCR ONNX recognition failed: {exc}") from exc

        elapsed_ms = int((time.perf_counter() - started) * 1000)
        raw_lines = _extract_rapidocr_lines(raw_result)
        return build_ocr_result(
            raw_lines,
            engine_name=self.engine_name,
            languages=active_langs,
            latency_ms=elapsed_ms,
            box_min_confidence=self._box_min_confidence,
            page_min_confidence=self._page_min_confidence,
        )
