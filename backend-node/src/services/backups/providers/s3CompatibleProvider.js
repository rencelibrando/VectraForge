/**
 * S3-compatible backup providers behind BaseBackupStorageProvider:
 * - Cloudflare R2 (cloudflare_r2)
 * - Amazon S3 (aws_s3)
 * - Backblaze B2 (backblaze_b2)
 * - Custom S3-Compatible: MinIO, Wasabi, DigitalOcean Spaces (custom_s3)
 */

import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  DeleteObjectsCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { maskApiKey } from '../../../utils/crypto.js';
import { validateBackupEndpointUrl } from '../ssrfGuard.js';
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

function validateS3Credentials(credentials) {
  const accessKeyId =
    typeof credentials?.access_key_id === 'string' ? credentials.access_key_id.trim() : '';
  const secretAccessKey =
    typeof credentials?.secret_access_key === 'string' ? credentials.secret_access_key.trim() : '';
  if (!accessKeyId || !secretAccessKey) {
    throw badRequest(
      'S3-compatible providers require both access_key_id and secret_access_key.',
      'MISSING_CREDENTIALS'
    );
  }
  return { accessKeyId, secretAccessKey };
}

export class S3CompatibleBackupProvider extends BaseBackupStorageProvider {
  constructor(targetConfig, credentials, options = {}) {
    super(targetConfig, credentials);
    this._client =
      options.s3Client ||
      new S3Client({
        region: targetConfig.region || 'us-east-1',
        ...(targetConfig.endpoint_url ? { endpoint: targetConfig.endpoint_url } : {}),
        forcePathStyle: Boolean(targetConfig.force_path_style),
        credentials: {
          accessKeyId: String(credentials.access_key_id || ''),
          secretAccessKey: String(credentials.secret_access_key || ''),
        },
        maxAttempts: 3,
      });
  }

  async testConnection() {
    const started = performance.now();
    await this._client.send(
      new HeadBucketCommand({
        Bucket: this.target.bucket,
      })
    );
    const latencyMs = Math.round(performance.now() - started);
    return {
      ok: true,
      latency_ms: latencyMs,
      message: `Verified bucket '${this.target.bucket}' access in ${latencyMs}ms.`,
    };
  }

  async uploadFile(remoteKey, localFilePath, contentType = 'application/octet-stream') {
    const stat = await fs.promises.stat(localFilePath);
    const bodyStream = fs.createReadStream(localFilePath);
    try {
      await this._client.send(
        new PutObjectCommand({
          Bucket: this.target.bucket,
          Key: remoteKey,
          Body: bodyStream,
          ContentType: contentType,
          ContentLength: stat.size,
        })
      );
      return { key: remoteKey, size_bytes: stat.size };
    } finally {
      bodyStream.destroy();
    }
  }

  async listSnapshots(pathPrefix) {
    const prefix = `${normalizePathPrefix(pathPrefix)}/`;
    const objects = [];
    let continuationToken;

    do {
      const resp = await this._client.send(
        new ListObjectsV2Command({
          Bucket: this.target.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      for (const item of resp.Contents || []) {
        if (item?.Key) {
          objects.push({
            key: item.Key,
            size: Number(item.Size || 0),
            lastModified: item.LastModified || null,
          });
        }
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
    } while (continuationToken);

    return groupObjectsIntoSnapshots(pathPrefix, objects);
  }

  async deleteSnapshot(pathPrefix, snapshotId) {
    if (!SNAPSHOT_ID_REGEX.test(String(snapshotId || ''))) {
      throw badRequest('Invalid snapshot ID format. Expected YYYYMMDD_HHMMSS.');
    }
    const prefix = `${normalizePathPrefix(pathPrefix)}/${snapshotId}/`;
    const keys = [];
    let continuationToken;

    do {
      const resp = await this._client.send(
        new ListObjectsV2Command({
          Bucket: this.target.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      for (const item of resp.Contents || []) {
        if (item?.Key) keys.push({ Key: item.Key });
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
    } while (continuationToken);

    if (keys.length === 0) {
      return { deleted_count: 0 };
    }

    let deletedCount = 0;
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      await this._client.send(
        new DeleteObjectsCommand({
          Bucket: this.target.bucket,
          Delete: { Objects: batch, Quiet: true },
        })
      );
      deletedCount += batch.length;
    }
    return { deleted_count: deletedCount };
  }
}

export class CloudflareR2Provider extends S3CompatibleBackupProvider {
  static providerName = 'cloudflare_r2';

  static async validateAndNormalize(targetConfig, credentials, options = {}) {
    const { accessKeyId } = validateS3Credentials(credentials);
    let rawEndpoint = typeof targetConfig.endpoint_url === 'string' ? targetConfig.endpoint_url.trim() : '';
    const accountId =
      typeof credentials?.account_id === 'string' ? credentials.account_id.trim() : '';

    if (!rawEndpoint && accountId) {
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId)) {
        throw badRequest('Cloudflare R2 account_id contains invalid characters.');
      }
      rawEndpoint = `https://${accountId}.r2.cloudflarestorage.com`;
    }
    if (!rawEndpoint) {
      throw badRequest(
        'Cloudflare R2 requires either endpoint_url or account_id.',
        'MISSING_ENDPOINT_URL'
      );
    }

    const endpointUrl = await validateBackupEndpointUrl(rawEndpoint, options);
    return {
      endpointUrl,
      region: (targetConfig.region || 'auto').trim() || 'auto',
      forcePathStyle: true,
      credentialsHint: `R2 key ${maskApiKey(accessKeyId) || '****'}`,
    };
  }
}

export class AwsS3Provider extends S3CompatibleBackupProvider {
  static providerName = 'aws_s3';

  static async validateAndNormalize(targetConfig, credentials, options = {}) {
    const { accessKeyId } = validateS3Credentials(credentials);
    const region = typeof targetConfig.region === 'string' ? targetConfig.region.trim() : '';
    if (!region || !/^[a-z0-9-]{2,32}$/i.test(region)) {
      throw badRequest('Amazon S3 requires a valid AWS region (for example us-east-1).');
    }
    let endpointUrl = null;
    if (typeof targetConfig.endpoint_url === 'string' && targetConfig.endpoint_url.trim()) {
      endpointUrl = await validateBackupEndpointUrl(targetConfig.endpoint_url, options);
    }
    return {
      endpointUrl,
      region,
      forcePathStyle: Boolean(targetConfig.force_path_style),
      credentialsHint: `AWS key ${maskApiKey(accessKeyId) || '****'}`,
    };
  }
}

export class BackblazeB2Provider extends S3CompatibleBackupProvider {
  static providerName = 'backblaze_b2';

  static async validateAndNormalize(targetConfig, credentials, options = {}) {
    const { accessKeyId } = validateS3Credentials(credentials);
    const region = typeof targetConfig.region === 'string' ? targetConfig.region.trim() : '';
    let rawEndpoint = typeof targetConfig.endpoint_url === 'string' ? targetConfig.endpoint_url.trim() : '';
    if (!rawEndpoint && region) {
      if (!/^[a-z0-9-]{2,32}$/i.test(region)) {
        throw badRequest('Backblaze B2 region is invalid (for example us-west-004).');
      }
      rawEndpoint = `https://s3.${region}.backblazeb2.com`;
    }
    if (!rawEndpoint) {
      throw badRequest(
        'Backblaze B2 requires either endpoint_url or region (for example us-west-004).',
        'MISSING_ENDPOINT_URL'
      );
    }
    const endpointUrl = await validateBackupEndpointUrl(rawEndpoint, options);
    return {
      endpointUrl,
      region: region || 'us-west-004',
      forcePathStyle: true,
      credentialsHint: `B2 key ${maskApiKey(accessKeyId) || '****'}`,
    };
  }
}

export class CustomS3Provider extends S3CompatibleBackupProvider {
  static providerName = 'custom_s3';

  static async validateAndNormalize(targetConfig, credentials, options = {}) {
    const { accessKeyId } = validateS3Credentials(credentials);
    const endpointUrl = await validateBackupEndpointUrl(targetConfig.endpoint_url, options);
    const region = (targetConfig.region || 'us-east-1').trim() || 'us-east-1';
    return {
      endpointUrl,
      region,
      forcePathStyle:
        targetConfig.force_path_style !== undefined ? Boolean(targetConfig.force_path_style) : true,
      credentialsHint: `S3 key ${maskApiKey(accessKeyId) || '****'}`,
    };
  }
}
