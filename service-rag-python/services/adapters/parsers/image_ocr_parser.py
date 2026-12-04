"""Image OCR parser adapter (``.png``, ``.jpg``, ``.jpeg``) using Pillow + Tesseract."""

from __future__ import annotations

import io
from pathlib import Path
from typing import FrozenSet, List, Optional

import pytesseract
from PIL import Image

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    configure_tesseract,
)
from services.ports.parser import BaseDocumentParser

MAX_IMAGE_DIMENSION = 2200
DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS = 25


class ImageOcrParser(BaseDocumentParser):
    """Downsamples oversized images, normalizes to RGB, and runs bounded Tesseract OCR."""

    supported_extensions: FrozenSet[str] = frozenset({".png", ".jpg", ".jpeg"})

    def __init__(
        self,
        *,
        max_dimension: int = MAX_IMAGE_DIMENSION,
        ocr_timeout_seconds: int = DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS,
        max_extracted_chars: Optional[int] = None,
    ) -> None:
        self._max_dimension = max(64, int(max_dimension))
        self._ocr_timeout = max(1, int(ocr_timeout_seconds))
        self._max_extracted_chars = max_extracted_chars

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
            orig_w, orig_h = img.width, img.height

            # Downsample ultra-high-resolution images to bound OCR latency and memory
            if max(img.width, img.height) > self._max_dimension:
                scale = self._max_dimension / float(max(img.width, img.height))
                new_size = (
                    max(1, int(round(img.width * scale))),
                    max(1, int(round(img.height * scale))),
                )
                resized = img.resize(new_size, Image.Resampling.LANCZOS)
                if img is not opened_img:
                    img.close()
                img = resized
                warnings.append(
                    f"Downsampled image from {orig_w}x{orig_h} to {new_size[0]}x{new_size[1]} before OCR."
                )

            # Normalize transparency / palette images to RGB on a white background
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

            tesseract_path = configure_tesseract()
            if not tesseract_path:
                warnings.append("Tesseract OCR binary was not found; no text extracted from image.")
            else:
                try:
                    text = pytesseract.image_to_string(
                        img, timeout=self._ocr_timeout
                    ).strip()
                    if text:
                        segments.append(
                            ExtractedSegment(
                                text=text,
                                metadata={"page_number": 1, "ocr_extracted": True},
                            )
                        )
                    else:
                        warnings.append("OCR detected no readable text in this image.")
                except pytesseract.TesseractTimeoutError:
                    warnings.append(
                        f"Image OCR timed out after {self._ocr_timeout}s."
                    )
                except pytesseract.TesseractNotFoundError:
                    warnings.append("Tesseract OCR binary is unavailable on this host.")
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
