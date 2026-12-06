"""Abstract document parser port and extension/MIME registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from typing import Dict, FrozenSet, List, Optional

from schemas.contracts import NormalizedDocument

V1_SUPPORTED_EXTENSIONS: FrozenSet[str] = frozenset(
    {
        ".pdf",
        ".docx",
        ".txt",
        ".md",
        ".csv",
        ".xlsx",
        ".pptx",
        ".html",
        ".json",
        ".png",
        ".jpg",
        ".jpeg",
    }
)


class UnsupportedDocumentFormatError(ValueError):
    """Raised when an uploaded document format is not supported by any registered parser."""


class DocumentParsingCancelledError(RuntimeError):
    """Raised when cooperative cancellation interrupts document parsing."""


class BaseDocumentParser(ABC):
    """Hexagonal port converting raw file bytes into a structured ``NormalizedDocument``."""

    supported_extensions: FrozenSet[str] = frozenset()

    @abstractmethod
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
        """Extract structured segments and metadata from ``file_bytes``."""
        ...


class ParserRegistry:
    """Registry mapping normalized file extensions to ``BaseDocumentParser`` adapters."""

    def __init__(self) -> None:
        self._by_extension: Dict[str, BaseDocumentParser] = {}

    def register(self, parser: BaseDocumentParser) -> None:
        for ext in parser.supported_extensions:
            normalized = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
            if normalized == ".doc":
                raise UnsupportedDocumentFormatError(
                    "Legacy .doc files are explicitly unsupported in v1; register .docx instead."
                )
            self._by_extension[normalized] = parser

    def get_for_filename(self, filename: str) -> BaseDocumentParser:
        ext = Path(filename or "").suffix.lower()
        if ext == ".doc":
            raise UnsupportedDocumentFormatError(
                "Legacy .doc files are not supported in v1. Please save as .docx or .pdf."
            )
        parser = self._by_extension.get(ext)
        if parser is None:
            raise UnsupportedDocumentFormatError(
                f"Unsupported document format '{ext or '<none>'}'."
            )
        return parser

    def list_supported_extensions(self) -> List[str]:
        return sorted(self._by_extension.keys())
