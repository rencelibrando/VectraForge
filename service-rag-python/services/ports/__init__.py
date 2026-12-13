"""Abstract Hexagonal Ports & Registries for VectraForge RAG services."""

from services.ports.chunker import BaseChunker, ChunkerRegistry
from services.ports.embedder import BaseEmbedder
from services.ports.embedding_compute import (
    BaseEmbeddingComputeProvider,
    EmbeddingComputeCircuitBreaker,
    EmbeddingComputeError,
    EmbeddingComputeRegistry,
    EmbeddingComputeUnavailableError,
    EmbeddingDimensionMismatchError,
)
from services.ports.evaluation import (
    BaseEvalMetric,
    EvalEvaluationInput,
    EvalMetricRegistry,
    EvalMetricScore,
)
from services.ports.llm import BaseLLMProvider, LLMConnectionConfig, LLMProviderError
from services.ports.model_discovery import (
    BaseModelDiscoverer,
    ModelDiscoveryConfig,
    ModelDiscoveryRegistry,
)
from services.ports.ocr import (
    BaseOcrEngine,
    OcrEngineError,
    OcrEngineRegistry,
    OcrEngineUnavailableError,
)
from services.ports.parser import BaseDocumentParser, ParserRegistry, UnsupportedDocumentFormatError
from services.ports.preprocessor import (
    BaseChunkFilter,
    BaseDocumentPreprocessor,
    PreprocessorRegistry,
)
from services.ports.reranker import BaseReranker, RerankerRegistry
from services.ports.semantic_cache import (
    BaseSemanticCache,
    SemanticCacheEntry,
    compute_semantic_config_hash,
    compute_semantic_filter_hash,
)
from services.ports.vector_store import BaseVectorStore

__all__ = [
    "BaseVectorStore",
    "BaseEmbedder",
    "BaseEmbeddingComputeProvider",
    "EmbeddingComputeRegistry",
    "EmbeddingComputeCircuitBreaker",
    "EmbeddingComputeError",
    "EmbeddingComputeUnavailableError",
    "EmbeddingDimensionMismatchError",
    "BaseEvalMetric",
    "EvalEvaluationInput",
    "EvalMetricRegistry",
    "EvalMetricScore",
    "BaseDocumentParser",
    "ParserRegistry",
    "UnsupportedDocumentFormatError",
    "BaseOcrEngine",
    "OcrEngineRegistry",
    "OcrEngineError",
    "OcrEngineUnavailableError",
    "BaseDocumentPreprocessor",
    "BaseChunkFilter",
    "PreprocessorRegistry",
    "BaseChunker",
    "ChunkerRegistry",
    "BaseReranker",
    "RerankerRegistry",
    "BaseSemanticCache",
    "SemanticCacheEntry",
    "compute_semantic_config_hash",
    "compute_semantic_filter_hash",
    "BaseLLMProvider",
    "LLMConnectionConfig",
    "LLMProviderError",
    "BaseModelDiscoverer",
    "ModelDiscoveryConfig",
    "ModelDiscoveryRegistry",
]
