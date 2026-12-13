# Turnkey VectraForge Embedding Compute Worker
# Build with --build-arg TORCH_VARIANT=cuda (GPU default) or --build-arg TORCH_VARIANT=cpu
FROM python:3.11.11-slim AS builder

ARG TORCH_VARIANT=cuda

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt ./
RUN if [ "$TORCH_VARIANT" = "cpu" ]; then \
        pip install --no-cache-dir "torch>=2.2.0,<3.0.0" --index-url https://download.pytorch.org/whl/cpu; \
    else \
        pip install --no-cache-dir "torch>=2.2.0,<3.0.0"; \
    fi \
    && pip install --no-cache-dir -r requirements.txt

FROM python:3.11.11-slim AS runner

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    HF_HOME=/data/hf_cache \
    HF_HUB_DISABLE_PROGRESS_BARS=1 \
    TQDM_DISABLE=1 \
    TOKENIZERS_PARALLELISM=false \
    EMBEDDING_DEVICE=auto \
    MAX_LOADED_MODELS=2 \
    EMBED_BATCH_SIZE=64 \
    ALLOW_TRUST_REMOTE_CODE_MODELS=false

RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends curl libgomp1; \
    rm -rf /var/lib/apt/lists/*; \
    useradd --create-home --uid 10001 workeruser; \
    mkdir -p /data/hf_cache /app; \
    chown -R workeruser:workeruser /data/hf_cache /app

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY --chown=workeruser:workeruser app.py rp_handler.py modal_app.py requirements.txt ./

USER workeruser
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
