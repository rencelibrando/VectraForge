"""Hardened outbound URL / SSRF validator for BYOM and custom embedding endpoints.

Enforces:
- HTTPS-only scheme in production (when ``ALLOW_PRIVATE_MODEL_URLS=false``)
- Full DNS resolution (all A and AAAA records)
- IPv6-mapped IPv4 unwrapping (defeats ``::ffff:127.0.0.1`` and ``::ffff:169.254.169.254``)
- Permanent blocking of cloud metadata (``169.254.0.0/16``, ``100.64.0.0/10``),
  unspecified, link-local, multicast, and reserved ranges
- Blocking of loopback and RFC-1918/ULA private ranges unless
  ``ALLOW_PRIVATE_MODEL_URLS=true`` AND hostname is in ``ALLOWED_INTERNAL_MODEL_HOSTS``
"""

from __future__ import annotations

import ipaddress
import os
import socket
from typing import Iterable, List, Optional, Tuple, Union
from urllib.parse import urlparse

IPAddress = Union[ipaddress.IPv4Address, ipaddress.IPv6Address]

# Cloud metadata / carrier-grade NAT ranges that must NEVER be reachable
_ALWAYS_BLOCKED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)

_PRIVATE_OR_LOOPBACK_NETWORKS = (
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
)


class SSRFError(ValueError):
    """Raised when an outbound URL violates SSRF security policy."""

    code: str = "SSRF_BLOCKED"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def _env_allow_private() -> bool:
    return os.getenv("ALLOW_PRIVATE_MODEL_URLS", "false").strip().lower() == "true"


def _env_allowed_hosts() -> set[str]:
    raw = os.getenv(
        "ALLOWED_INTERNAL_MODEL_HOSTS",
        "localhost,127.0.0.1,host.docker.internal",
    )
    return {h.strip().lower() for h in raw.split(",") if h.strip()}


def unwrap_ip(raw_ip: str) -> IPAddress:
    """Parse an IP string and unwrap IPv6-mapped IPv4 addresses."""
    addr = ipaddress.ip_address(raw_ip.split("%", 1)[0])
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    return addr


def _check_ip_allowed(
    addr: IPAddress,
    *,
    hostname: str,
    allow_private: bool,
    allowed_hosts: set[str],
) -> None:
    if (
        addr.is_unspecified
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
    ):
        raise SSRFError(f"Blocked outbound IP address (restricted range): {addr}")

    for net in _ALWAYS_BLOCKED_NETWORKS:
        if addr.version == net.version and addr in net:
            raise SSRFError(f"Blocked outbound IP address (metadata/reserved): {addr}")

    is_private_or_loopback = addr.is_loopback or addr.is_private
    if not is_private_or_loopback:
        for net in _PRIVATE_OR_LOOPBACK_NETWORKS:
            if addr.version == net.version and addr in net:
                is_private_or_loopback = True
                break

    if is_private_or_loopback:
        if allow_private and hostname.lower() in allowed_hosts:
            return
        raise SSRFError(
            f"Blocked private/loopback outbound destination '{hostname}' ({addr}). "
            "Private URLs are disabled by SSRF policy."
        )


def resolve_and_validate_url(
    url: str,
    *,
    allow_private: Optional[bool] = None,
    allowed_hosts: Optional[Iterable[str]] = None,
) -> Tuple[str, List[str]]:
    """Validate an outbound URL and return ``(normalized_url, resolved_ips)``."""
    if not isinstance(url, str) or not url.strip():
        raise SSRFError("Outbound URL must be a non-empty string.")

    cleaned = url.strip()
    parsed = urlparse(cleaned)

    effective_allow_private = (
        _env_allow_private() if allow_private is None else bool(allow_private)
    )
    effective_allowed_hosts = (
        _env_allowed_hosts()
        if allowed_hosts is None
        else {str(h).strip().lower() for h in allowed_hosts if str(h).strip()}
    )

    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise SSRFError(f"Unsupported URL scheme '{scheme or '<none>'}'; only HTTPS/HTTP allowed.")

    if parsed.username or parsed.password:
        raise SSRFError("Embedded credentials in outbound URLs are not permitted.")

    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        raise SSRFError("Outbound URL is missing a valid hostname.")

    if scheme != "https":
        if not (effective_allow_private and hostname in effective_allowed_hosts):
            raise SSRFError(
                f"Plaintext HTTP is not permitted for '{hostname}'; use HTTPS."
            )

    port = parsed.port or (443 if scheme == "https" else 80)

    # Direct IP literal check first (including IPv6-mapped IPv4 literals)
    resolved_ips: List[str] = []
    try:
        literal_ip = unwrap_ip(hostname)
        _check_ip_allowed(
            literal_ip,
            hostname=hostname,
            allow_private=effective_allow_private,
            allowed_hosts=effective_allowed_hosts,
        )
        return cleaned, [str(literal_ip)]
    except ValueError as exc:
        if isinstance(exc, SSRFError):
            raise
        # Not an IP literal; proceed to DNS resolution

    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise SSRFError(f"DNS resolution failed for host '{hostname}': {exc}") from exc

    if not addr_infos:
        raise SSRFError(f"DNS resolution returned no addresses for host '{hostname}'.")

    seen: set[str] = set()
    for info in addr_infos:
        raw_ip = info[4][0]
        unwrapped = unwrap_ip(raw_ip)
        _check_ip_allowed(
            unwrapped,
            hostname=hostname,
            allow_private=effective_allow_private,
            allowed_hosts=effective_allowed_hosts,
        )
        ip_str = str(unwrapped)
        if ip_str not in seen:
            seen.add(ip_str)
            resolved_ips.append(ip_str)

    return cleaned, resolved_ips


def validate_outbound_url(
    url: str,
    *,
    allow_private: Optional[bool] = None,
    allowed_hosts: Optional[Iterable[str]] = None,
) -> str:
    """Validate an outbound URL against SSRF policy and return the normalized URL."""
    normalized, _ = resolve_and_validate_url(
        url,
        allow_private=allow_private,
        allowed_hosts=allowed_hosts,
    )
    return normalized
