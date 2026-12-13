import type {
  DiscoveredModelInfo,
  LLMConnectionPurpose,
  LLMProviderType,
} from "../types/rag-contracts";

const PROVIDERS_WITHOUT_DISCOVERY = new Set<LLMProviderType>([
  "azure_openai",
  "custom_http",
]);

const PLACEHOLDER_HOST_RE = /(?:^|\.)example\.com$|^your-resource\.openai\.azure\.com$/i;

export function supportsModelDiscovery(provider: LLMProviderType): boolean {
  return !PROVIDERS_WITHOUT_DISCOVERY.has(provider);
}

export function isPlaceholderBaseUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return PLACEHOLDER_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function shouldAutoDiscoverModels(params: {
  provider: LLMProviderType;
  purpose: LLMConnectionPurpose;
  requiresApiKey: boolean;
  isLocalProvider: boolean;
  isEditing?: boolean;
  apiKey: string;
  baseUrl: string;
  hasSavedKey: boolean;
  clearApiKey: boolean;
}): boolean {
  const {
    provider,
    requiresApiKey,
    isLocalProvider,
    isEditing = false,
    apiKey,
    baseUrl,
    hasSavedKey,
    clearApiKey,
  } = params;
  if (!supportsModelDiscovery(provider)) return false;
  if (isPlaceholderBaseUrl(baseUrl)) return false;

  const trimmedKey = apiKey.trim();

  if (requiresApiKey) {
    if (trimmedKey.length >= 8) return true;
    if (trimmedKey.length > 0) return false;
    return (isEditing || hasSavedKey) && !clearApiKey;
  }

  if (isLocalProvider) {
    return true;
  }

  return Boolean(baseUrl.trim());
}

export function formatContextWindowShort(tokens: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = (tokens / 1_000_000).toFixed(1).replace(/\.0$/, "");
    return `${m}M ctx`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k ctx`;
  }
  return `${tokens} ctx`;
}

export function filterAndCapDiscoveredModels(
  models: DiscoveredModelInfo[],
  query: string,
  limit = 120
): {
  visible: DiscoveredModelInfo[];
  totalMatched: number;
  truncated: boolean;
} {
  const q = query.trim().toLowerCase();
  const matched = q
    ? models.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          (m.display_name || "").toLowerCase().includes(q) ||
          (m.owned_by || "").toLowerCase().includes(q)
      )
    : models;

  return {
    visible: matched.slice(0, limit),
    totalMatched: matched.length,
    truncated: matched.length > limit,
  };
}

export function pickAutoSelectedModel(params: {
  currentModelId: string;
  discoveredModels: DiscoveredModelInfo[];
  presetExampleModel: string;
  isEditing: boolean;
  modelTouched: boolean;
}): DiscoveredModelInfo | null {
  const {
    currentModelId,
    discoveredModels,
    presetExampleModel,
    isEditing,
    modelTouched,
  } = params;

  if (discoveredModels.length === 0) return null;
  const trimmedCurrent = currentModelId.trim();
  const exactMatch = discoveredModels.find((m) => m.id === trimmedCurrent);
  if (exactMatch) {
    return exactMatch;
  }
  if (isEditing || modelTouched) {
    return null;
  }
  if (!trimmedCurrent || trimmedCurrent === presetExampleModel) {
    return discoveredModels[0];
  }
  return null;
}
