/**
 * Extensible Factory / Registry mapping backup provider keys to BaseBackupStorageProvider classes.
 */

import { GcsBackupProvider } from './gcsProvider.js';
import {
  AwsS3Provider,
  BackblazeB2Provider,
  CloudflareR2Provider,
  CustomS3Provider,
} from './s3CompatibleProvider.js';

export const BACKUP_PROVIDERS_CATALOG = Object.freeze([
  {
    id: 'cloudflare_r2',
    name: 'Cloudflare R2',
    description: 'Zero-egress S3-compatible object storage on Cloudflare.',
    requires_endpoint: true,
    default_region: 'auto',
    credential_fields: ['account_id', 'access_key_id', 'secret_access_key'],
  },
  {
    id: 'aws_s3',
    name: 'Amazon S3',
    description: 'Native AWS Simple Storage Service with IAM access keys.',
    requires_endpoint: false,
    default_region: 'us-east-1',
    credential_fields: ['access_key_id', 'secret_access_key'],
  },
  {
    id: 'gcs',
    name: 'Google Cloud Storage',
    description: 'Native GCS buckets authenticated via Service Account JSON.',
    requires_endpoint: false,
    default_region: 'auto',
    credential_fields: ['service_account_json'],
  },
  {
    id: 'backblaze_b2',
    name: 'Backblaze B2',
    description: 'Low-cost S3-compatible object storage on Backblaze B2.',
    requires_endpoint: true,
    default_region: 'us-west-004',
    credential_fields: ['access_key_id', 'secret_access_key'],
  },
  {
    id: 'custom_s3',
    name: 'Custom S3-Compatible',
    description: 'MinIO, Wasabi, DigitalOcean Spaces, or any S3-compatible endpoint.',
    requires_endpoint: true,
    default_region: 'us-east-1',
    credential_fields: ['access_key_id', 'secret_access_key'],
  },
]);

export class BackupProviderRegistry {
  constructor() {
    this._providers = new Map();
  }

  register(providerClass) {
    const key = String(providerClass?.providerName || '').trim().toLowerCase();
    if (!key) {
      throw new Error('Backup provider class must define a static providerName.');
    }
    this._providers.set(key, providerClass);
  }

  getClass(providerName) {
    const key = String(providerName || '').trim().toLowerCase();
    const cls = this._providers.get(key);
    if (!cls) {
      const err = new Error(
        `Unsupported backup provider '${key}'. Supported: ${this.listProviders().join(', ')}.`
      );
      err.status = 400;
      err.code = 'UNSUPPORTED_BACKUP_PROVIDER';
      throw err;
    }
    return cls;
  }

  create(targetConfig, credentials, options = {}) {
    const ProviderClass = this.getClass(targetConfig.provider);
    return new ProviderClass(targetConfig, credentials, options);
  }

  listProviders() {
    return [...this._providers.keys()].sort();
  }
}

export function buildDefaultBackupProviderRegistry() {
  const registry = new BackupProviderRegistry();
  registry.register(CloudflareR2Provider);
  registry.register(AwsS3Provider);
  registry.register(GcsBackupProvider);
  registry.register(BackblazeB2Provider);
  registry.register(CustomS3Provider);
  return registry;
}

export const defaultBackupProviderRegistry = buildDefaultBackupProviderRegistry();
