"""PDF document parser adapter using PyMuPDF with bounded Tesseract OCR fallback."""

from __future__ import annotations

import itertools
from typing import FrozenSet, List, Optional

import pymupdf
import pytesseract
from PIL import Image

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    configure_tesseract,
    get_max_ocr_pages,
)
from services.ports.parser import BaseDocumentParser


class PdfParser(BaseDocumentParser):
    """Extracts per-page structured segments from PDFs with OCR fallback for scanned pages."""

    supported_extensions: FrozenSet[str] = frozenset({".pdf"})

    def __init__(
        self,
        *,
        max_ocr_pages: Optional[int] = None,
        max_extracted_chars: Optional[int] = None,
        ocr_timeout_seconds: int = 20,
    ) -> None:
        self._max_ocr_pages = max_ocr_pages
        self._max_extracted_chars = max_extracted_chars
        self._ocr_timeout = max(1, int(ocr_timeout_seconds))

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

        if not file_bytes:
            warnings.append("Empty PDF payload provided.")
            return build_normalized_document(
                document_id=document_id,
                workspace_id=workspace_id,
                kb_id=kb_id,
                filename=filename,
                mime_type=mime_type or "application/pdf",
                segments=[],
                warnings=warnings,
                max_chars=self._max_extracted_chars,
            )

        max_ocr = get_max_ocr_pages(self._max_ocr_pages)
        ocr_pages_used = 0
        ocr_skipped_due_to_cap = 0
        ocr_configured = False
        tesseract_available: Optional[bool] = None

        with pymupdf.open(stream=file_bytes, filetype="pdf") as pdf_doc:
            total_pages = len(pdf_doc)
            for page_idx in range(total_pages):
                page = pdf_doc[page_idx]
                page_num = page_idx + 1
                blocks = page.get_text("blocks")
                page_paragraphs: List[str] = []
                detected_heading: Optional[str] = None

                for b in blocks:
                    # Block tuple: (x0, y0, x1, y1, text, block_no, block_type)
                    if len(b) > 4 and b[4] and (len(b) <= 6 or b[6] == 0):
                        raw_block = str(b[4]).strip()
                        if not raw_block:
                            continue
                        lines = [ln.strip() for ln in raw_block.splitlines() if ln.strip()]
                        if not lines:
                            continue
                        first_line = lines[0]
                        if len(lines) == 1 and (
                            (first_line.isupper() and 3 <= len(first_line) <= 80)
                            or (len(first_line) < 70 and first_line.endswith(":"))
                        ):
                            clean_heading = first_line.rstrip(":").strip()
                            if detected_heading is None and clean_heading:
                                detected_heading = clean_heading
                            page_paragraphs.append(f"### {first_line}")
                        else:
                            page_paragraphs.append(" ".join(lines))

                page_text = "\n\n".join(page_paragraphs).strip()
                alnum_count = sum(
                    1 for _ in itertools.islice((c for c in page_text if c.isalnum()), 25)
                )
                used_ocr = False

                # Per-page OCR fallback when embedded text is missing/minimal
                if alnum_count < 25:
                    if ocr_pages_used >= max_ocr:
                        ocr_skipped_due_to_cap += 1
                    else:
                        if not ocr_configured:
                            tesseract_available = configure_tesseract() is not None
                            ocr_configured = True
                        if tesseract_available:
                            ocr_pages_used += 1
                            pix = None
                            img = None
                            try:
                                pix = page.get_pixmap(dpi=150)
                                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                                ocr_text = pytesseract.image_to_string(
                                    img, timeout=self._ocr_timeout
                                ).strip()
                                if ocr_text:
                                    page_text = ocr_text
                                    used_ocr = True
                            except pytesseract.TesseractTimeoutError:
                                warnings.append(
                                    f"OCR timed out on page {page_num} after {self._ocr_timeout}s; page skipped."
                                )
                            except Exception as exc:
                                warnings.append(f"OCR failed on page {page_num}: {exc}")
                            finally:
                                if img is not None:
                                    try:
                                        img.close()
                                    except Exception:
                                        pass
                                pix = None
                        else:
                            warnings.append(
                                "Scanned PDF page encountered, but Tesseract OCR binary is unavailable."
                            )

                if page_text:
                    meta: dict = {"page_number": page_num}
                    if detected_heading:
                        meta["section_heading"] = detected_heading
                    if used_ocr:
                        meta["ocr_extracted"] = True
                    segments.append(ExtractedSegment(text=page_text, metadata=meta))

        if ocr_skipped_due_to_cap > 0:
            warnings.append(
                f"Skipped OCR on {ocr_skipped_due_to_cap} page(s) after reaching MAX_OCR_PAGES ({max_ocr})."
            )

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or "application/pdf",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
