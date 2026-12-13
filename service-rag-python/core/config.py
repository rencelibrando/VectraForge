import os
from pathlib import Path
from dotenv import load_dotenv

# 1. Load root-level unified .env if available
ROOT_DIR = Path(__file__).resolve().parent.parent.parent
root_env_path = ROOT_DIR / ".env"
if root_env_path.exists():
    load_dotenv(root_env_path, override=False)

# 2. Load service-specific .env (overriding defaults if defined locally)
service_env_path = Path(__file__).resolve().parent.parent / ".env"
if service_env_path.exists():
    load_dotenv(service_env_path, override=True)
else:
    load_dotenv(override=True)

# Database & Storage
POSTGRES_DB_URL = os.getenv(
    "POSTGRES_DB_URL",
    os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:54422/postgres"),
)
DB_POOL_MIN = max(1, int(os.getenv("DB_POOL_MIN", "1")))
PYTHON_DB_POOL_MAX = max(
    DB_POOL_MIN,
    int(os.getenv("PYTHON_DB_POOL_MAX", os.getenv("DB_POOL_MAX", "15"))),
)
DB_STATEMENT_TIMEOUT_MS = max(0, int(os.getenv("DB_STATEMENT_TIMEOUT_MS", "30000")))
DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = max(
    0, int(os.getenv("DB_IDLE_IN_TRANSACTION_TIMEOUT_MS", "30000"))
)
DB_CONNECT_TIMEOUT_SECONDS = max(1, int(os.getenv("DB_CONNECT_TIMEOUT_SECONDS", "10")))
SUPABASE_URL = os.getenv("SUPABASE_URL", "http://localhost:54421")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").strip().upper()

# Security & Networking
INTERNAL_SERVICE_SECRET = os.getenv("INTERNAL_SERVICE_SECRET", "").strip()
CREDENTIALS_ENCRYPTION_KEY = os.getenv("CREDENTIALS_ENCRYPTION_KEY", "").strip()
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000").split(",")
    if origin.strip()
]
ALLOW_PRIVATE_MODEL_URLS = os.getenv("ALLOW_PRIVATE_MODEL_URLS", "false").strip().lower() == "true"
ALLOWED_INTERNAL_MODEL_HOSTS = [
    host.strip().lower()
    for host in os.getenv("ALLOWED_INTERNAL_MODEL_HOSTS", "localhost,127.0.0.1,host.docker.internal").split(",")
    if host.strip()
]
LLM_PROVIDER_TIMEOUT_SECONDS = float(os.getenv("LLM_PROVIDER_TIMEOUT_SECONDS", "110.0"))
LLM_CONNECT_TIMEOUT_SECONDS = float(os.getenv("LLM_CONNECT_TIMEOUT_SECONDS", "10.0"))

# Embeddings, Rerankers, Caches & Bounded Ingestion Worker
DEFAULT_EMBEDDING_MODEL = os.getenv(
    "DEFAULT_EMBEDDING_MODEL",
    os.getenv("EMBEDDING_MODEL_NAME", "intfloat/multilingual-e5-base"),
)
EMBEDDING_MODEL_NAME = DEFAULT_EMBEDDING_MODEL
EMBEDDING_DIMENSION = int(os.getenv("EMBEDDING_DIMENSION", "768"))
EMBEDDING_DEVICE = os.getenv("EMBEDDING_DEVICE", "cpu").strip().lower()
MAX_LOADED_LOCAL_EMBEDDERS = int(os.getenv("MAX_LOADED_LOCAL_EMBEDDERS", "1"))
MAX_LOADED_LOCAL_RERANKERS = max(1, int(os.getenv("MAX_LOADED_LOCAL_RERANKERS", "1")))
TORCH_NUM_THREADS = max(0, int(os.getenv("TORCH_NUM_THREADS", "0")))
TORCH_NUM_INTEROP_THREADS = max(1, int(os.getenv("TORCH_NUM_INTEROP_THREADS", "1")))
CPU_EXECUTOR_MAX_WORKERS = max(1, int(os.getenv("CPU_EXECUTOR_MAX_WORKERS", "2")))
QUERY_EMBED_CACHE_MAXSIZE = max(0, int(os.getenv("QUERY_EMBED_CACHE_MAXSIZE", "512")))
QUERY_EMBED_CACHE_TTL_SECONDS = max(0.0, float(os.getenv("QUERY_EMBED_CACHE_TTL_SECONDS", "120.0")))
EMBEDDING_CATALOG_TTL_SECONDS = max(0.0, float(os.getenv("EMBEDDING_CATALOG_TTL_SECONDS", "300.0")))
EMBEDDING_COMPUTE_CIRCUIT_FAILURE_THRESHOLD = max(
    1, int(os.getenv("EMBEDDING_COMPUTE_CIRCUIT_FAILURE_THRESHOLD", "5"))
)
EMBEDDING_COMPUTE_CIRCUIT_COOLDOWN_SECONDS = max(
    1.0, float(os.getenv("EMBEDDING_COMPUTE_CIRCUIT_COOLDOWN_SECONDS", "30"))
)
ALLOW_TRUST_REMOTE_CODE_MODELS = (
    os.getenv("ALLOW_TRUST_REMOTE_CODE_MODELS", "false").strip().lower() == "true"
)
ENABLE_INGESTION_WORKER = os.getenv("ENABLE_INGESTION_WORKER", "true").strip().lower() == "true"
INGESTION_MAX_CONCURRENT = int(os.getenv("INGESTION_MAX_CONCURRENT", "2"))
INGESTION_UPSERT_WINDOW_SIZE = max(
    50, min(1000, int(os.getenv("INGESTION_UPSERT_WINDOW_SIZE", "250")))
)
EMBED_CLOUD_MAX_CONCURRENT = max(
    1, min(6, int(os.getenv("EMBED_CLOUD_MAX_CONCURRENT", "3")))
)
CONTEXTUAL_ENRICH_MAX_CONCURRENT = max(
    1, min(8, int(os.getenv("CONTEXTUAL_ENRICH_MAX_CONCURRENT", "3")))
)
MAX_CHUNKS_PER_DOCUMENT = int(os.getenv("MAX_CHUNKS_PER_DOCUMENT", "2000"))
MAX_OCR_PAGES = int(os.getenv("MAX_OCR_PAGES", "50"))
MAX_EVAL_CASES_PER_RUN = max(1, min(1000, int(os.getenv("MAX_EVAL_CASES_PER_RUN", "200"))))
EVAL_CASE_CONCURRENCY = max(1, min(8, int(os.getenv("EVAL_CASE_CONCURRENCY", "2"))))

# OCR Engine Configuration (Phase 6: Pluggable PaddleOCR ONNX / Native)
OCR_ENGINE = os.getenv("OCR_ENGINE", "paddleocr_onnx").strip().lower()
OCR_LANGUAGES = os.getenv("OCR_LANGUAGES", "en").strip()
OCR_MODEL_DIR = os.getenv("OCR_MODEL_DIR", "").strip()
OCR_MODEL_VARIANT = os.getenv("OCR_MODEL_VARIANT", "mobile").strip().lower()
OCR_USE_ANGLE_CLS = os.getenv("OCR_USE_ANGLE_CLS", "false").strip().lower() == "true"
OCR_RENDER_DPI = max(72, min(400, int(os.getenv("OCR_RENDER_DPI", "200"))))
OCR_MAX_IMAGE_DIMENSION = max(512, int(os.getenv("OCR_MAX_IMAGE_DIMENSION", "2400")))
OCR_MIN_CONFIDENCE = max(0.0, min(1.0, float(os.getenv("OCR_MIN_CONFIDENCE", "0.65"))))
OCR_BOX_MIN_CONFIDENCE = max(0.0, min(1.0, float(os.getenv("OCR_BOX_MIN_CONFIDENCE", "0.30"))))
OCR_MAX_CONCURRENT = max(1, int(os.getenv("OCR_MAX_CONCURRENT", "1")))
OCR_DOCUMENT_TIMEOUT_SECONDS = max(
    5.0, float(os.getenv("OCR_DOCUMENT_TIMEOUT_SECONDS", "120.0"))
)
OCR_ENABLE_MKLDNN = os.getenv("OCR_ENABLE_MKLDNN", "false").strip().lower() == "true"

# --- Platform Fallback LLM Configuration (Legacy Aliases Kept Until Phase 3) ---
PLATFORM_LOCAL_LLM_URL = os.getenv(
    "PLATFORM_LOCAL_LLM_URL",
    os.getenv("LM_STUDIO_URL", "http://localhost:1234/v1"),
)
PLATFORM_LOCAL_LLM_MODEL = os.getenv(
    "PLATFORM_LOCAL_LLM_MODEL",
    os.getenv("LM_STUDIO_MODEL", ""),
).strip("\"'")

LM_STUDIO_URL = PLATFORM_LOCAL_LLM_URL
LM_STUDIO_MODEL = PLATFORM_LOCAL_LLM_MODEL
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "lmstudio").lower()

# --- Shared Local GPU Concurrency & Queue Policy ---
MAX_LOCAL_GPU_CONCURRENT = int(
    os.getenv("MAX_LOCAL_GPU_CONCURRENT", os.getenv("MAX_CONCURRENT_QUERIES", "1"))
)
MAX_CONCURRENT_QUERIES = MAX_LOCAL_GPU_CONCURRENT
MAX_QUEUE_SIZE = int(os.getenv("MAX_QUEUE_SIZE", "50"))
QUEUE_TIMEOUT_SECONDS = float(os.getenv("QUEUE_TIMEOUT_SECONDS", "180.0"))


def resolve_embedding_device() -> str:
    """Resolves the runtime device for local embeddings (cpu default, auto, cuda, mps)."""
    raw = os.getenv("EMBEDDING_DEVICE", EMBEDDING_DEVICE).strip().lower()
    if raw == "auto":
        try:
            import torch

            return "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            return "cpu"
    return raw if raw in ("cpu", "cuda", "mps") else "cpu"
