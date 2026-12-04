/**
 * Abstract Hexagonal port for multi-cloud database & storage backup providers.
 *
 * Every provider adapter (Cloudflare R2, Amazon S3, Google Cloud Storage,
 * Backblaze B2, Custom S3-Compatible) implements this contract.
 */

export const SNAPSHOT_ID_REGEX = /^\d{8}_\d{6}$/;

/**
 * Normalize a configured path prefix into a clean forward-slash segment without leading/trailing slashes.
 *
 * @param {string | null | undefined} prefix
 * @returns {string}
 */
export function normalizePathPrefix(prefix) {
  const cleaned = String(prefix || 'vectraforge-backups')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.\.+/g, '');
  return cleaned || 'vectraforge-backups';
}

/**
 * Group flat object listings under `<pathPrefix>/<YYYYMMDD_HHMMSS>/<file>` into snapshot records.
 *
 * @param {string} pathPrefix
 * @param {Array<{ key: string, size: number, lastModified?: string | Date | null }>} objects
 */
export function groupObjectsIntoSnapshots(pathPrefix, objects) {
  const normalizedPrefix = normalizePathPrefix(pathPrefix);
  const expectedStart = `${normalizedPrefix}/`;
  const byId = new Map();

  for (const obj of objects) {
    const key = String(obj.key || '');
    if (!key.startsWith(expectedStart)) continue;
    const remainder = key.slice(expectedStart.length);
    const slashIdx = remainder.indexOf('/');
    if (slashIdx <= 0) continue;
    const snapshotId = remainder.slice(0, slashIdx);
    const filename = remainder.slice(slashIdx + 1);
    if (!SNAPSHOT_ID_REGEX.test(snapshotId) || !filename) continue;

    let entry = byId.get(snapshotId);
    if (!entry) {
      entry = {
        snapshot_id: snapshotId,
        prefix: `${expectedStart}${snapshotId}/`,
        created_at: obj.lastModified ? new Date(obj.lastModified).toISOString() : null,
        file_count: 0,
        total_bytes: 0,
        files: [],
      };
      byId.set(snapshotId, entry);
    }

    const size = Math.max(0, Number(obj.size) || 0);
    entry.file_count += 1;
    entry.total_bytes += size;
    entry.files.push({ key, name: filename, size_bytes: size });
    if (obj.lastModified) {
      const iso = new Date(obj.lastModified).toISOString();
      if (!entry.created_at || iso > entry.created_at) {
        entry.created_at = iso;
      }
    }
  }

  return [...byId.values()].sort((a, b) => b.snapshot_id.localeCompare(a.snapshot_id));
}

export class BaseBackupStorageProvider {
  /** @type {string} */
  static providerName = '';

  constructor(targetConfig, credentials) {
    this.target = targetConfig;
    this.credentials = credentials;
  }

  /**
   * Validate target config and raw credentials before encrypting/saving.
   * Returns normalized `{ endpointUrl, region, forcePathStyle, credentialsHint }`.
   *
   * @param {Record<string, any>} _targetConfig
   * @param {Record<string, any>} _credentials
   * @returns {Promise<{ endpointUrl: string | null, region: string, forcePathStyle: boolean, credentialsHint: string }>}
   */
  static async validateAndNormalize(_targetConfig, _credentials) {
    throw new Error('validateAndNormalize() must be implemented by concrete backup provider.');
  }

  /** @returns {Promise<{ ok: boolean, latency_ms: number, message: string }>} */
  async testConnection() {
    throw new Error('testConnection() must be implemented by concrete backup provider.');
  }

  /**
   * Stream a local file up to remote object storage.
   *
   * @param {string} _remoteKey
   * @param {string} _localFilePath
   * @param {string} _contentType
   * @returns {Promise<{ key: string, size_bytes: number }>}
   */
  async uploadFile(_remoteKey, _localFilePath, _contentType) {
    throw new Error('uploadFile() must be implemented by concrete backup provider.');
  }

  /**
   * List timestamped snapshot directories under `pathPrefix`, newest first.
   *
   * @param {string} _pathPrefix
   */
  async listSnapshots(_pathPrefix) {
    throw new Error('listSnapshots() must be implemented by concrete backup provider.');
  }

  /**
   * Delete every object under `<pathPrefix>/<snapshotId>/`.
   *
   * @param {string} _pathPrefix
   * @param {string} _snapshotId
   * @returns {Promise<{ deleted_count: number }>}
   */
  async deleteSnapshot(_pathPrefix, _snapshotId) {
    throw new Error('deleteSnapshot() must be implemented by concrete backup provider.');
  }
}
