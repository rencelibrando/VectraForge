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

# --- Database & Storage ---
POSTGRES_DB_URL = os.getenv(
    "POSTGRES_DB_URL",
    os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:54422/postgres"),
)
SUPABASE_URL = os.getenv("SUPABASE_URL", "http://localhost:54421")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()

# --- Security & Networking ---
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

# --- Embeddings & Bounded Ingestion Worker ---
DEFAULT_EMBEDDING_MODEL = os.getenv(
    "DEFAULT_EMBEDDING_MODEL",
    os.getenv("EMBEDDING_MODEL_NAME", "intfloat/multilingual-e5-base"),
)
EMBEDDING_MODEL_NAME = DEFAULT_EMBEDDING_MODEL
EMBEDDING_DIMENSION = int(os.getenv("EMBEDDING_DIMENSION", "768"))
EMBEDDING_DEVICE = os.getenv("EMBEDDING_DEVICE", "cpu").strip().lower()
MAX_LOADED_LOCAL_EMBEDDERS = int(os.getenv("MAX_LOADED_LOCAL_EMBEDDERS", "1"))
ALLOW_TRUST_REMOTE_CODE_MODELS = (
    os.getenv("ALLOW_TRUST_REMOTE_CODE_MODELS", "false").strip().lower() == "true"
)
ENABLE_INGESTION_WORKER = os.getenv("ENABLE_INGESTION_WORKER", "true").strip().lower() == "true"
INGESTION_MAX_CONCURRENT = int(os.getenv("INGESTION_MAX_CONCURRENT", "2"))
MAX_CHUNKS_PER_DOCUMENT = int(os.getenv("MAX_CHUNKS_PER_DOCUMENT", "2000"))
MAX_OCR_PAGES = int(os.getenv("MAX_OCR_PAGES", "50"))
TESSERACT_CMD = os.getenv("TESSERACT_CMD", "").strip()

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
