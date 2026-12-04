/**
 * Google Cloud Storage backup provider behind BaseBackupStorageProvider.
 */

import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Storage } from '@google-cloud/storage';
import { maskApiKey } from '../../../utils/crypto.js';
import {
  BaseBackupStorageProvider,
  SNAPSHOT_ID_REGEX,
  groupObjectsIntoSnapshots,
  normalizePathPrefix,
} from './baseProvider.js';

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function parseServiceAccountCredentials(credentials) {
  let raw = credentials?.service_account_json;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw badRequest(
        'Google Cloud Storage requires service_account_json.',
        'MISSING_CREDENTIALS'
      );
    }
    try {
      raw = JSON.parse(trimmed);
    } catch {
      throw badRequest('service_account_json must be valid JSON.', 'INVALID_SERVICE_ACCOUNT');
    }
  }

  const obj = raw && typeof raw === 'object' ? raw : credentials;
  const projectId =
    typeof obj?.project_id === 'string' && obj.project_id.trim()
      ? obj.project_id.trim()
      : typeof credentials?.project_id === 'string'
        ? credentials.project_id.trim()
        : '';
  const clientEmail = typeof obj?.client_email === 'string' ? obj.client_email.trim() : '';
  const privateKey = typeof obj?.private_key === 'string' ? obj.private_key.trim() : '';

  if (!projectId || !clientEmail || !privateKey) {
    throw badRequest(
      'GCS Service Account JSON must include project_id, client_email, and private_key.',
      'INVALID_SERVICE_ACCOUNT'
    );
  }
  return { projectId, clientEmail, privateKey };
}

export class GcsBackupProvider extends BaseBackupStorageProvider {
  static providerName = 'gcs';

  constructor(targetConfig, credentials, options = {}) {
    super(targetConfig, credentials);
    const parsed = parseServiceAccountCredentials(credentials);
    this._storage =
      options.gcsStorage ||
      new Storage({
        projectId: parsed.projectId,
        credentials: {
          client_email: parsed.clientEmail,
          private_key: parsed.privateKey,
        },
      });
    this._bucket = this._storage.bucket(targetConfig.bucket);
  }

  static async validateAndNormalize(targetConfig, credentials) {
    const { projectId, clientEmail } = parseServiceAccountCredentials(credentials);
    const maskedEmail = clientEmail.includes('@')
      ? `${clientEmail.slice(0, 6)}...@${clientEmail.split('@')[1]}`
      : maskApiKey(clientEmail) || '****';
    return {
      endpointUrl: null,
      region: (targetConfig.region || 'auto').trim() || 'auto',
      forcePathStyle: false,
      credentialsHint: `GCS ${projectId} (${maskedEmail})`,
    };
  }

  async testConnection() {
    const started = performance.now();
    const [exists] = await this._bucket.exists();
    if (!exists) {
      throw new Error(`GCS bucket '${this.target.bucket}' does not exist or is not accessible.`);
    }
    const latencyMs = Math.round(performance.now() - started);
    return {
      ok: true,
      latency_ms: latencyMs,
      message: `Verified GCS bucket '${this.target.bucket}' access in ${latencyMs}ms.`,
    };
  }

  async uploadFile(remoteKey, localFilePath, contentType = 'application/octet-stream') {
    const stat = await fs.promises.stat(localFilePath);
    await this._bucket.upload(localFilePath, {
      destination: remoteKey,
      metadata: { contentType },
      resumable: stat.size > 5 * 1024 * 1024,
    });
    return { key: remoteKey, size_bytes: stat.size };
  }

  async listSnapshots(pathPrefix) {
    const prefix = `${normalizePathPrefix(pathPrefix)}/`;
    const [files] = await this._bucket.getFiles({ prefix });
    const objects = files.map((file) => ({
      key: file.name,
      size: Number(file.metadata?.size || 0),
      lastModified: file.metadata?.updated || file.metadata?.timeCreated || null,
    }));
    return groupObjectsIntoSnapshots(pathPrefix, objects);
  }

  async deleteSnapshot(pathPrefix, snapshotId) {
    if (!SNAPSHOT_ID_REGEX.test(String(snapshotId || ''))) {
      throw badRequest('Invalid snapshot ID format. Expected YYYYMMDD_HHMMSS.');
    }
    const prefix = `${normalizePathPrefix(pathPrefix)}/${snapshotId}/`;
    const [files] = await this._bucket.getFiles({ prefix });
    if (files.length === 0) {
      return { deleted_count: 0 };
    }
    await Promise.all(files.map((f) => f.delete({ ignoreNotFound: true })));
    return { deleted_count: files.length };
  }
}
