"""Deterministic PII redaction utilities for input and output guardrails."""

from __future__ import annotations

import re
from typing import List, Sequence, Tuple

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


def _redact_credit_cards(text: str) -> Tuple[str, bool]:
    matched = False

    def replace_card(match: re.Match[str]) -> str:
        nonlocal matched
        raw = match.group(0)
        digits = re.sub(r"\D", "", raw)
        if _passes_luhn(digits):
            matched = True
            return "[REDACTED_CARD]"
        return raw

    return _CARD_CANDIDATE_RE.sub(replace_card, text), matched


def redact_pii(text: str, entities: Sequence[str]) -> Tuple[str, List[str]]:
    """Mask selected PII entity types and return (redacted_text, matched_entity_types)."""
    if not text:
        return text, []

    enabled = {str(entity).strip().lower() for entity in entities if str(entity).strip()}
    if not enabled:
        return text, []

    result = text
    redacted_types: List[str] = []

    if "email" in enabled:
        updated, count = _EMAIL_RE.subn("[REDACTED_EMAIL]", result)
        if count > 0:
            result = updated
            redacted_types.append("email")

    if "credit_card" in enabled:
        updated, found = _redact_credit_cards(result)
        if found:
            result = updated
            redacted_types.append("credit_card")

    if "ssn_id" in enabled:
        updated, count = _SSN_RE.subn("[REDACTED_ID]", result)
        if count > 0:
            result = updated
            redacted_types.append("ssn_id")

    if "phone" in enabled:
        updated, count = _PHONE_RE.subn("[REDACTED_PHONE]", result)
        if count > 0:
            result = updated
            redacted_types.append("phone")

    return result, redacted_types
