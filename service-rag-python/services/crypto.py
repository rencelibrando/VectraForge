"""AES-256-GCM envelope encryption/decryption bound to ``workspace_id`` AAD.

Ciphertext format:
    ``v1:<12-byte-nonce-b64>:<16-byte-tag-b64>:<ciphertext-b64>``

Interoperable byte-for-byte with ``backend-node/src/utils/crypto.js``.
"""

from __future__ import annotations

import base64
import os
import re
from typing import Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_BYTES = 12
AUTH_TAG_BYTES = 16
DEFAULT_VERSION = "v1"
_VERSION_RE = re.compile(r"^v\d+$")
_HEX_64_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class CryptoError(ValueError):
    """Raised when encryption/decryption input, key configuration, or auth tag is invalid."""


def _resolve_key_hex(version: str = DEFAULT_VERSION, key_override_hex: Optional[str] = None) -> str:
    if key_override_hex is not None:
        return key_override_hex.strip()
    normalized = (version or DEFAULT_VERSION).strip().lower()
    if normalized == "v1":
        return os.getenv("CREDENTIALS_ENCRYPTION_KEY", "").strip()
    env_name = f"CREDENTIALS_ENCRYPTION_KEY_{normalized.upper()}"
    return os.getenv(env_name, "").strip()


def _decode_key_bytes(version: str = DEFAULT_VERSION, key_override_hex: Optional[str] = None) -> bytes:
    key_hex = _resolve_key_hex(version, key_override_hex)
    if not _HEX_64_RE.match(key_hex):
        raise CryptoError(
            f"Encryption key for version '{version}' must be a 64-character hex string (32 bytes)."
        )
    return bytes.fromhex(key_hex)


def _build_aad(workspace_id: str) -> bytes:
    if not isinstance(workspace_id, str) or not workspace_id.strip():
        raise CryptoError("workspace_id is required as AES-256-GCM AAD.")
    return workspace_id.strip().encode("utf-8")


def encrypt_secret(
    plaintext: str,
    workspace_id: str,
    *,
    version: str = DEFAULT_VERSION,
    key_hex: Optional[str] = None,
) -> str:
    """Encrypt ``plaintext`` with AES-256-GCM bound to ``workspace_id`` AAD."""
    if not isinstance(plaintext, str):
        raise CryptoError("plaintext must be a string.")
    normalized_version = (version or DEFAULT_VERSION).strip().lower()
    if not _VERSION_RE.match(normalized_version):
        raise CryptoError(f"Invalid key version '{version}'. Expected format like 'v1'.")

    key = _decode_key_bytes(normalized_version, key_hex)
    aad = _build_aad(workspace_id)
    nonce = os.urandom(NONCE_BYTES)

    aesgcm = AESGCM(key)
    # Python cryptography returns ciphertext || 16-byte tag; split for Node interop format
    ct_and_tag = aesgcm.encrypt(nonce, plaintext.encode("utf-8"), aad)
    ciphertext = ct_and_tag[:-AUTH_TAG_BYTES]
    tag = ct_and_tag[-AUTH_TAG_BYTES:]

    return ":".join(
        [
            normalized_version,
            base64.b64encode(nonce).decode("ascii"),
            base64.b64encode(tag).decode("ascii"),
            base64.b64encode(ciphertext).decode("ascii"),
        ]
    )


def decrypt_secret(
    envelope: str,
    workspace_id: str,
    *,
    key_hex: Optional[str] = None,
) -> str:
    """Decrypt a versioned AES-256-GCM envelope bound to ``workspace_id`` AAD."""
    if not isinstance(envelope, str) or not envelope.strip():
        raise CryptoError("Encrypted payload must be a non-empty string.")

    parts = envelope.split(":")
    if len(parts) != 4:
        raise CryptoError("Malformed encrypted payload; expected version:nonce:tag:ciphertext.")

    version, nonce_b64, tag_b64, ciphertext_b64 = parts
    if not _VERSION_RE.match(version):
        raise CryptoError(f"Unsupported key version '{version}'.")

    key = _decode_key_bytes(version, key_hex)
    aad = _build_aad(workspace_id)

    try:
        nonce = base64.b64decode(nonce_b64, validate=True)
        tag = base64.b64decode(tag_b64, validate=True)
        ciphertext = base64.b64decode(ciphertext_b64, validate=True)
    except Exception as exc:
        raise CryptoError(f"Invalid base64 encoding in encrypted payload: {exc}") from exc

    if len(nonce) != NONCE_BYTES:
        raise CryptoError(f"Invalid nonce length: expected {NONCE_BYTES} bytes, got {len(nonce)}.")
    if len(tag) != AUTH_TAG_BYTES:
        raise CryptoError(f"Invalid auth tag length: expected {AUTH_TAG_BYTES} bytes, got {len(tag)}.")

    aesgcm = AESGCM(key)
    try:
        plaintext_bytes = aesgcm.decrypt(nonce, ciphertext + tag, aad)
    except InvalidTag as exc:
        raise CryptoError("AES-256-GCM authentication tag verification failed (wrong key, workspace AAD, or tampered ciphertext).") from exc

    return plaintext_bytes.decode("utf-8")
