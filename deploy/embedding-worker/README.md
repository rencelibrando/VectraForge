# VectraForge Turnkey GPU Embedding Worker

Lightweight, standalone OpenAI-compatible embedding compute microservice (`POST /v1/embeddings`, `GET /v1/models`, `GET /health`) designed for self-hosted VectraForge operators who want to offload embedding execution to any cloud GPU VM or serverless GPU platform while keeping documents, PostgreSQL, and RAG orchestration strictly on-premises.

## Security Controls

- **Constant-time API key authentication:** Requires `EMBEDDING_WORKER_API_KEY` via `Authorization: Bearer <token>` or `X-Embedding-Compute-Key: <token>`.
- **Model allowlist:** Only models listed in `ALLOWED_EMBEDDING_MODELS` can be loaded (defaults to VectraForge catalog open-weight models).
- **Safe model loading:** `ALLOW_TRUST_REMOTE_CODE_MODELS` defaults to `false`.
- **Non-root container:** Runs as `workeruser` (`UID 10001`).

## Quickstart: Any Cloud GPU VM (Docker Compose)

Works on AWS EC2 GPU, GCP GCE, Azure NV/NC, Lambda Labs, Vast.ai, Hetzner GPU, or RunPod Pods:

```bash
cd deploy/embedding-worker
export EMBEDDING_WORKER_API_KEY="$(openssl rand -hex 32)"
docker compose up -d --build
```

Verify health:

```bash
curl -fsS http://127.0.0.1:8080/health
```

Put HTTPS in front (Caddy, Nginx, Cloudflare Tunnel, or Tailscale Funnel), then register the URL in VectraForge under **Settings -> Embedding Compute -> Add Compute Target -> VectraForge GPU Worker**.

## Quickstart: CPU Smoke Build

```bash
docker build --build-arg TORCH_VARIANT=cpu -t vectraforge-embedding-worker:cpu .
```

## Quickstart: RunPod Serverless

1. Build and push the image with `rp_handler.py` as the entrypoint command:

```bash
docker build -t your-registry/vectraforge-runpod-embed:latest .
docker push your-registry/vectraforge-runpod-embed:latest
```

2. Create a RunPod Serverless Endpoint with container start command `python -u rp_handler.py`, set `ALLOWED_EMBEDDING_MODELS`, and register the endpoint URL `https://api.runpod.ai/v2/<ENDPOINT_ID>` in VectraForge using the **RunPod Serverless** provider.

## Quickstart: Modal Serverless GPU

```bash
modal secret create vectraforge-worker-secret EMBEDDING_WORKER_API_KEY="$(openssl rand -hex 32)"
modal deploy modal_app.py
```

Copy the generated `.modal.run` HTTPS URL and register it in VectraForge using the **Modal GPU Endpoint** provider.

## Quickstart: GCP Cloud Run GPU / AWS ECS GPU

Push the built Docker image to Artifact Registry or ECR, expose port `8080` over HTTPS, set `EMBEDDING_WORKER_API_KEY` in container secrets, and register the HTTPS URL in VectraForge using the **VectraForge GPU Worker** provider.
