"""Hardened outbound URL and SSRF validator for BYOM and custom endpoints.

Enforces:
- HTTPS-only scheme in production when ALLOW_PRIVATE_MODEL_URLS=false
- Full DNS resolution across all A and AAAA records
- IPv6-mapped IPv4, 6to4, Teredo, and NAT64 unwrapping
- Permanent blocking of cloud metadata (169.254.0.0/16, 100.64.0.0/10),
  unspecified, link-local, multicast, and reserved ranges
- Blocking of loopback and RFC-1918/ULA private ranges unless
  ALLOW_PRIVATE_MODEL_URLS=true AND hostname is in ALLOWED_INTERNAL_MODEL_HOSTS
- DNS-pinned TCP connections via SSRFPinnedNetworkBackend to mitigate DNS rebinding
- Strict redirect blocking (follow_redirects=False + 3xx rejection in SSRFSafeTransport)
"""

from __future__ import annotations

import ipaddress
import os
import socket
import ssl
from typing import Iterable, List, Optional, Tuple, Union
from urllib.parse import urlparse

import httpcore
import httpx

IPAddress = Union[ipaddress.IPv4Address, ipaddress.IPv6Address]

_NAT64_WELL_KNOWN_PREFIX = ipaddress.ip_network("64:ff9b::/96")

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
    """Raised when an outbound URL or resolved IP violates SSRF policy."""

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
    return {host.strip().lower() for host in raw.split(",") if host.strip()}


def _resolve_policy(
    allow_private: Optional[bool],
    allowed_hosts: Optional[Iterable[str]],
) -> Tuple[bool, set[str]]:
    effective_allow = _env_allow_private() if allow_private is None else bool(allow_private)
    if allowed_hosts is None:
        effective_hosts = _env_allowed_hosts()
    else:
        effective_hosts = {str(host).strip().lower() for host in allowed_hosts if str(host).strip()}
    return effective_allow, effective_hosts


def _extract_embedded_ipv4(addr: ipaddress.IPv6Address) -> List[ipaddress.IPv4Address]:
    """Return any embedded IPv4 addresses carried inside transition IPv6 formats."""
    embedded: List[ipaddress.IPv4Address] = []
    if addr.ipv4_mapped is not None:
        embedded.append(addr.ipv4_mapped)
    if addr.sixtofour is not None:
        embedded.append(addr.sixtofour)
    if addr.teredo is not None:
        server_ip, client_ip = addr.teredo
        embedded.append(server_ip)
        embedded.append(client_ip)
    if addr in _NAT64_WELL_KNOWN_PREFIX:
        embedded.append(ipaddress.IPv4Address(int(addr) & 0xFFFFFFFF))
    return embedded


def unwrap_ip(raw_ip: str) -> IPAddress:
    """Parse an IP string and unwrap IPv6-mapped IPv4 addresses."""
    cleaned = raw_ip.strip().split("%", 1)[0]
    addr = ipaddress.ip_address(cleaned)
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    return addr


def _check_single_ip_allowed(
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


def _check_ip_allowed(
    addr: IPAddress,
    *,
    hostname: str,
    allow_private: bool,
    allowed_hosts: set[str],
) -> None:
    _check_single_ip_allowed(
        addr,
        hostname=hostname,
        allow_private=allow_private,
        allowed_hosts=allowed_hosts,
    )
    if isinstance(addr, ipaddress.IPv6Address):
        for embedded in _extract_embedded_ipv4(addr):
            _check_single_ip_allowed(
                embedded,
                hostname=hostname,
                allow_private=allow_private,
                allowed_hosts=allowed_hosts,
            )


def resolve_and_validate_host(
    hostname: str,
    port: int,
    *,
    allow_private: Optional[bool] = None,
    allowed_hosts: Optional[Iterable[str]] = None,
) -> List[str]:
    """Resolve hostname and validate every returned A/AAAA IP against SSRF policy."""
    normalized_host = (hostname or "").strip().lower()
    if not normalized_host or any(ch.isspace() or ord(ch) < 32 for ch in normalized_host):
        raise SSRFError("Outbound hostname is missing or contains invalid characters.")

    effective_allow, effective_hosts = _resolve_policy(allow_private, allowed_hosts)

    try:
        literal_ip = unwrap_ip(normalized_host)
        _check_ip_allowed(
            literal_ip,
            hostname=normalized_host,
            allow_private=effective_allow,
            allowed_hosts=effective_hosts,
        )
        return [str(literal_ip)]
    except ValueError as exc:
        if isinstance(exc, SSRFError):
            raise

    try:
        addr_infos = socket.getaddrinfo(normalized_host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise SSRFError(f"DNS resolution failed for host '{normalized_host}': {exc}") from exc

    if not addr_infos:
        raise SSRFError(f"DNS resolution returned no addresses for host '{normalized_host}'.")

    resolved_ips: List[str] = []
    seen: set[str] = set()
    for info in addr_infos:
        raw_ip = info[4][0]
        unwrapped = unwrap_ip(raw_ip)
        _check_ip_allowed(
            unwrapped,
            hostname=normalized_host,
            allow_private=effective_allow,
            allowed_hosts=effective_hosts,
        )
        ip_str = str(unwrapped)
        if ip_str not in seen:
            seen.add(ip_str)
            resolved_ips.append(ip_str)

    return resolved_ips


def resolve_and_validate_url(
    url: str,
    *,
    allow_private: Optional[bool] = None,
    allowed_hosts: Optional[Iterable[str]] = None,
) -> Tuple[str, List[str]]:
    """Validate an outbound URL and return (normalized_url, resolved_ips)."""
    if not isinstance(url, str) or not url.strip():
        raise SSRFError("Outbound URL must be a non-empty string.")

    cleaned = url.strip()
    if any(ch in cleaned for ch in ("\r", "\n", "\x00")):
        raise SSRFError("Outbound URL contains forbidden control characters.")

    parsed = urlparse(cleaned)
    effective_allow, effective_hosts = _resolve_policy(allow_private, allowed_hosts)

    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise SSRFError(f"Unsupported URL scheme '{scheme or '<none>'}'; only HTTPS/HTTP allowed.")

    if parsed.username or parsed.password:
        raise SSRFError("Embedded credentials in outbound URLs are not permitted.")

    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        raise SSRFError("Outbound URL is missing a valid hostname.")

    if scheme != "https":
        if not (effective_allow and hostname in effective_hosts):
            raise SSRFError(
                f"Plaintext HTTP is not permitted for '{hostname}'; use HTTPS."
            )

    port = parsed.port or (443 if scheme == "https" else 80)
    resolved_ips = resolve_and_validate_host(
        hostname,
        port,
        allow_private=effective_allow,
        allowed_hosts=effective_hosts,
    )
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


class SSRFPinnedNetworkBackend(httpcore.AsyncNetworkBackend):
    """httpcore AsyncNetworkBackend that validates DNS and pins TCP connects to the resolved IP.

    Because httpcore invokes ``connect_tcp(host, port)`` and subsequently invokes
    ``stream.start_tls(ssl_context, server_hostname=host)``, pinning the TCP dial to
    the validated IP defeats DNS rebinding without breaking TLS SNI or Host headers.
    """

    def __init__(
        self,
        *,
        inner_backend: Optional[httpcore.AsyncNetworkBackend] = None,
        allow_private: Optional[bool] = None,
        allowed_hosts: Optional[Iterable[str]] = None,
    ) -> None:
        self._inner = inner_backend or httpcore.AnyIOBackend()
        self._allow_private = allow_private
        self._allowed_hosts = list(allowed_hosts) if allowed_hosts is not None else None

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: Optional[float] = None,
        local_address: Optional[str] = None,
        socket_options: Optional[Iterable[object]] = None,
    ) -> httpcore.AsyncNetworkStream:
        resolved_ips = resolve_and_validate_host(
            host,
            port,
            allow_private=self._allow_private,
            allowed_hosts=self._allowed_hosts,
        )
        last_exc: Optional[Exception] = None
        for pinned_ip in resolved_ips:
            try:
                return await self._inner.connect_tcp(
                    pinned_ip,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,  # type: ignore[arg-type]
                )
            except Exception as exc:
                last_exc = exc
        if last_exc is not None:
            raise last_exc
        raise SSRFError(f"Unable to connect to validated host '{host}'.")

    async def connect_unix_socket(
        self,
        path: str,
        timeout: Optional[float] = None,
        socket_options: Optional[Iterable[object]] = None,
    ) -> httpcore.AsyncNetworkStream:
        raise SSRFError("Unix domain sockets are blocked by SSRF policy.")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class SSRFSafeTransport(httpx.AsyncBaseTransport):
    """httpx AsyncBaseTransport enforcing URL validation, DNS pinning, and 3xx redirect blocking."""

    def __init__(
        self,
        *,
        inner_transport: Optional[httpx.AsyncBaseTransport] = None,
        allow_private: Optional[bool] = None,
        allowed_hosts: Optional[Iterable[str]] = None,
        block_redirects: bool = True,
        verify: Union[ssl.SSLContext, str, bool] = True,
        validate_url_before_send: bool = True,
    ) -> None:
        self._allow_private = allow_private
        self._allowed_hosts = list(allowed_hosts) if allowed_hosts is not None else None
        self._block_redirects = block_redirects
        self._validate_url_before_send = validate_url_before_send

        if inner_transport is not None:
            self._inner = inner_transport
            self._owns_inner = False
        else:
            transport = httpx.AsyncHTTPTransport(verify=verify, trust_env=False)
            pinned_backend = SSRFPinnedNetworkBackend(
                allow_private=allow_private,
                allowed_hosts=self._allowed_hosts,
            )
            if hasattr(transport, "_pool") and hasattr(transport._pool, "_network_backend"):
                transport._pool._network_backend = pinned_backend
            self._inner = transport
            self._owns_inner = True

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if self._validate_url_before_send:
            resolve_and_validate_url(
                str(request.url),
                allow_private=self._allow_private,
                allowed_hosts=self._allowed_hosts,
            )

        response = await self._inner.handle_async_request(request)
        if self._block_redirects and 300 <= response.status_code < 400:
            await response.aclose()
            raise SSRFError(
                f"Outbound HTTP redirect ({response.status_code}) is blocked by SSRF policy."
            )
        return response

    async def aclose(self) -> None:
        if self._owns_inner:
            await self._inner.aclose()


def create_ssrf_safe_async_client(
    *,
    timeout: Optional[httpx.Timeout] = None,
    allow_private: Optional[bool] = None,
    allowed_hosts: Optional[Iterable[str]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    validate_url_before_send: bool = True,
    block_redirects: bool = True,
) -> httpx.AsyncClient:
    """Create an httpx.AsyncClient locked to follow_redirects=False with SSRFSafeTransport."""
    safe_transport = SSRFSafeTransport(
        inner_transport=transport,
        allow_private=allow_private,
        allowed_hosts=allowed_hosts,
        block_redirects=block_redirects,
        validate_url_before_send=validate_url_before_send,
    )
    return httpx.AsyncClient(
        transport=safe_transport,
        timeout=timeout or httpx.Timeout(60.0, connect=10.0),
        follow_redirects=False,
        trust_env=False,
    )
