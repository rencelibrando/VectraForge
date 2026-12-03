import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';

const router = express.Router();

const PLATFORM_API_KEY_ENV = Object.freeze({
  openai: 'PLATFORM_OPENAI_API_KEY',
  google_gemini: 'PLATFORM_GEMINI_API_KEY',
  cohere: 'PLATFORM_COHERE_API_KEY',
  voyage: 'PLATFORM_VOYAGE_API_KEY',
  jina: 'PLATFORM_JINA_API_KEY',
  mistral: 'PLATFORM_MISTRAL_API_KEY',
});

function isRemoteCodeAllowed() {
  return String(process.env.ALLOW_TRUST_REMOTE_CODE_MODELS || 'false').trim().toLowerCase() === 'true';
}

function isHfOfflineMode() {
  return (
    String(process.env.HF_HUB_OFFLINE || '0').trim() === '1' ||
    String(process.env.TRANSFORMERS_OFFLINE || '0').trim() === '1'
  );
}

function getHfHubCacheDir() {
  const explicit = (process.env.HUGGINGFACE_HUB_CACHE || '').trim();
  if (explicit) return explicit;
  const hfHome = (process.env.HF_HOME || '').trim();
  if (hfHome) return path.join(hfHome, 'hub');
  return path.join(os.homedir(), '.cache', 'huggingface', 'hub');
}

export function isLocalHfModelCached(modelName, cacheDir = getHfHubCacheDir()) {
  if (!modelName) return false;
  const folder = `models--${String(modelName).trim().replace(/\//g, '--')}`;
  const snapshotsDir = path.join(cacheDir, folder, 'snapshots');
  try {
    const entries = fs.readdirSync(snapshotsDir, { withFileTypes: true });
    return entries.some((entry) => entry.isDirectory());
  } catch {
    return false;
  }
}

function hasPlatformApiKey(provider) {
  const envName = PLATFORM_API_KEY_ENV[String(provider || '').toLowerCase()];
  if (!envName) return false;
  return Boolean((process.env[envName] || '').trim());
}

// ============================================================================
// GET /api/models/embeddings
// Merges seeded embedding_models catalog + workspace custom embedding connections
// ============================================================================
router.get(
  '/embeddings',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceId;
      const allowRemoteCode = isRemoteCodeAllowed();
      const offlineMode = isHfOfflineMode();

      const [catalogRes, connRes] = await Promise.all([
        dbPool.query(
          `SELECT
             id,
             provider,
             model_name,
             display_name,
             dimensions,
             max_tokens,
             deployment_type,
             languages,
             query_prefix,
             passage_prefix,
             supports_matryoshka,
             matryoshka_dims,
             requires_api_key,
             requires_remote_code,
             estimated_cost_per_1m_tokens,
             recommended_for,
             is_enabled,
             metadata
           FROM public.embedding_models
           WHERE is_enabled = TRUE
           ORDER BY
             CASE deployment_type
               WHEN 'local' THEN 1
               WHEN 'cloud_api' THEN 2
               ELSE 3
             END,
             display_name ASC`
        ),
        // Explicitly exclude encrypted_api_key (never expose ciphertext in any API response)
        dbPool.query(
          `SELECT
             id,
             name,
             purpose,
             provider,
             base_url,
             model_id,
             api_key_hint,
             embedding_dim,
             is_default,
             last_test_status
           FROM public.llm_connections
           WHERE workspace_id = $1::uuid
           ORDER BY is_default DESC, created_at ASC`,
          [workspaceId]
        ),
      ]);

      const workspaceConns = connRes.rows || [];
      const providerKeyMap = new Map();
      for (const conn of workspaceConns) {
        if (!conn.api_key_hint) continue;
        const existing = providerKeyMap.get(conn.provider);
        if (!existing || conn.purpose === 'embedding') {
          providerKeyMap.set(conn.provider, conn);
        }
      }

      const customEmbeddingConns = workspaceConns.filter((c) => c.purpose === 'embedding');

      const models = (catalogRes.rows || []).map((row) => {
        const deploymentType = row.deployment_type;
        let isReady = true;
        let readinessReason = null;
        let connectedKeyHint = null;
        let connectionId = null;

        if (deploymentType === 'local') {
          if (row.requires_remote_code && !allowRemoteCode) {
            isReady = false;
            readinessReason =
              'Requires ALLOW_TRUST_REMOTE_CODE_MODELS=true on the RAG engine.';
          } else if (offlineMode && !isLocalHfModelCached(row.model_name)) {
            isReady = false;
            readinessReason =
              'Offline mode enabled (HF_HUB_OFFLINE=1) and model is not pre-cached locally.';
          }
        } else if (deploymentType === 'cloud_api') {
          const wsConn = providerKeyMap.get(row.provider);
          if (wsConn) {
            isReady = true;
            connectedKeyHint = wsConn.api_key_hint;
            connectionId = wsConn.purpose === 'embedding' ? wsConn.id : null;
          } else if (hasPlatformApiKey(row.provider)) {
            isReady = true;
            connectedKeyHint = 'platform-managed';
          } else {
            isReady = false;
            readinessReason = `Add a ${row.provider} API key in Models & APIs to enable this model.`;
          }
        } else if (deploymentType === 'custom_api') {
          isReady = customEmbeddingConns.length > 0;
          if (!isReady) {
            readinessReason =
              'Configure a custom embedding connection in Models & APIs first.';
          }
        }

        return {
          id: row.id,
          provider: row.provider,
          model_name: row.model_name,
          display_name: row.display_name,
          dimensions: Number(row.dimensions),
          max_tokens: Number(row.max_tokens),
          deployment_type: deploymentType,
          languages: row.languages,
          query_prefix: row.query_prefix || '',
          passage_prefix: row.passage_prefix || '',
          supports_matryoshka: Boolean(row.supports_matryoshka),
          matryoshka_dims: Array.isArray(row.matryoshka_dims)
            ? row.matryoshka_dims.map(Number)
            : [],
          requires_api_key: Boolean(row.requires_api_key),
          requires_remote_code: Boolean(row.requires_remote_code),
          estimated_cost_per_1m_tokens: Number(row.estimated_cost_per_1m_tokens || 0),
          recommended_for: row.recommended_for || '',
          is_enabled: Boolean(row.is_enabled),
          is_ready: isReady,
          readiness_reason: readinessReason,
          connected_key_hint: connectedKeyHint,
          connection_id: connectionId,
          metadata: row.metadata || {},
        };
      });

      // Append workspace-configured custom embedding connections as direct selectable options
      for (const conn of customEmbeddingConns) {
        if (!conn.embedding_dim) continue;
        models.push({
          id: `custom/openai-compatible`,
          catalog_model_id: 'custom/openai-compatible',
          connection_id: conn.id,
          provider: conn.provider,
          model_name: conn.model_id,
          display_name: `${conn.name} (${conn.model_id})`,
          dimensions: Number(conn.embedding_dim),
          max_tokens: 8192,
          deployment_type: 'custom_api',
          languages: 'Any',
          query_prefix: '',
          passage_prefix: '',
          supports_matryoshka: false,
          matryoshka_dims: [],
          requires_api_key: false,
          requires_remote_code: false,
          estimated_cost_per_1m_tokens: 0,
          recommended_for: `Workspace custom endpoint (${conn.base_url || conn.provider})`,
          is_enabled: true,
          is_ready: conn.last_test_status !== 'error',
          readiness_reason:
            conn.last_test_status === 'error'
              ? 'Last connection probe failed; re-test in Models & APIs.'
              : null,
          connected_key_hint: conn.api_key_hint || null,
          metadata: {
            is_workspace_connection: true,
            last_test_status: conn.last_test_status,
          },
        });
      }

      return res.json({
        models,
        runtime: {
          embedding_device: (process.env.EMBEDDING_DEVICE || 'cpu').trim().toLowerCase(),
          allow_remote_code: allowRemoteCode,
          hf_hub_offline: offlineMode,
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
