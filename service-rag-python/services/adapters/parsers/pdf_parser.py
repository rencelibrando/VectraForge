"""PDF document parser adapter using PyMuPDF with pluggable ``BaseOcrEngine`` fallback."""

from __future__ import annotations

import itertools
import time
from typing import Any, Dict, FrozenSet, List, Optional

import pymupdf
from PIL import Image

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.ocr import get_active_ocr_engine
from services.adapters.parsers.common import (
    build_normalized_document,
    downsample_pil_image,
    get_max_ocr_image_dimension,
    get_max_ocr_pages,
    get_ocr_document_timeout_seconds,
    get_ocr_render_dpi,
)
from services.ports.ocr import BaseOcrEngine, OcrEngineError, OcrEngineUnavailableError
from services.ports.parser import BaseDocumentParser


class PdfParser(BaseDocumentParser):
    """Extracts per-page structured segments from PDFs with OCR fallback for scanned pages."""

    supported_extensions: FrozenSet[str] = frozenset({".pdf"})

    def __init__(
        self,
        *,
        ocr_engine: Optional[BaseOcrEngine] = None,
        max_ocr_pages: Optional[int] = None,
        max_extracted_chars: Optional[int] = None,
        ocr_timeout_seconds: Optional[float] = None,
        ocr_render_dpi: Optional[int] = None,
        max_ocr_dimension: Optional[int] = None,
    ) -> None:
        self._ocr_engine = ocr_engine
        self._max_ocr_pages = max_ocr_pages
        self._max_extracted_chars = max_extracted_chars
        self._ocr_timeout = ocr_timeout_seconds
        self._ocr_render_dpi = ocr_render_dpi
        self._max_ocr_dimension = max_ocr_dimension

    def _resolve_ocr_engine(self) -> BaseOcrEngine:
        if self._ocr_engine is not None:
            return self._ocr_engine
        return get_active_ocr_engine()

    @staticmethod
    def _extract_embedded_page_text(page: Any) -> tuple[str, Optional[str]]:
        blocks = page.get_text("blocks")
        page_paragraphs: List[str] = []
        detected_heading: Optional[str] = None

        for block in blocks:
            if len(block) > 4 and block[4] and (len(block) <= 6 or block[6] == 0):
                raw_block = str(block[4]).strip()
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

        return "\n\n".join(page_paragraphs).strip(), detected_heading

    def parse(
        self,
        file_bytes: bytes,
        filename: str,
        *,
        document_id: str = "",
        workspace_id: str = "",
        kb_id: str = "",
        mime_type: Optional[str] = None,
        max_ocr_pages: Optional[int] = None,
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

        effective_max_ocr = get_max_ocr_pages(
            max_ocr_pages if max_ocr_pages is not None else self._max_ocr_pages
        )
        render_dpi = get_ocr_render_dpi(self._ocr_render_dpi)
        max_ocr_dim = get_max_ocr_image_dimension(self._max_ocr_dimension)
        doc_timeout = get_ocr_document_timeout_seconds(self._ocr_timeout)

        ocr_pages_used = 0
        ocr_skipped_due_to_cap = 0
        ocr_skipped_due_to_budget = 0
        ocr_unavailable_warned = False
        ocr_budget_started: Optional[float] = None
        resolved_engine: Optional[BaseOcrEngine] = None

        with pymupdf.open(stream=file_bytes, filetype="pdf") as pdf_doc:
            total_pages = len(pdf_doc)
            for page_idx in range(total_pages):
                page = pdf_doc[page_idx]
                page_num = page_idx + 1
                page_text, detected_heading = self._extract_embedded_page_text(page)
                alnum_count = sum(
                    1 for _ in itertools.islice((c for c in page_text if c.isalnum()), 25)
                )

                used_ocr = False
                ocr_engine_used: Optional[str] = None
                ocr_confidence: Optional[float] = None

                # Per-page OCR fallback when embedded text is missing or minimal.
                if alnum_count < 25:
                    if ocr_pages_used >= effective_max_ocr:
                        ocr_skipped_due_to_cap += 1
                    elif ocr_unavailable_warned:
                        pass
                    elif (
                        ocr_budget_started is not None
                        and doc_timeout > 0.0
                        and (time.monotonic() - ocr_budget_started) >= doc_timeout
                    ):
                        ocr_skipped_due_to_budget += 1
                    else:
                        if resolved_engine is None:
                            try:
                                resolved_engine = self._resolve_ocr_engine()
                            except OcrEngineUnavailableError as exc:
                                warnings.append(f"Scanned PDF OCR skipped: {exc}")
                                ocr_unavailable_warned = True
                                resolved_engine = None

                        if resolved_engine is not None:
                            if ocr_budget_started is None:
                                ocr_budget_started = time.monotonic()
                            ocr_pages_used += 1
                            pix = None
                            raw_img = None
                            ocr_img = None
                            try:
                                # Scale oversized pages during PyMuPDF rasterization to avoid
                                # rendering a large buffer only to Lanczos-downsample it in Pillow.
                                rect = page.rect
                                base_zoom = render_dpi / 72.0
                                max_page_pt = max(float(rect.width), float(rect.height))
                                dpi_capped = False
                                if max_page_pt > 0.0 and (max_page_pt * base_zoom) > max_ocr_dim:
                                    zoom = max_ocr_dim / max_page_pt
                                    effective_dpi = max(1, int(round(zoom * 72.0)))
                                    dpi_capped = True
                                    warnings.append(
                                        f"Page {page_num}: Capped OCR render resolution from "
                                        f"{render_dpi} DPI to {effective_dpi} DPI (max {max_ocr_dim}px)."
                                    )
                                else:
                                    zoom = base_zoom

                                pix = page.get_pixmap(
                                    matrix=pymupdf.Matrix(zoom, zoom),
                                    alpha=False,
                                )
                                raw_img = Image.frombytes(
                                    "RGB", [pix.width, pix.height], pix.samples
                                )
                                ocr_img, resize_warn = downsample_pil_image(
                                    raw_img, max_ocr_dim
                                )
                                if resize_warn and not dpi_capped:
                                    warnings.append(f"Page {page_num}: {resize_warn}")
                                result = resolved_engine.recognize(ocr_img)
                                for ocr_warn in result.warnings:
                                    prefixed = f"Page {page_num}: {ocr_warn}"
                                    if prefixed not in warnings:
                                        warnings.append(prefixed)
                                if result.text.strip():
                                    page_text = result.text.strip()
                                    used_ocr = True
                                    ocr_engine_used = result.engine
                                    ocr_confidence = result.mean_confidence
                            except OcrEngineUnavailableError as exc:
                                warnings.append(f"Scanned PDF OCR unavailable: {exc}")
                                ocr_unavailable_warned = True
                            except OcrEngineError as exc:
                                warnings.append(f"OCR failed on page {page_num}: {exc}")
                            except Exception as exc:
                                warnings.append(f"OCR failed on page {page_num}: {exc}")
                            finally:
                                if ocr_img is not None and ocr_img is not raw_img:
                                    try:
                                        ocr_img.close()
                                    except Exception:
                                        pass
                                if raw_img is not None:
                                    try:
                                        raw_img.close()
                                    except Exception:
                                        pass
                                pix = None

                if page_text:
                    meta: Dict[str, Any] = {"page_number": page_num}
                    if detected_heading:
                        meta["section_heading"] = detected_heading
                    if used_ocr:
                        meta["ocr_extracted"] = True
                        if ocr_engine_used:
                            meta["ocr_engine"] = ocr_engine_used
                        if ocr_confidence is not None:
                            meta["ocr_confidence"] = ocr_confidence
                    segments.append(ExtractedSegment(text=page_text, metadata=meta))

        if ocr_skipped_due_to_cap > 0:
            warnings.append(
                f"Skipped OCR on {ocr_skipped_due_to_cap} page(s) after reaching "
                f"MAX_OCR_PAGES ({effective_max_ocr})."
            )
        if ocr_skipped_due_to_budget > 0:
            warnings.append(
                f"Skipped OCR on {ocr_skipped_due_to_budget} remaining page(s) after "
                f"exceeding OCR_DOCUMENT_TIMEOUT_SECONDS ({doc_timeout:.0f}s)."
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
