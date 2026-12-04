"""Abstract Hexagonal Ports & Registries for VectraForge RAG services."""

from services.ports.chunker import BaseChunker, ChunkerRegistry
from services.ports.embedder import BaseEmbedder
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig, LLMProviderError
from services.ports.ocr import (
    BaseOcrEngine,
    OcrEngineError,
    OcrEngineRegistry,
    OcrEngineUnavailableError,
)
from services.ports.parser import BaseDocumentParser, ParserRegistry, UnsupportedDocumentFormatError
from services.ports.reranker import BaseReranker, RerankerRegistry
from services.ports.vector_store import BaseVectorStore

__all__ = [
    "BaseVectorStore",
    "BaseEmbedder",
    "BaseDocumentParser",
    "ParserRegistry",
    "UnsupportedDocumentFormatError",
    "BaseOcrEngine",
    "OcrEngineRegistry",
    "OcrEngineError",
    "OcrEngineUnavailableError",
    "BaseChunker",
    "ChunkerRegistry",
    "BaseReranker",
    "RerankerRegistry",
    "BaseLLMProvider",
    "LLMConnectionConfig",
    "LLMProviderError",
]
