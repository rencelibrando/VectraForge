import type {
  LLMConnectionPurpose,
  LLMProviderType,
} from "../types/rag-contracts";

export type ProviderCategory = "cloud" | "local" | "custom";

export interface LLMProviderPreset {
  id: LLMProviderType;
  label: string;
  category: ProviderCategory;
  purposes: LLMConnectionPurpose[];
  defaultBaseUrl: string;
  requiresBaseUrl: boolean;
  requiresApiKey: boolean;
  exampleChatModel: string;
  exampleEmbeddingModel?: string;
  exampleRerankModel?: string;
  defaultContextWindow: number;
  authHint: string;
  description: string;
}

export const DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE: Record<string, unknown> = {
  model: "{{model_id}}",
  system: "{{system_prompt}}",
  prompt: "{{user_query}}",
  history: "{{messages}}",
  max_new_tokens: "{{max_tokens}}",
  temperature: "{{temperature}}",
};

export const LLM_PROVIDER_PRESETS: LLMProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    category: "cloud",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "gpt-4o-mini",
    exampleEmbeddingModel: "text-embedding-3-small",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "GPT-4o, GPT-5, o1/o3 reasoning models, and text-embedding-3.",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    category: "cloud",
    purposes: ["chat"],
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "claude-sonnet-4-5",
    defaultContextWindow: 200000,
    authHint: "x-api-key + anthropic-version",
    description: "Claude Messages API with automatic alternating turn normalization.",
  },
  {
    id: "google_gemini",
    label: "Google Gemini",
    category: "cloud",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "gemini-2.5-flash",
    exampleEmbeddingModel: "gemini-embedding-001",
    defaultContextWindow: 1000000,
    authHint: "x-goog-api-key header only",
    description: "Gemini chat and embedding API using header-only authentication.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    category: "cloud",
    purposes: ["chat"],
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "openai/gpt-4o-mini",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "Unified OpenAI-compatible router across commercial and open models.",
  },
  {
    id: "groq",
    label: "Groq",
    category: "cloud",
    purposes: ["chat"],
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "llama-3.3-70b-versatile",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "Low-latency OpenAI-compatible LPU inference.",
  },
  {
    id: "together",
    label: "Together AI",
    category: "cloud",
    purposes: ["chat"],
    defaultBaseUrl: "https://api.together.xyz/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "Serverless and dedicated open-weights inference.",
  },
  {
    id: "mistral",
    label: "Mistral AI",
    category: "cloud",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "mistral-large-latest",
    exampleEmbeddingModel: "mistral-embed",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "EU-friendly Mistral chat and embedding endpoints.",
  },
  {
    id: "azure_openai",
    label: "Azure OpenAI",
    category: "cloud",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "https://your-resource.openai.azure.com",
    requiresBaseUrl: true,
    requiresApiKey: true,
    exampleChatModel: "gpt-4o-deployment",
    exampleEmbeddingModel: "text-embedding-3-small",
    defaultContextWindow: 128000,
    authHint: "api-key header + api-version",
    description: "Enterprise Azure OpenAI deployment endpoint.",
  },
  {
    id: "cohere",
    label: "Cohere",
    category: "cloud",
    purposes: ["embedding", "rerank"],
    defaultBaseUrl: "https://api.cohere.com/v2",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "command-r-plus",
    exampleEmbeddingModel: "embed-v4.0",
    exampleRerankModel: "rerank-v3.5",
    defaultContextWindow: 128000,
    authHint: "Authorization: Bearer <key>",
    description: "Enterprise multilingual embeddings and neural reranking.",
  },
  {
    id: "voyage",
    label: "Voyage AI",
    category: "cloud",
    purposes: ["embedding"],
    defaultBaseUrl: "https://api.voyageai.com/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "voyage-3.5",
    exampleEmbeddingModel: "voyage-3.5",
    defaultContextWindow: 32000,
    authHint: "Authorization: Bearer <key>",
    description: "Domain-specialized enterprise embeddings (general, finance, legal, code).",
  },
  {
    id: "jina",
    label: "Jina AI",
    category: "cloud",
    purposes: ["embedding", "rerank"],
    defaultBaseUrl: "https://api.jina.ai/v1",
    requiresBaseUrl: false,
    requiresApiKey: true,
    exampleChatModel: "jina-embeddings-v3",
    exampleEmbeddingModel: "jina-embeddings-v3",
    exampleRerankModel: "jina-reranker-v2-base-multilingual",
    defaultContextWindow: 8192,
    authHint: "Authorization: Bearer <key>",
    description: "Fast Matryoshka embeddings and multilingual reranker API.",
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    category: "local",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "http://localhost:1234/v1",
    requiresBaseUrl: false,
    requiresApiKey: false,
    exampleChatModel: "local-model",
    exampleEmbeddingModel: "text-embedding-nomic-embed-text-v1.5",
    defaultContextWindow: 8192,
    authHint: "Optional Bearer token",
    description: "Local OpenAI-compatible runtime; queues only on shared platform GPU.",
  },
  {
    id: "ollama",
    label: "Ollama",
    category: "local",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresBaseUrl: false,
    requiresApiKey: false,
    exampleChatModel: "llama3.1:8b",
    exampleEmbeddingModel: "nomic-embed-text",
    defaultContextWindow: 8192,
    authHint: "Optional Bearer token",
    description: "Self-hosted Ollama OpenAI-compatible API.",
  },
  {
    id: "vllm",
    label: "vLLM",
    category: "local",
    purposes: ["chat", "embedding"],
    defaultBaseUrl: "http://localhost:8001/v1",
    requiresBaseUrl: false,
    requiresApiKey: false,
    exampleChatModel: "Qwen/Qwen2.5-7B-Instruct",
    exampleEmbeddingModel: "BAAI/bge-m3",
    defaultContextWindow: 32768,
    authHint: "Optional Bearer token",
    description: "High-throughput self-hosted vLLM serving engine.",
  },
  {
    id: "custom_openai",
    label: "Custom OpenAI-Compat",
    category: "custom",
    purposes: ["chat", "embedding", "rerank"],
    defaultBaseUrl: "https://llm-gateway.example.com/v1",
    requiresBaseUrl: true,
    requiresApiKey: false,
    exampleChatModel: "internal-chat-v1",
    exampleEmbeddingModel: "internal-embed-v1",
    exampleRerankModel: "internal-rerank-v1",
    defaultContextWindow: 16384,
    authHint: "Customizable auth header + prefix",
    description: "LiteLLM, TGI, HuggingFace TEI, or private OpenAI-compatible gateway.",
  },
  {
    id: "custom_http",
    label: "Custom HTTP / SSE (BYOM)",
    category: "custom",
    purposes: ["chat", "embedding", "rerank"],
    defaultBaseUrl: "https://ml.example.com/v1/generate",
    requiresBaseUrl: true,
    requiresApiKey: false,
    exampleChatModel: "proprietary-model-v1",
    exampleEmbeddingModel: "proprietary-embed-v1",
    exampleRerankModel: "proprietary-rerank-v1",
    defaultContextWindow: 8192,
    authHint: "Typed JSON AST template + custom headers",
    description: "Non-OpenAI proprietary REST or SSE API with dot-path response extraction.",
  },
];

export function getProviderPreset(provider: LLMProviderType): LLMProviderPreset {
  return (
    LLM_PROVIDER_PRESETS.find((item) => item.id === provider) ||
    LLM_PROVIDER_PRESETS[0]
  );
}

export function getProvidersForPurpose(
  purpose: LLMConnectionPurpose
): LLMProviderPreset[] {
  return LLM_PROVIDER_PRESETS.filter((item) => item.purposes.includes(purpose));
}

export function getProviderLabel(provider: LLMProviderType | string): string {
  const found = LLM_PROVIDER_PRESETS.find((item) => item.id === provider);
  return found ? found.label : provider;
}

const EXACT_PLACEHOLDER_RE = /^\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}$/;
const INLINE_PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

/**
 * Mirrors Python's typed JSON AST substitution so admins see exact native JSON types
 * (numbers stay numbers, messages stays an array) before saving a custom_http adapter.
 */
export function substituteTypedTemplateAst(
  node: unknown,
  variables: Record<string, unknown>
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => substituteTypedTemplateAst(item, variables));
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out[key] = substituteTypedTemplateAst(value, variables);
    }
    return out;
  }
  if (typeof node === "string") {
    const exact = EXACT_PLACEHOLDER_RE.exec(node);
    if (exact && Object.prototype.hasOwnProperty.call(variables, exact[1])) {
      return variables[exact[1]];
    }
    return node.replace(INLINE_PLACEHOLDER_RE, (full, name: string) => {
      if (!Object.prototype.hasOwnProperty.call(variables, name)) return full;
      const val = variables[name];
      if (val === null || val === undefined) return "";
      if (typeof val === "object") return JSON.stringify(val);
      return String(val);
    });
  }
  return node;
}

export function buildCustomHttpTemplatePreview(
  rawTemplateJson: string,
  sample: {
    modelId: string;
    temperature: number;
    maxTokens: number;
  }
): { ok: true; formatted: string } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawTemplateJson);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON syntax.",
    };
  }
  if (parsed === null || typeof parsed !== "object") {
    return {
      ok: false,
      error: "Body template must be a valid JSON object or array.",
    };
  }
  const rendered = substituteTypedTemplateAst(parsed, {
    model_id: sample.modelId || "proprietary-model-v1",
    system_prompt: "Answer using only the retrieved knowledge base excerpts.",
    user_query: "What is our SLA response time?",
    messages: [
      { role: "system", content: "Answer using only retrieved excerpts." },
      { role: "user", content: "What is our SLA response time?" },
    ],
    temperature: sample.temperature,
    max_tokens: sample.maxTokens,
    top_p: 1.0,
  });
  return {
    ok: true,
    formatted: JSON.stringify(rendered, null, 2),
  };
}
