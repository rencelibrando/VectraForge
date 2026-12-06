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
  const [a, b, c] = octets;

  // 0.0.0.0/8 (unspecified), 10.0.0.0/8 (RFC1918), 127.0.0.0/8 (loopback)
  if (a === 0 || a === 10 || a === 127) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments), 192.0.2.0/24 (TEST-NET-1), 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking), 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4+ (multicast / reserved)
  if (a >= 224) return true;
  return false;
}

function parseIpv6ToHextets(rawIp) {
  let ip = rawIp;
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 dotted-quad into 2 hex groups
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const octets = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (seg) => {
    if (!seg) return [];
    const parts = seg.split(':');
    const out = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array(missing).fill(0), ...right];
  }

  const groups = parseGroups(ip);
  if (!groups || groups.length !== 8) return null;
  return groups;
}

function hextetsToIpv4(hi, lo) {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIpv6(ip) {
  const h = parseIpv6ToHextets(ip);
  if (!h) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;

  const firstFiveZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  // ::/96 (unspecified ::, loopback ::1, deprecated IPv4-compatible ::a.b.c.d)
  if (firstFiveZero && h5 === 0) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if (firstFiveZero && h5 === 0xffff) {
    return isBlockedIpv4(hextetsToIpv4(h6, h7));
  }
  // ::ffff:0:0:0/96 (IPv4-translated)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isBlockedIpv4(hextetsToIpv4(h6, h7));
  }
  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isBlockedIpv4(hextetsToIpv4(h6, h7));
  }
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) return true;
  // 100::/64 (discard-only)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (h0 === 0x2001 && (h1 === 0x0000 || h1 === 0x0db8)) return true;
  // 2002::/16 (6to4 embedding IPv4 in h1:h2)
  if (h0 === 0x2002) {
    return isBlockedIpv4(hextetsToIpv4(h1, h2));
  }
  // fc00::/7 (unique local), fe80::/10 (link-local), fec0::/10 (deprecated site-local), ff00::/8 (multicast)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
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
    return isBlockedIpv6(ip);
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

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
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
