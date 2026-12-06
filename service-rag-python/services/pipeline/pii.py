"""Deterministic PII redaction utilities for input, output, and ingestion guardrails."""

from __future__ import annotations

import re
from typing import Any, List, Mapping, Optional, Sequence, Tuple, Union

from schemas.regex_safety import (
    MAX_CUSTOM_PII_PATTERN_LENGTH,
    MAX_CUSTOM_PII_RULES,
    normalize_custom_pii_label,
    validate_safe_regex,
)

_EMAIL_RE = re.compile(
    r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"
)
_SSN_RE = re.compile(
    r"\b\d{3}[-\s]\d{2}[-\s]\d{4}\b"
)
_CARD_CANDIDATE_RE = re.compile(
    r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)"
)
_PHONE_RE = re.compile(
    r"(?<!\w)(?:\+?\d{1,3}[\s.\-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.\-]\d{3,4}[\s.\-]\d{4}(?!\d)"
)


def _passes_luhn(digits: str) -> bool:
    if not digits.isdigit() or not (13 <= len(digits) <= 19):
        return False
    total = 0
    reverse_digits = digits[::-1]
    for idx, ch in enumerate(reverse_digits):
        val = int(ch)
        if idx % 2 == 1:
            val *= 2
            if val > 9:
                val -= 9
        total += val
    return total % 10 == 0


def _redact_credit_cards(text: str) -> Tuple[str, int]:
    count = 0

    def replace_card(match: re.Match[str]) -> str:
        nonlocal count
        raw = match.group(0)
        digits = re.sub(r"\D", "", raw)
        if _passes_luhn(digits):
            count += 1
            return "[REDACTED_CARD]"
        return raw

    return _CARD_CANDIDATE_RE.sub(replace_card, text), count


def _resolve_custom_rule(rule: Union[Mapping[str, Any], Any]) -> Tuple[str, str]:
    if isinstance(rule, Mapping):
        raw_label = str(rule.get("label") or "")
        raw_pattern = str(rule.get("pattern") or "")
    else:
        raw_label = str(getattr(rule, "label", "") or "")
        raw_pattern = str(getattr(rule, "pattern", "") or "")
    label = normalize_custom_pii_label(raw_label)
    return label, raw_pattern


def redact_pii_with_details(
    text: str,
    entities: Sequence[str],
    *,
    custom_patterns: Optional[Sequence[Union[Mapping[str, Any], Any]]] = None,
) -> Tuple[str, List[str], int]:
    """Mask built-in and custom PII entities and return ``(text, matched_labels, count)``."""
    if not text:
        return text, [], 0

    enabled = {str(entity).strip().lower() for entity in entities if str(entity).strip()}
    custom_list = list(custom_patterns or [])[:MAX_CUSTOM_PII_RULES]
    if not enabled and not custom_list:
        return text, [], 0

    result = text
    redacted_types: List[str] = []
    total_redactions = 0

    if "email" in enabled:
        updated, count = _EMAIL_RE.subn("[REDACTED_EMAIL]", result)
        if count > 0:
            result = updated
            redacted_types.append("email")
            total_redactions += count

    if "credit_card" in enabled:
        updated, count = _redact_credit_cards(result)
        if count > 0:
            result = updated
            redacted_types.append("credit_card")
            total_redactions += count

    if "ssn_id" in enabled:
        updated, count = _SSN_RE.subn("[REDACTED_ID]", result)
        if count > 0:
            result = updated
            redacted_types.append("ssn_id")
            total_redactions += count

    if "phone" in enabled:
        updated, count = _PHONE_RE.subn("[REDACTED_PHONE]", result)
        if count > 0:
            result = updated
            redacted_types.append("phone")
            total_redactions += count

    for rule in custom_list:
        label, pattern = _resolve_custom_rule(rule)
        compiled = validate_safe_regex(pattern)
        token_label = re.sub(r"[^A-Z0-9]+", "_", label.upper()).strip("_") or "CUSTOM"
        updated, count = compiled.subn(f"[REDACTED_{token_label}]", result)
        if count > 0:
            result = updated
            if label not in redacted_types:
                redacted_types.append(label)
            total_redactions += count

    return result, redacted_types, total_redactions


def redact_pii(text: str, entities: Sequence[str]) -> Tuple[str, List[str]]:
    """Mask selected PII entity types and return (redacted_text, matched_entity_types)."""
    redacted, matched, _ = redact_pii_with_details(text, entities)
    return redacted, matched


__all__ = [
    "MAX_CUSTOM_PII_PATTERN_LENGTH",
    "MAX_CUSTOM_PII_RULES",
    "normalize_custom_pii_label",
    "redact_pii",
    "redact_pii_with_details",
    "validate_safe_regex",
]
