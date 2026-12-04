"""Concrete ``BaseDocumentParser`` adapters and default ``ParserRegistry`` factory."""

from __future__ import annotations

from typing import Optional

from services.adapters.parsers.csv_parser import CsvParser
from services.adapters.parsers.docx_parser import DocxParser
from services.adapters.parsers.html_parser import HtmlParser
from services.adapters.parsers.image_ocr_parser import ImageOcrParser
from services.adapters.parsers.json_parser import JsonParser
from services.adapters.parsers.pdf_parser import PdfParser
from services.adapters.parsers.pptx_parser import PptxParser
from services.adapters.parsers.text_md_parser import TextMarkdownParser
from services.adapters.parsers.xlsx_parser import XlsxParser
from services.ports.ocr import BaseOcrEngine
from services.ports.parser import ParserRegistry


def build_default_parser_registry(
    ocr_engine: Optional[BaseOcrEngine] = None,
) -> ParserRegistry:
    """Instantiate a ``ParserRegistry`` wired with all 9 v1 document parsers (no ``.doc``)."""
    registry = ParserRegistry()
    for parser in (
        PdfParser(ocr_engine=ocr_engine),
        DocxParser(),
        TextMarkdownParser(),
        CsvParser(),
        XlsxParser(),
        PptxParser(),
        HtmlParser(),
        JsonParser(),
        ImageOcrParser(ocr_engine=ocr_engine),
    ):
        registry.register(parser)
    return registry


__all__ = [
    "CsvParser",
    "DocxParser",
    "HtmlParser",
    "ImageOcrParser",
    "JsonParser",
    "PdfParser",
    "PptxParser",
    "TextMarkdownParser",
    "XlsxParser",
    "build_default_parser_registry",
]
