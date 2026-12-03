/**
 * AES-256-GCM envelope encryption/decryption bound to workspace_id AAD.
 *
 * Ciphertext format:
 *   v1:<12-byte-nonce-b64>:<16-byte-tag-b64>:<ciphertext-b64>
 *
 * Interoperable byte-for-byte with service-rag-python/services/crypto.py.
 */

import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const DEFAULT_VERSION = 'v1';

function resolveKeyHex(version = DEFAULT_VERSION, keyOverrideHex = null) {
  if (keyOverrideHex) {
    return String(keyOverrideHex).trim();
  }
  const normalizedVersion = String(version || DEFAULT_VERSION).trim().toLowerCase();
  if (normalizedVersion === 'v1') {
    return (process.env.CREDENTIALS_ENCRYPTION_KEY || '').trim();
  }
  const envName = `CREDENTIALS_ENCRYPTION_KEY_${normalizedVersion.toUpperCase()}`;
  return (process.env[envName] || '').trim();
}

function decodeKeyBuffer(version = DEFAULT_VERSION, keyOverrideHex = null) {
  const hex = resolveKeyHex(version, keyOverrideHex);
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      `Encryption key for version '${version}' must be a 64-character hex string (32 bytes).`
    );
  }
  return Buffer.from(hex, 'hex');
}

function buildAad(workspaceId) {
  const normalized = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!normalized) {
    throw new Error('workspaceId is required as AES-256-GCM AAD.');
  }
  return Buffer.from(normalized, 'utf8');
}

/**
 * Encrypts a plaintext secret using AES-256-GCM bound to workspaceId AAD.
 *
 * @param {string} plaintext
 * @param {string} workspaceId
 * @param {{ version?: string, keyHex?: string }} [options]
 * @returns {string} Envelope formatted as "<version>:<nonce_b64>:<tag_b64>:<ciphertext_b64>"
 */
export function encryptSecret(plaintext, workspaceId, options = {}) {
  if (typeof plaintext !== 'string') {
    throw new Error('plaintext must be a string.');
  }
  const version = (options.version || DEFAULT_VERSION).trim().toLowerCase();
  if (!/^v\d+$/.test(version)) {
    throw new Error(`Invalid key version '${version}'. Expected format like 'v1'.`);
  }

  const key = decodeKeyBuffer(version, options.keyHex || null);
  const aad = buildAad(workspaceId);
  const nonce = crypto.randomBytes(NONCE_BYTES);

  const cipher = crypto.createCipheriv(ALGORITHM, key, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(aad);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    version,
    nonce.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStrictBase64(value, fieldName) {
  if (typeof value !== 'string' || !BASE64_RE.test(value)) {
    throw new Error(`Invalid base64 encoding for ${fieldName}.`);
  }
  return Buffer.from(value, 'base64');
}

/**
 * Decrypts a versioned AES-256-GCM envelope bound to workspaceId AAD.
 *
 * @param {string} envelope
 * @param {string} workspaceId
 * @param {{ keyHex?: string }} [options]
 * @returns {string}
 */
export function decryptSecret(envelope, workspaceId, options = {}) {
  if (typeof envelope !== 'string' || !envelope.trim()) {
    throw new Error('Encrypted payload must be a non-empty string.');
  }

  const parts = envelope.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted payload; expected version:nonce:tag:ciphertext.');
  }

  const [version, nonceB64, tagB64, ciphertextB64] = parts;
  if (!/^v\d+$/.test(version)) {
    throw new Error(`Unsupported key version '${version}'.`);
  }

  const key = decodeKeyBuffer(version, options.keyHex || null);
  const aad = buildAad(workspaceId);
  const nonce = decodeStrictBase64(nonceB64, 'nonce');
  const tag = decodeStrictBase64(tagB64, 'tag');
  const ciphertext = decodeStrictBase64(ciphertextB64, 'ciphertext');

  if (nonce.length !== NONCE_BYTES) {
    throw new Error(`Invalid nonce length: expected ${NONCE_BYTES} bytes, got ${nonce.length}.`);
  }
  if (tag.length !== AUTH_TAG_BYTES) {
    throw new Error(`Invalid auth tag length: expected ${AUTH_TAG_BYTES} bytes, got ${tag.length}.`);
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Generates a safe non-sensitive display hint for API keys (e.g., "sk-...4f9a").
 *
 * @param {string | null | undefined} apiKey
 * @returns {string | null}
 */
export function maskApiKey(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  const trimmed = apiKey.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '****';
  const prefix = trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}
