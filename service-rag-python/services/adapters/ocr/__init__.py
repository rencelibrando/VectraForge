"""Pluggable OCR engine adapters and default registry factory."""

from __future__ import annotations

import os
import threading
from typing import Any, Dict, Optional

from core.config import OCR_ENGINE
from services.adapters.ocr.common import parse_ocr_languages
from services.adapters.ocr.noop import NoopOcrEngine
from services.adapters.ocr.paddleocr_native import PaddleOcrNativeEngine
from services.adapters.ocr.rapidocr_onnx import RapidOcrOnnxEngine
from services.ports.ocr import BaseOcrEngine, OcrEngineRegistry

_registry_lock = threading.Lock()
_default_ocr_registry: Optional[OcrEngineRegistry] = None


def build_default_ocr_registry() -> OcrEngineRegistry:
    """Construct a fresh ``OcrEngineRegistry`` with ONNX, native Paddle, and noop adapters."""
    registry = OcrEngineRegistry()
    registry.register(RapidOcrOnnxEngine())
    registry.register(PaddleOcrNativeEngine())
    registry.register(NoopOcrEngine())
    return registry


def get_default_ocr_registry() -> OcrEngineRegistry:
    """Return the process-wide singleton ``OcrEngineRegistry`` (lazy initialization)."""
    global _default_ocr_registry
    if _default_ocr_registry is not None:
        return _default_ocr_registry
    with _registry_lock:
        if _default_ocr_registry is None:
            _default_ocr_registry = build_default_ocr_registry()
        return _default_ocr_registry


def reset_default_ocr_registry() -> None:
    """Unload engines and clear the singleton registry (for tests or runtime reconfiguration)."""
    global _default_ocr_registry
    with _registry_lock:
        if _default_ocr_registry is not None:
            for name in _default_ocr_registry.list_engines():
                try:
                    _default_ocr_registry.get(name).unload()
                except Exception:
                    pass
            _default_ocr_registry = None


def resolve_active_ocr_engine_name() -> str:
    return (os.getenv("OCR_ENGINE") or OCR_ENGINE or "paddleocr_onnx").strip().lower()


def get_active_ocr_engine(
    registry: Optional[OcrEngineRegistry] = None,
) -> BaseOcrEngine:
    """Resolve the active ``BaseOcrEngine`` configured by ``OCR_ENGINE``."""
    reg = registry or get_default_ocr_registry()
    return reg.get(resolve_active_ocr_engine_name())


def get_ocr_runtime_status(
    registry: Optional[OcrEngineRegistry] = None,
) -> Dict[str, Any]:
    """Return non-sensitive OCR telemetry for ``GET /system/status``."""
    reg = registry or get_default_ocr_registry()
    active_name = resolve_active_ocr_engine_name()
    loaded = False
    try:
        loaded = reg.get(active_name).is_loaded
    except Exception:
        loaded = False
    return {
        "ocr_engine": active_name,
        "ocr_loaded": loaded,
        "ocr_languages": parse_ocr_languages(),
        "available_ocr_engines": reg.list_available_engines(),
    }


__all__ = [
    "NoopOcrEngine",
    "PaddleOcrNativeEngine",
    "RapidOcrOnnxEngine",
    "build_default_ocr_registry",
    "get_active_ocr_engine",
    "get_default_ocr_registry",
    "get_ocr_runtime_status",
    "reset_default_ocr_registry",
    "resolve_active_ocr_engine_name",
]
