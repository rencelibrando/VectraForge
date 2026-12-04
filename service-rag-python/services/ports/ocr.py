"""Abstract OCR engine port and pluggable engine registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional

from schemas.contracts import OcrResult


class OcrEngineError(RuntimeError):
    """Base error raised when an OCR engine fails during recognition."""


class OcrEngineUnavailableError(OcrEngineError):
    """Raised when a requested OCR engine is unknown or missing optional runtime packages."""


class BaseOcrEngine(ABC):
    """Hexagonal port converting a raster image into a typed ``OcrResult``."""

    engine_name: str = ""

    @property
    def is_loaded(self) -> bool:
        """Return True once model weights are initialized in memory."""
        return False

    def is_available(self) -> bool:
        """Return True when the adapter's Python dependencies are importable."""
        return True

    def unload(self) -> None:
        """Release in-memory engine state when tearing down or reconfiguring."""

    @abstractmethod
    def recognize(
        self,
        image: Any,
        *,
        languages: Optional[List[str]] = None,
    ) -> OcrResult:
        """Run OCR over a PIL Image or BGR numpy array and return a strict ``OcrResult``."""
        ...


class OcrEngineRegistry:
    """Registry mapping engine identifiers (e.g. ``paddleocr_onnx``, ``paddleocr``, ``none``)."""

    def __init__(self) -> None:
        self._engines: Dict[str, BaseOcrEngine] = {}

    def register(self, engine: BaseOcrEngine) -> None:
        key = (engine.engine_name or "").strip().lower()
        if not key:
            raise ValueError("OCR engine must declare a non-empty engine_name.")
        self._engines[key] = engine

    def get(self, engine_name: Optional[str] = None) -> BaseOcrEngine:
        key = (engine_name or "paddleocr_onnx").strip().lower()
        engine = self._engines.get(key)
        if engine is None:
            available = ", ".join(self.list_engines())
            raise OcrEngineUnavailableError(
                f"Unknown OCR engine '{key}'. Registered engines: {available or 'none'}."
            )
        return engine

    def list_engines(self) -> List[str]:
        return sorted(self._engines.keys())

    def list_available_engines(self) -> List[str]:
        return sorted(name for name, eng in self._engines.items() if eng.is_available())
