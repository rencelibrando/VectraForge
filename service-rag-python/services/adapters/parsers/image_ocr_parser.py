"""Image OCR parser adapter (``.png``, ``.jpg``, ``.jpeg``) using Pillow + ``BaseOcrEngine``."""

from __future__ import annotations

import io
from pathlib import Path
from typing import FrozenSet, List, Optional

from PIL import Image

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.ocr import get_active_ocr_engine
from services.adapters.parsers.common import (
    DEFAULT_MAX_OCR_IMAGE_DIMENSION,
    build_normalized_document,
    downsample_pil_image,
    get_max_ocr_image_dimension,
)
from services.ports.ocr import BaseOcrEngine, OcrEngineError, OcrEngineUnavailableError
from services.ports.parser import BaseDocumentParser

MAX_IMAGE_DIMENSION = DEFAULT_MAX_OCR_IMAGE_DIMENSION


class ImageOcrParser(BaseDocumentParser):
    """Downsamples oversized images, normalizes to RGB, and delegates OCR to ``BaseOcrEngine``."""

    supported_extensions: FrozenSet[str] = frozenset({".png", ".jpg", ".jpeg"})

    def __init__(
        self,
        *,
        ocr_engine: Optional[BaseOcrEngine] = None,
        max_dimension: Optional[int] = None,
        max_extracted_chars: Optional[int] = None,
    ) -> None:
        self._ocr_engine = ocr_engine
        self._max_dimension = max_dimension
        self._max_extracted_chars = max_extracted_chars

    def _resolve_ocr_engine(self) -> BaseOcrEngine:
        if self._ocr_engine is not None:
            return self._ocr_engine
        return get_active_ocr_engine()

    def parse(
        self,
        file_bytes: bytes,
        filename: str,
        *,
        document_id: str = "",
        workspace_id: str = "",
        kb_id: str = "",
        mime_type: Optional[str] = None,
    ) -> NormalizedDocument:
        warnings: List[str] = []
        segments: List[ExtractedSegment] = []

        ext = Path(filename or "").suffix.lower()
        default_mime = "image/png" if ext == ".png" else "image/jpeg"

        opened_img = Image.open(io.BytesIO(file_bytes))
        img = opened_img
        try:
            max_dimension = get_max_ocr_image_dimension(self._max_dimension)
            resized, resize_warn = downsample_pil_image(img, max_dimension)
            if resized is not img:
                img = resized
            if resize_warn:
                warnings.append(resize_warn)

            if img.mode == "RGBA":
                background = Image.new("RGB", img.size, (255, 255, 255))
                background.paste(img, mask=img.split()[3])
                if img is not opened_img:
                    img.close()
                img = background
            elif img.mode != "RGB":
                converted = img.convert("RGB")
                if img is not opened_img:
                    img.close()
                img = converted

            try:
                engine = self._resolve_ocr_engine()
                result = engine.recognize(img)
                warnings.extend(result.warnings)
                text = result.text.strip()
                if text:
                    segments.append(
                        ExtractedSegment(
                            text=text,
                            metadata={
                                "page_number": 1,
                                "ocr_extracted": True,
                                "ocr_engine": result.engine,
                                "ocr_confidence": result.mean_confidence,
                            },
                        )
                    )
                elif not result.warnings:
                    warnings.append("OCR detected no readable text in this image.")
            except OcrEngineUnavailableError as exc:
                warnings.append(f"OCR engine unavailable: {exc}")
            except OcrEngineError as exc:
                warnings.append(f"Image OCR failed: {exc}")
        finally:
            if img is not opened_img:
                try:
                    img.close()
                except Exception:
                    pass
            try:
                opened_img.close()
            except Exception:
                pass

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or default_mime,
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
