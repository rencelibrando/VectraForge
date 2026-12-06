"""PDF document parser adapter using PyMuPDF tables + pluggable ``BaseOcrEngine`` modes."""

from __future__ import annotations

import io
import itertools
import threading
import time
from typing import Any, Dict, FrozenSet, List, Optional, Set, Tuple

import pymupdf
from PIL import Image

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.ocr import get_active_ocr_engine
from services.adapters.parsers.common import (
    block_overlaps_table,
    build_normalized_document,
    downsample_pil_image,
    get_max_ocr_image_dimension,
    get_max_ocr_pages,
    get_ocr_document_timeout_seconds,
    get_ocr_render_dpi,
    is_blank_pil_image,
)
from services.adapters.preprocessors.tabular_serializer import (
    clean_table_matrix,
    serialize_table,
)
from services.ports.ocr import BaseOcrEngine, OcrEngineError, OcrEngineUnavailableError
from services.ports.parser import BaseDocumentParser, DocumentParsingCancelledError

_VALID_OCR_MODES = frozenset({"scanned_only", "embedded_images", "force_all"})
_MIN_EMBEDDED_IMAGE_WIDTH = 200
_MIN_EMBEDDED_IMAGE_HEIGHT = 120


def _to_rgb_pil(img: Image.Image) -> Image.Image:
    if img.mode == "RGBA":
        background = Image.new("RGB", img.size, (255, 255, 255))
        background.paste(img, mask=img.split()[3])
        return background
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


class PdfParser(BaseDocumentParser):
    """Extracts per-page text + tables from PDFs with blank-page skip and hybrid OCR modes."""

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
    def _extract_embedded_page_text(
        page: Any,
        *,
        extract_tables: bool = True,
        tabular_mode: str = "markdown_table",
    ) -> Tuple[str, Optional[str], int]:
        """Extract interleaved text blocks and detected tables in visual reading order."""
        table_items: List[Tuple[float, float, str]] = []
        table_bboxes: List[Tuple[float, float, float, float]] = []

        if extract_tables:
            try:
                finder = page.find_tables()
                for table in getattr(finder, "tables", None) or ():
                    raw_rows = table.extract()
                    headers, data_rows = clean_table_matrix(raw_rows)
                    if len(headers) < 2 or not data_rows:
                        continue
                    rendered = serialize_table(headers, data_rows, mode=tabular_mode)
                    if not rendered:
                        continue
                    bbox = tuple(float(v) for v in table.bbox[:4])
                    table_bboxes.append((bbox[0], bbox[1], bbox[2], bbox[3]))
                    table_items.append((bbox[1], bbox[0], rendered))
            except Exception:
                table_items = []
                table_bboxes = []

        blocks = page.get_text("blocks")
        ordered_items: List[Tuple[float, float, str]] = list(table_items)
        detected_heading: Optional[str] = None

        for block in blocks:
            if len(block) > 4 and block[4] and (len(block) <= 6 or block[6] == 0):
                if table_bboxes and block_overlaps_table(block[:4], table_bboxes):
                    continue
                raw_block = str(block[4]).strip()
                if not raw_block:
                    continue
                lines = [ln.strip() for ln in raw_block.splitlines() if ln.strip()]
                if not lines:
                    continue
                first_line = lines[0]
                y0 = float(block[1])
                x0 = float(block[0])
                if len(lines) == 1 and (
                    (first_line.isupper() and 3 <= len(first_line) <= 80)
                    or (len(first_line) < 70 and first_line.endswith(":"))
                ):
                    clean_heading = first_line.rstrip(":").strip()
                    if detected_heading is None and clean_heading:
                        detected_heading = clean_heading
                    ordered_items.append((y0, x0, f"### {first_line}"))
                else:
                    ordered_items.append((y0, x0, " ".join(lines)))

        ordered_items.sort(key=lambda item: (item[0], item[1]))
        rendered_page = "\n\n".join(text for _, _, text in ordered_items).strip()
        return rendered_page, detected_heading, len(table_items)

    def _render_page_for_ocr(
        self,
        page: Any,
        *,
        page_num: int,
        render_dpi: int,
        max_ocr_dim: int,
        warnings: List[str],
    ) -> Tuple[Optional[Image.Image], Optional[Image.Image]]:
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

        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        raw_img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        ocr_img, resize_warn = downsample_pil_image(raw_img, max_ocr_dim)
        if resize_warn and not dpi_capped:
            warnings.append(f"Page {page_num}: {resize_warn}")
        return raw_img, ocr_img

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
        extract_tables: bool = True,
        tabular_mode: str = "markdown_table",
        ocr_mode: str = "scanned_only",
        skip_blank_pages: bool = True,
        cancel_event: Optional[threading.Event] = None,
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

        resolved_ocr_mode = (ocr_mode or "scanned_only").strip().lower()
        if resolved_ocr_mode not in _VALID_OCR_MODES:
            resolved_ocr_mode = "scanned_only"

        effective_max_ocr = get_max_ocr_pages(
            max_ocr_pages if max_ocr_pages is not None else self._max_ocr_pages
        )
        render_dpi = get_ocr_render_dpi(self._ocr_render_dpi)
        max_ocr_dim = get_max_ocr_image_dimension(self._max_ocr_dimension)
        doc_timeout = get_ocr_document_timeout_seconds(self._ocr_timeout)

        ocr_pages_used = 0
        ocr_skipped_due_to_cap = 0
        ocr_skipped_due_to_budget = 0
        blank_pages_skipped = 0
        tables_extracted = 0
        embedded_images_ocred = 0
        ocr_unavailable_warned = False
        ocr_budget_started: Optional[float] = None
        resolved_engine: Optional[BaseOcrEngine] = None
        seen_image_xrefs: Set[int] = set()

        def acquire_ocr_engine() -> Optional[BaseOcrEngine]:
            nonlocal resolved_engine, ocr_unavailable_warned
            if ocr_unavailable_warned:
                return None
            if resolved_engine is not None:
                return resolved_engine
            try:
                resolved_engine = self._resolve_ocr_engine()
                return resolved_engine
            except OcrEngineUnavailableError as exc:
                warnings.append(f"Scanned PDF OCR skipped: {exc}")
                ocr_unavailable_warned = True
                return None

        def budget_exhausted() -> bool:
            return (
                ocr_budget_started is not None
                and doc_timeout > 0.0
                and (time.monotonic() - ocr_budget_started) >= doc_timeout
            )

        def check_cancelled() -> None:
            if cancel_event is not None and cancel_event.is_set():
                raise DocumentParsingCancelledError(
                    f"PDF parsing cancelled for '{filename}'."
                )

        check_cancelled()
        with pymupdf.open(stream=file_bytes, filetype="pdf") as pdf_doc:
            total_pages = len(pdf_doc)
            for page_idx in range(total_pages):
                check_cancelled()
                page = pdf_doc[page_idx]
                page_num = page_idx + 1
                page_text, detected_heading, page_tables = self._extract_embedded_page_text(
                    page,
                    extract_tables=extract_tables,
                    tabular_mode=tabular_mode,
                )
                tables_extracted += page_tables
                alnum_count = sum(
                    1 for _ in itertools.islice((c for c in page_text if c.isalnum()), 25)
                )

                used_ocr = False
                ocr_engine_used: Optional[str] = None
                ocr_confidence: Optional[float] = None
                wants_full_page_ocr = (
                    resolved_ocr_mode == "force_all" or alnum_count < 25
                )

                if wants_full_page_ocr:
                    if ocr_pages_used >= effective_max_ocr:
                        ocr_skipped_due_to_cap += 1
                    elif budget_exhausted():
                        ocr_skipped_due_to_budget += 1
                    else:
                        engine = acquire_ocr_engine()
                        if engine is not None:
                            if ocr_budget_started is None:
                                ocr_budget_started = time.monotonic()
                            raw_img = None
                            ocr_img = None
                            try:
                                raw_img, ocr_img = self._render_page_for_ocr(
                                    page,
                                    page_num=page_num,
                                    render_dpi=render_dpi,
                                    max_ocr_dim=max_ocr_dim,
                                    warnings=warnings,
                                )
                                assert ocr_img is not None
                                if skip_blank_pages and is_blank_pil_image(ocr_img):
                                    blank_pages_skipped += 1
                                else:
                                    ocr_pages_used += 1
                                    result = engine.recognize(ocr_img)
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

                if page_text:
                    meta: Dict[str, Any] = {"page_number": page_num}
                    if detected_heading:
                        meta["section_heading"] = detected_heading
                    if page_tables > 0:
                        meta["table_count"] = page_tables
                    if used_ocr:
                        meta["ocr_extracted"] = True
                        if resolved_ocr_mode == "force_all":
                            meta["ocr_source"] = "force_all"
                        if ocr_engine_used:
                            meta["ocr_engine"] = ocr_engine_used
                        if ocr_confidence is not None:
                            meta["ocr_confidence"] = ocr_confidence
                    segments.append(ExtractedSegment(text=page_text, metadata=meta))

                if (
                    resolved_ocr_mode == "embedded_images"
                    and not wants_full_page_ocr
                    and not ocr_unavailable_warned
                ):
                    for img_info in page.get_images(full=True):
                        check_cancelled()
                        xref = int(img_info[0])
                        if xref in seen_image_xrefs:
                            continue
                        seen_image_xrefs.add(xref)
                        if ocr_pages_used >= effective_max_ocr:
                            ocr_skipped_due_to_cap += 1
                            break
                        if budget_exhausted():
                            ocr_skipped_due_to_budget += 1
                            break

                        raw_extracted: Optional[Dict[str, Any]] = None
                        try:
                            raw_extracted = pdf_doc.extract_image(xref)
                        except Exception:
                            raw_extracted = None
                        if not raw_extracted or not raw_extracted.get("image"):
                            continue

                        width = int(raw_extracted.get("width") or 0)
                        height = int(raw_extracted.get("height") or 0)
                        if (
                            width < _MIN_EMBEDDED_IMAGE_WIDTH
                            or height < _MIN_EMBEDDED_IMAGE_HEIGHT
                        ):
                            continue

                        engine = acquire_ocr_engine()
                        if engine is None:
                            break
                        if ocr_budget_started is None:
                            ocr_budget_started = time.monotonic()

                        opened = None
                        rgb_img = None
                        ocr_img = None
                        try:
                            opened = Image.open(io.BytesIO(raw_extracted["image"]))
                            rgb_img = _to_rgb_pil(opened)
                            ocr_img, _ = downsample_pil_image(rgb_img, max_ocr_dim)
                            if skip_blank_pages and is_blank_pil_image(ocr_img):
                                blank_pages_skipped += 1
                                continue

                            ocr_pages_used += 1
                            result = engine.recognize(ocr_img)
                            for ocr_warn in result.warnings:
                                prefixed = f"Page {page_num}: {ocr_warn}"
                                if prefixed not in warnings:
                                    warnings.append(prefixed)
                            if result.text.strip():
                                embedded_images_ocred += 1
                                fig_meta: Dict[str, Any] = {
                                    "page_number": page_num,
                                    "ocr_extracted": True,
                                    "ocr_source": "embedded_image",
                                    "ocr_engine": result.engine,
                                    "ocr_confidence": result.mean_confidence,
                                }
                                if detected_heading:
                                    fig_meta["section_heading"] = detected_heading
                                segments.append(
                                    ExtractedSegment(
                                        text=result.text.strip(),
                                        metadata=fig_meta,
                                    )
                                )
                        except OcrEngineUnavailableError as exc:
                            warnings.append(f"Embedded image OCR unavailable: {exc}")
                            ocr_unavailable_warned = True
                            break
                        except Exception as exc:
                            warnings.append(
                                f"Embedded image OCR failed on page {page_num}: {exc}"
                            )
                        finally:
                            for candidate in (ocr_img, rgb_img, opened):
                                if candidate is not None:
                                    try:
                                        candidate.close()
                                    except Exception:
                                        pass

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

        doc_meta = {
            "tables_extracted": tables_extracted,
            "blank_pages_skipped": blank_pages_skipped,
            "embedded_images_ocred": embedded_images_ocred,
        }
        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or "application/pdf",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
            metadata=doc_meta,
        )
