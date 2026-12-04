/**
 * Centralized VectraForge Frontend API Client
 *
 * Automatically resolves gateway URLs via `apiUrl()`, attaches Supabase Bearer
 * authentication (`Authorization`), injects the active tenant header (`x-workspace-id`),
 * and normalizes backend `{ error, code }` responses into typed `ApiError` instances.
 */

import { apiUrl } from "@/lib/config";
import { supabase } from "@/lib/supabase";
import { AUTH_STORAGE_KEYS } from "@/lib/auth-storage";
import type { ApiErrorPayload } from "@/types/rag-contracts";

let activeWorkspaceIdMemory: string | null = null;
let activeAccessTokenMemory: string | null = null;
let activeUserIdMemory: string | undefined;

/**
 * Syncs the current Supabase access token from AuthProvider into memory so API
 * calls skip redundant `supabase.auth.getSession()` lookups on every request.
 */
export function setActiveAccessToken(
  token: string | null,
  userId?: string | null
): void {
  activeAccessTokenMemory = token && token.trim() ? token.trim() : null;
  activeUserIdMemory = userId && userId.trim() ? userId.trim() : undefined;
}

export function getActiveAccessToken(): string | null {
  return activeAccessTokenMemory;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, status: number, code = "API_ERROR", details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Sets the active workspace ID in memory (and optionally persists it namespaced by userId).
 */
export function setActiveWorkspaceId(workspaceId: string | null, userId?: string): void {
  activeWorkspaceIdMemory = workspaceId ? workspaceId.trim() : null;
  if (typeof window === "undefined" || !userId) return;
  const key = `${AUTH_STORAGE_KEYS.ACTIVE_WORKSPACE}_${userId}`;
  try {
    if (activeWorkspaceIdMemory) {
      localStorage.setItem(key, activeWorkspaceIdMemory);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Reads the active workspace ID from memory or user-namespaced localStorage.
 */
export function getActiveWorkspaceId(userId?: string): string | null {
  if (activeWorkspaceIdMemory) {
    return activeWorkspaceIdMemory;
  }
  if (typeof window === "undefined" || !userId) {
    return null;
  }
  try {
    const stored = localStorage.getItem(`${AUTH_STORAGE_KEYS.ACTIVE_WORKSPACE}_${userId}`);
    return stored && stored.trim() ? stored.trim() : null;
  } catch {
    return null;
  }
}

export interface ApiFetchOptions extends Omit<RequestInit, "body"> {
  /** JSON-serializable body (automatically sets Content-Type: application/json). */
  json?: unknown;
  /** Raw RequestInit body (e.g., FormData, Blob, string). */
  body?: BodyInit | null;
  /** Explicit Bearer token override (defaults to active Supabase session access_token). */
  token?: string | null;
  /** Explicit workspace ID override (defaults to active workspace ID). */
  workspaceId?: string | null;
  /** Skip attaching Authorization header. */
  skipAuth?: boolean;
  /** Skip attaching x-workspace-id header. */
  skipWorkspace?: boolean;
}

async function buildRequestHeaders(options: ApiFetchOptions): Promise<Headers> {
  const headers = new Headers(options.headers);

  let sessionToken = options.token ?? activeAccessTokenMemory;
  let sessionUserId: string | undefined = activeUserIdMemory;

  if (!options.skipAuth) {
    if (!sessionToken) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      sessionToken = session?.access_token ?? null;
      sessionUserId = session?.user?.id;
      if (sessionToken) {
        activeAccessTokenMemory = sessionToken;
        activeUserIdMemory = sessionUserId;
      }
    }
    if (sessionToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${sessionToken}`);
    }
  }

  if (!options.skipWorkspace && !headers.has("x-workspace-id")) {
    const resolvedWorkspaceId =
      options.workspaceId !== undefined
        ? options.workspaceId
        : getActiveWorkspaceId(sessionUserId);
    if (resolvedWorkspaceId) {
      headers.set("x-workspace-id", resolvedWorkspaceId);
    }
  }

  if (options.json !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return headers;
}

async function parseApiError(response: Response): Promise<ApiError> {
  const fallbackMessage = `Request failed with status ${response.status}`;
  try {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as Partial<ApiErrorPayload>;
      const message = data?.error || data?.message || fallbackMessage;
      const code = data?.code || `HTTP_${response.status}`;
      return new ApiError(message, response.status, code, data?.details);
    }
    const text = (await response.text()).trim();
    return new ApiError(text || fallbackMessage, response.status, `HTTP_${response.status}`);
  } catch {
    return new ApiError(fallbackMessage, response.status, `HTTP_${response.status}`);
  }
}

/**
 * Performs an authenticated fetch and returns the raw `Response` (for SSE streams or file downloads).
 * Throws `ApiError` on non-2xx responses.
 */
export async function apiFetchRaw(
  path: string,
  options: ApiFetchOptions = {}
): Promise<Response> {
  const { json, body } = options;
  const rest: RequestInit = { ...options };
  delete (rest as Partial<ApiFetchOptions>).json;
  delete (rest as Partial<ApiFetchOptions>).token;
  delete (rest as Partial<ApiFetchOptions>).workspaceId;
  delete (rest as Partial<ApiFetchOptions>).skipAuth;
  delete (rest as Partial<ApiFetchOptions>).skipWorkspace;

  const headers = await buildRequestHeaders(options);
  const resolvedUrl = path.startsWith("http://") || path.startsWith("https://") ? path : apiUrl(path);
  const requestBody = json !== undefined ? JSON.stringify(json) : body;

  const response = await fetch(resolvedUrl, {
    cache: "no-store",
    ...rest,
    headers,
    body: requestBody,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return response;
}

/**
 * Performs an authenticated JSON API call and returns the typed response payload.
 * Throws `ApiError` on non-2xx responses.
 */
export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const response = await apiFetchRaw(path, options);

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as T;
  }

  return (await response.text()) as unknown as T;
}
