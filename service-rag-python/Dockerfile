# Two-stage production Dockerfile for VectraForge RAG Python service (v1 single-node)
# Selectable OCR packaging via --build-arg OCR_BACKEND=onnx|paddle|both (default: onnx)
# Selectable PyTorch build via --build-arg TORCH_VARIANT=cpu|cuda (default: cpu)
FROM python:3.11.11-slim AS builder

ARG OCR_BACKEND=onnx
ARG OCR_LANGUAGES=en
ARG OCR_MODEL_VARIANT=mobile
ARG TORCH_VARIANT=cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt requirements-ocr-paddle.txt ./
RUN if [ "$TORCH_VARIANT" = "cuda" ]; then \
        pip install --no-cache-dir "torch>=2.2.0" \
        && pip install --no-cache-dir -r requirements.txt; \
    else \
        pip install --no-cache-dir "torch>=2.2.0" --index-url https://download.pytorch.org/whl/cpu \
        && pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt; \
    fi \
    && if [ "$OCR_BACKEND" = "paddle" ] || [ "$OCR_BACKEND" = "both" ]; then \
        pip install --no-cache-dir -r requirements-ocr-paddle.txt; \
    fi

FROM python:3.11.11-slim AS runner

LABEL org.opencontainers.image.source="https://github.com/rencelibrando/VectraForge" \
      org.opencontainers.image.description="VectraForge Python RAG and Ingestion Service"

ARG OCR_BACKEND=onnx
ARG OCR_LANGUAGES=en
ARG OCR_MODEL_VARIANT=mobile
ARG TORCH_VARIANT=cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    HF_HOME=/data/hf_cache \
    HF_HUB_DISABLE_PROGRESS_BARS=1 \
    TQDM_DISABLE=1 \
    TOKENIZERS_PARALLELISM=false \
    OMP_NUM_THREADS=4 \
    MKL_NUM_THREADS=4 \
    TORCH_NUM_THREADS=4 \
    TORCH_NUM_INTEROP_THREADS=1 \
    EMBEDDING_DEVICE=${TORCH_VARIANT} \
    OCR_MODEL_DIR=/opt/ocr_models \
    OCR_LANGUAGES=${OCR_LANGUAGES} \
    OCR_MODEL_VARIANT=${OCR_MODEL_VARIANT} \
    OCR_USE_ANGLE_CLS=false \
    OCR_ENABLE_MKLDNN=false \
    PADDLE_PDX_CACHE_HOME=/opt/ocr_models \
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True

RUN set -eu; \
    apt-get update; \
    EXTRA_LIBS=""; \
    if [ "$OCR_BACKEND" = "paddle" ] || [ "$OCR_BACKEND" = "both" ]; then \
        EXTRA_LIBS="libgl1 libglib2.0-0"; \
    fi; \
    apt-get install -y --no-install-recommends \
        libpq5 \
        libgomp1 \
        curl \
        ${EXTRA_LIBS}; \
    rm -rf /var/lib/apt/lists/*; \
    useradd --create-home --uid 10001 appuser; \
    mkdir -p /data/hf_cache /opt/ocr_models /app; \
    chown -R appuser:appuser /data/hf_cache /opt/ocr_models /app

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY --chown=appuser:appuser . .

# Pre-bake selected OCR weights into /opt/ocr_models (outside shadowed /data/hf_cache volume)
RUN set -eu; \
    if [ "$OCR_BACKEND" = "onnx" ] || [ "$OCR_BACKEND" = "both" ]; then \
        python -c "from services.adapters.ocr.rapidocr_onnx import RapidOcrOnnxEngine; RapidOcrOnnxEngine(model_dir='/opt/ocr_models').preload_models()"; \
    fi; \
    if [ "$OCR_BACKEND" = "paddle" ] || [ "$OCR_BACKEND" = "both" ]; then \
        python -c "from services.adapters.ocr.paddleocr_native import PaddleOcrNativeEngine; PaddleOcrNativeEngine(model_dir='/opt/ocr_models').preload_models()"; \
    fi; \
    chown -R appuser:appuser /opt/ocr_models

ENV OCR_ENGINE=paddleocr_onnx

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/health || exit 1

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
