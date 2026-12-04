/**
 * SSRF validation for user-configured multi-cloud backup endpoint URLs.
 *
 * Blocks loopback, RFC1918 private, link-local/cloud metadata (169.254.169.254),
 * CGNAT, IPv6 unique-local/link-local, and IPv6-mapped IPv4 addresses unless
 * explicitly overridden via ALLOW_PRIVATE_BACKUP_URLS=true in local dev.
 */

import dns from 'node:dns/promises';
import net from 'node:net';

function parseIpv4Octets(ip) {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return parts;
}

function isBlockedIpv4(ip) {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b] = octets;

  // 0.0.0.0/8 (unspecified), 10.0.0.0/8 (RFC1918), 127.0.0.0/8 (loopback)
  if (a === 0 || a === 10 || a === 127) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 224.0.0.0/4+ (multicast / reserved)
  if (a >= 224) return true;
  return false;
}

/**
 * Return true if an IPv4 or IPv6 address points to a restricted internal/private range.
 *
 * @param {string} rawIp
 * @returns {boolean}
 */
export function isPrivateOrRestrictedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isBlockedIpv4(ip);
  }
  if (ipVersion === 6) {
    if (ip === '::' || ip === '::1') return true;
    // Unwrap IPv6-mapped IPv4 (::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const tail = ip.slice('::ffff:'.length);
      if (net.isIP(tail) === 4) {
        return isBlockedIpv4(tail);
      }
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isInteger(hi) && Number.isInteger(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isBlockedIpv4(ipv4);
        }
      }
      return true;
    }
    // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast
    if (
      ip.startsWith('fc') ||
      ip.startsWith('fd') ||
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb') ||
      ip.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Validate a custom backup storage endpoint URL against SSRF and scheme rules.
 *
 * @param {string} rawUrl
 * @param {{ allowPrivate?: boolean, lookupFn?: (host: string) => Promise<Array<{ address: string }>> }} [options]
 * @returns {Promise<string>} Normalized origin/base URL
 */
export async function validateBackupEndpointUrl(rawUrl, options = {}) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    const err = new Error('endpoint_url is required.');
    err.status = 400;
    err.code = 'INVALID_ENDPOINT_URL';
    throw err;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    const err = new Error('endpoint_url must be a valid HTTP or HTTPS URL.');
    err.status = 400;
    err.code = 'INVALID_ENDPOINT_URL';
    throw err;
  }

  const allowPrivate =
    options.allowPrivate !== undefined
      ? Boolean(options.allowPrivate)
      : String(process.env.ALLOW_PRIVATE_BACKUP_URLS || 'false').toLowerCase() === 'true';

  const isProd = process.env.NODE_ENV === 'production';
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const err = new Error('Only http:// and https:// endpoint URLs are supported.');
    err.status = 400;
    err.code = 'SSRF_BLOCKED';
    throw err;
  }
  if (isProd && !allowPrivate && parsed.protocol !== 'https:') {
    const err = new Error('Backup endpoint_url must use https:// in production.');
    err.status = 400;
    err.code = 'SSRF_HTTPS_REQUIRED';
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error('Backup endpoint_url must not embed credentials in the URL.');
    err.status = 400;
    err.code = 'INVALID_ENDPOINT_URL';
    throw err;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    const err = new Error('endpoint_url is missing a hostname.');
    err.status = 400;
    err.code = 'INVALID_ENDPOINT_URL';
    throw err;
  }

  if (!allowPrivate) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host === 'metadata.google.internal'
    ) {
      const err = new Error(`Blocked restricted backup endpoint host '${host}' (SSRF policy).`);
      err.status = 400;
      err.code = 'SSRF_BLOCKED';
      throw err;
    }

    if (net.isIP(host)) {
      if (isPrivateOrRestrictedIp(host)) {
        const err = new Error(
          `Blocked private or link-local IP address '${host}' in backup endpoint_url (SSRF policy).`
        );
        err.status = 400;
        err.code = 'SSRF_BLOCKED';
        throw err;
      }
    } else {
      const lookup = options.lookupFn || ((h) => dns.lookup(h, { all: true }));
      let resolved;
      try {
        resolved = await lookup(host);
      } catch {
        const err = new Error(`Could not resolve backup endpoint hostname '${host}'.`);
        err.status = 400;
        err.code = 'ENDPOINT_DNS_FAILED';
        throw err;
      }
      if (!Array.isArray(resolved) || resolved.length === 0) {
        const err = new Error(`Hostname '${host}' did not resolve to any IP address.`);
        err.status = 400;
        err.code = 'ENDPOINT_DNS_FAILED';
        throw err;
      }
      for (const entry of resolved) {
        if (isPrivateOrRestrictedIp(entry.address)) {
          const err = new Error(
            `Backup endpoint '${host}' resolved to restricted IP '${entry.address}' (SSRF policy).`
          );
          err.status = 400;
          err.code = 'SSRF_BLOCKED';
          throw err;
        }
      }
    }
  }

  return parsed.toString().replace(/\/+$/, '');
}
