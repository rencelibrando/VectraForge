import type {
  EmbeddingComputeFallbackPolicy,
  EmbeddingComputeMode,
  EmbeddingComputeProviderCatalogItem,
  EmbeddingComputeProviderType,
  EmbeddingComputeTarget,
  EmbeddingComputeTelemetry,
  WorkspaceEmbeddingComputeMode,
} from "@/types/rag-contracts";

export const COMPUTE_PROVIDER_LABELS: Record<EmbeddingComputeProviderType, string> = {
  vectraforge_worker: "VectraForge GPU Worker",
  huggingface_tei: "HuggingFace TEI",
  runpod_serverless: "RunPod Serverless",
  modal_endpoint: "Modal GPU Endpoint",
  cloudflare_workers_ai: "Cloudflare Workers AI",
  openai_compatible: "OpenAI-Compatible GPU",
  custom_http: "Custom HTTP",
};

export const EMBEDDING_COMPUTE_MODE_OPTIONS: ReadonlyArray<{
  value: EmbeddingComputeMode;
  label: string;
}> = [
  { value: "local_only", label: "Local Only" },
  { value: "offload_all_local", label: "Offload All Local" },
  { value: "offload_selected", label: "Per-Model Routing" },
];

export const WORKSPACE_EMBEDDING_COMPUTE_MODE_OPTIONS: ReadonlyArray<{
  value: WorkspaceEmbeddingComputeMode;
  label: string;
}> = [
  { value: "inherit_platform", label: "Inherit Platform" },
  { value: "local_only", label: "Local Only" },
  { value: "offload_all_local", label: "Offload All Local" },
  { value: "offload_selected", label: "Per-Model Routing" },
];

export const EMBEDDING_COMPUTE_FALLBACK_OPTIONS: ReadonlyArray<{
  value: EmbeddingComputeFallbackPolicy;
  label: string;
}> = [
  { value: "fail_closed", label: "Fail Closed (Recommended)" },
  { value: "fallback_to_local", label: "Fallback to Local CPU/GPU" },
];

export function formatComputeModeLabel(mode: WorkspaceEmbeddingComputeMode | undefined): string {
  switch (mode) {
    case "inherit_platform":
      return "Inherit Platform Default";
    case "offload_all_local":
      return "Offload All Local";
    case "offload_selected":
      return "Per-Model Routing";
    default:
      return "Local Only";
  }
}

export function summarizeCircuitHealth(telemetry: EmbeddingComputeTelemetry | null): {
  label: string;
  tone: "success" | "warning" | "destructive" | "secondary";
  detail: string;
} {
  if (!telemetry) {
    return {
      label: "Engine Offline",
      tone: "secondary",
      detail: "Python service unreachable",
    };
  }
  const circuits = telemetry.circuits || [];
  if (circuits.length === 0) {
    return {
      label: telemetry.enabled_targets_count > 0 ? "Healthy" : "Standby",
      tone: telemetry.enabled_targets_count > 0 ? "success" : "secondary",
      detail: `${telemetry.fallback_activations} fallback activations`,
    };
  }
  const openCount = circuits.filter((c) => c.state === "open").length;
  const halfOpenCount = circuits.filter((c) => c.state === "half_open").length;
  if (openCount > 0) {
    return {
      label: `${openCount} Circuit Open`,
      tone: "destructive",
      detail: `${telemetry.fallback_activations} fallback activations`,
    };
  }
  if (halfOpenCount > 0) {
    return {
      label: `${halfOpenCount} Probing`,
      tone: "warning",
      detail: `${circuits.length} targets monitored`,
    };
  }
  return {
    label: "All Circuits Closed",
    tone: "success",
    detail: `${circuits.length} targets healthy`,
  };
}

export function formatEndpointHost(endpointUrl: string): string {
  try {
    const parsed = new URL(endpointUrl);
    return parsed.host + (parsed.pathname !== "/" ? parsed.pathname : "");
  } catch {
    return endpointUrl;
  }
}

export interface TargetDraftState {
  id: string | null;
  name: string;
  provider: EmbeddingComputeProviderType;
  endpoint_url: string;
  api_key: string;
  clear_api_key: boolean;
  auth_header_name: string;
  auth_header_prefix: string;
  custom_headers_json: string;
  provider_config: Record<string, unknown>;
  model_overrides_json: string;
  max_batch_size: number;
  max_concurrent_requests: number;
  connect_timeout_seconds: number;
  read_timeout_seconds: number;
  is_enabled: boolean;
}

export function createEmptyTargetDraft(
  catalogItem?: EmbeddingComputeProviderCatalogItem
): TargetDraftState {
  const defaults: Record<string, unknown> = {};
  for (const field of catalogItem?.config_fields || []) {
    if (field.default_value !== undefined) {
      defaults[field.key] = field.default_value;
    }
  }
  return {
    id: null,
    name: "",
    provider: catalogItem?.id || "vectraforge_worker",
    endpoint_url: catalogItem?.default_endpoint_url || "",
    api_key: "",
    clear_api_key: false,
    auth_header_name: catalogItem?.default_auth_header_name || "X-Embedding-Compute-Key",
    auth_header_prefix: catalogItem?.default_auth_header_prefix ?? "",
    custom_headers_json: "{}",
    provider_config: defaults,
    model_overrides_json: "{}",
    max_batch_size: catalogItem?.default_max_batch_size ?? 64,
    max_concurrent_requests: catalogItem?.default_max_concurrent_requests ?? 4,
    connect_timeout_seconds: 10,
    read_timeout_seconds: catalogItem?.default_read_timeout_seconds ?? 120,
    is_enabled: true,
  };
}

export function targetToDraft(target: EmbeddingComputeTarget): TargetDraftState {
  return {
    id: target.id,
    name: target.name,
    provider: target.provider,
    endpoint_url: target.endpoint_url,
    api_key: "",
    clear_api_key: false,
    auth_header_name: target.auth_header_name,
    auth_header_prefix: target.auth_header_prefix,
    custom_headers_json: JSON.stringify(target.custom_headers || {}, null, 2),
    provider_config: { ...(target.provider_config || {}) },
    model_overrides_json: JSON.stringify(target.model_overrides || {}, null, 2),
    max_batch_size: target.max_batch_size,
    max_concurrent_requests: target.max_concurrent_requests,
    connect_timeout_seconds: target.connect_timeout_seconds,
    read_timeout_seconds: target.read_timeout_seconds,
    is_enabled: target.is_enabled,
  };
}

export function parseJsonObjectString(
  raw: string,
  fieldLabel: string
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: `${fieldLabel} must be a JSON object.` };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: `${fieldLabel} contains invalid JSON.` };
  }
}

export const WORKER_DOCKER_SNIPPET = [
  "cd deploy/embedding-worker",
  'export EMBEDDING_WORKER_API_KEY="$(openssl rand -hex 32)"',
  "docker compose up -d --build",
  "curl -fsS http://127.0.0.1:8080/health",
].join("\n");

export const WORKER_RUNPOD_SNIPPET = [
  "cd deploy/embedding-worker",
  "docker build -t your-registry/vectraforge-runpod-embed:latest .",
  "docker push your-registry/vectraforge-runpod-embed:latest",
  "# Create RunPod Serverless endpoint with command: python -u rp_handler.py",
  "# Endpoint URL: https://api.runpod.ai/v2/<ENDPOINT_ID>",
].join("\n");

export const WORKER_MODAL_SNIPPET = [
  "cd deploy/embedding-worker",
  'modal secret create vectraforge-worker-secret EMBEDDING_WORKER_API_KEY="$(openssl rand -hex 32)"',
  "modal deploy modal_app.py",
].join("\n");
