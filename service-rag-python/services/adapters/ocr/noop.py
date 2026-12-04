"""No-op OCR adapter used when OCR_ENGINE=none."""

from __future__ import annotations

from typing import Any, List, Optional

from schemas.contracts import OcrResult
from services.adapters.ocr.common import parse_ocr_languages
from services.ports.ocr import BaseOcrEngine


class NoopOcrEngine(BaseOcrEngine):
    """Disables OCR cleanly without loading model weights."""

    engine_name = "none"

    def recognize(
        self,
        image: Any,
        *,
        languages: Optional[List[str]] = None,
    ) -> OcrResult:
        return OcrResult(
            text="",
            lines=[],
            mean_confidence=0.0,
            engine=self.engine_name,
            languages=parse_ocr_languages(languages),
            warnings=["OCR is disabled (OCR_ENGINE=none)."],
            latency_ms=0,
        )
