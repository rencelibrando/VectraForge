import path from 'path';

const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const INTERNAL_HOST_PATTERNS = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  'host.docker.internal',
  'vf-supabase-kong',
  'civilex-supabase-kong',
];

/**
 * Detects an image MIME type from magic bytes, blob type, or filename extension.
 * Prevents storage-api's generic application/octet-stream from triggering nosniff/ORB blocks.
 */
export function detectImageContentType(buffer, filename = '', blobType = '') {
  if (Buffer.isBuffer(buffer) && buffer.length >= 12) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return 'image/png';
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
      return 'image/gif';
    }
    if (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
  }

  const normalizedBlobType = String(blobType || '').toLowerCase().split(';')[0].trim();
  if (normalizedBlobType.startsWith('image/') && normalizedBlobType !== 'image/*') {
    return normalizedBlobType === 'image/jpg' ? 'image/jpeg' : normalizedBlobType;
  }

  const ext = path.extname(String(filename || '')).toLowerCase();
  return IMAGE_MIME_BY_EXT[ext] || 'image/png';
}

/**
 * Resolves a safe lowercase file extension for an uploaded avatar image.
 */
export function resolveAvatarExtension(originalName = '', mimeType = '') {
  const cleanMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (EXT_BY_MIME[cleanMime]) {
    return EXT_BY_MIME[cleanMime];
  }
  const ext = path.extname(String(originalName || '')).toLowerCase().replace('.', '');
  if (ext && IMAGE_MIME_BY_EXT[`.${ext}`]) {
    return ext;
  }
  return 'png';
}

/**
 * Returns true when a URL points to a local or internal Docker hostname.
 */
export function isInternalOrLocalUrl(rawUrl, internalSupabaseUrl = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const lower = rawUrl.trim().toLowerCase();
  if (INTERNAL_HOST_PATTERNS.some((host) => lower.includes(host))) {
    return true;
  }
  if (internalSupabaseUrl) {
    try {
      const targetHost = new URL(rawUrl).host.toLowerCase();
      const internalHost = new URL(internalSupabaseUrl).host.toLowerCase();
      if (targetHost === internalHost && !internalHost.includes('.')) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Rewrites local or internal Docker Supabase origins to the configured public Supabase URL.
 */
export function rewriteToPublicUrl(url, publicUrl, internalUrl = '') {
  if (!url) return url;
  const cleanPublic = String(publicUrl || '').replace(/\/+$/, '');
  if (!cleanPublic || isInternalOrLocalUrl(cleanPublic)) {
    return url;
  }

  let rewritten = url
    .replace(/https?:\/\/localhost:\d+/gi, cleanPublic)
    .replace(/https?:\/\/127\.0\.0\.1:\d+/gi, cleanPublic)
    .replace(/https?:\/\/vf-supabase-kong:\d+/gi, cleanPublic)
    .replace(/https?:\/\/civilex-supabase-kong:\d+/gi, cleanPublic);

  if (internalUrl) {
    try {
      const internalOrigin = new URL(internalUrl).origin;
      if (internalOrigin && isInternalOrLocalUrl(internalOrigin)) {
        rewritten = rewritten.split(internalOrigin).join(cleanPublic);
      }
    } catch {
      // Ignore malformed internalUrl
    }
  }

  return rewritten;
}

/**
 * Filters out folder placeholders and orders avatar objects with profile.avatar_url match first.
 */
export function pickAvatarCandidates(files, profileAvatarUrl = '') {
  if (!Array.isArray(files) || files.length === 0) return [];
  const validFiles = files.filter(
    (f) => f && f.name && f.name !== '.emptyFolderPlaceholder' && f.id !== null
  );
  if (validFiles.length <= 1 || !profileAvatarUrl) {
    return validFiles;
  }

  const cleanUrl = String(profileAvatarUrl).split('?')[0].split('#')[0];
  const expectedName = path.basename(cleanUrl);
  if (!expectedName || !expectedName.startsWith('avatar.')) {
    return validFiles;
  }

  const preferred = validFiles.filter((f) => f.name === expectedName);
  const others = validFiles.filter((f) => f.name !== expectedName);
  return [...preferred, ...others];
}

/**
 * Returns true only for external OAuth-style HTTP(S) avatar URLs safe to redirect to.
 */
export function isSafeExternalRedirectUrl(url, internalSupabaseUrl = '') {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (isInternalOrLocalUrl(trimmed, internalSupabaseUrl)) return false;
  if (trimmed.includes('/storage/v1/object/public/avatars/')) return false;
  return true;
}
