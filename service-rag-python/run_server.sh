#!/usr/bin/env bash
set -euo pipefail

# VectraForge Python RAG Service Runner (Single-Node v1: uvicorn --workers 1)

echo "Starting VectraForge Python RAG Service..."

# Navigate to the service directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${SCRIPT_DIR}"

# Activate the virtual environment
if [ -d ".venv" ]; then
    # shellcheck source=/dev/null
    source ".venv/bin/activate"
    echo "Virtual environment activated from .venv"
elif [ -d "venv" ]; then
    # shellcheck source=/dev/null
    source "venv/bin/activate"
    echo "Virtual environment activated from venv"
else
    echo "Error: Virtual environment (.venv or venv) not found!"
    echo "Create one with: python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt"
    exit 1
fi

# Load unified root .env and optional service-local .env
if [ -f "${ROOT_DIR}/.env" ]; then
    set -a
    # shellcheck source=/dev/null
    source "${ROOT_DIR}/.env"
    set +a
fi
if [ -f "${SCRIPT_DIR}/.env" ]; then
    set -a
    # shellcheck source=/dev/null
    source "${SCRIPT_DIR}/.env"
    set +a
fi

if [ -z "${INTERNAL_SERVICE_SECRET:-}" ]; then
    echo "Warning: INTERNAL_SERVICE_SECRET is not set. Protected routes will fail closed (401/403)."
fi

export EMBEDDING_DEVICE="${EMBEDDING_DEVICE:-cpu}"
export HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-0}"
export TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-0}"

UVICORN_HOST="${UVICORN_HOST:-127.0.0.1}"
UVICORN_PORT="${UVICORN_PORT:-8000}"

echo "Starting VectraForge Uvicorn server on ${UVICORN_HOST}:${UVICORN_PORT} (workers=1, EMBEDDING_DEVICE=${EMBEDDING_DEVICE})..."
if [ "${UVICORN_RELOAD:-0}" = "1" ]; then
    exec uvicorn main:app --host "${UVICORN_HOST}" --port "${UVICORN_PORT}" --reload
else
    exec uvicorn main:app --host "${UVICORN_HOST}" --port "${UVICORN_PORT}" --workers 1
fi
