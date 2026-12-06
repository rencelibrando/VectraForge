"""ReDoS-safe regex validation helpers shared across schemas and PII scrubbers."""

from __future__ import annotations

import re
import time
from typing import List, Pattern

MAX_CUSTOM_PII_PATTERN_LENGTH = 120
MAX_CUSTOM_PII_RULES = 10
_CUSTOM_LABEL_RE = re.compile(r"^[A-Za-z0-9 _-]{1,32}$")
_BACKREF_RE = re.compile(r"(?<!\\)\\[1-9]")
_BRACE_QUANT_RE = re.compile(r"^\{\s*\d+(?:\s*,\s*\d*)?\s*\}")
_PROBE_INPUTS = (
    "a" * 32 + "!",
    "0" * 32 + "!",
    " " * 32 + "!",
    "ab" * 16 + "!",
)


def _read_quantifier_end(pattern: str, pos: int) -> int:
    if pos >= len(pattern):
        return pos
    ch = pattern[pos]
    end = pos
    if ch in ("*", "+", "?"):
        end = pos + 1
    elif ch == "{":
        match = _BRACE_QUANT_RE.match(pattern[pos:])
        if match:
            end = pos + match.end()
    if end > pos and end < len(pattern) and pattern[end] in ("?", "+"):
        end += 1
    return end


def _assert_no_nested_quantifiers(pattern: str) -> None:
    stack: List[dict[str, bool]] = []
    in_char_class = False
    i = 0
    length = len(pattern)

    while i < length:
        ch = pattern[i]
        if ch == "\\":
            i += 2
            continue
        if in_char_class:
            if ch == "]":
                in_char_class = False
            i += 1
            continue
        if ch == "[":
            in_char_class = True
            i += 1
            continue
        if ch == "(":
            if i + 1 < length and pattern[i + 1] == "?":
                if pattern[i : i + 3] != "(?:":
                    raise ValueError(
                        "Custom PII regex patterns only support standard or non-capturing '(?:...)' groups."
                    )
                i += 3
            else:
                i += 1
            stack.append({"has_quantifier": False, "has_alternation": False})
            continue
        if ch == "|":
            if stack:
                stack[-1]["has_alternation"] = True
            i += 1
            continue
        if ch == ")":
            if not stack:
                raise ValueError("Unbalanced ')' in custom PII regex pattern.")
            frame = stack.pop()
            quant_end = _read_quantifier_end(pattern, i + 1)
            if quant_end > i + 1:
                if frame["has_quantifier"] or frame["has_alternation"]:
                    raise ValueError(
                        "Nested quantifiers or quantified alternations are disallowed to prevent ReDoS."
                    )
                for parent in stack:
                    parent["has_quantifier"] = True
                i = quant_end
                continue
            if frame["has_quantifier"]:
                for parent in stack:
                    parent["has_quantifier"] = True
            i += 1
            continue

        quant_end = _read_quantifier_end(pattern, i)
        if quant_end > i:
            for frame in stack:
                frame["has_quantifier"] = True
            i = quant_end
            continue

        i += 1


def normalize_custom_pii_label(label: str) -> str:
    clean = " ".join(str(label or "").split()).strip()
    if not _CUSTOM_LABEL_RE.match(clean):
        raise ValueError(
            "Custom PII label must be 1-32 alphanumeric, space, underscore, or hyphen characters."
        )
    return clean


def validate_safe_regex(pattern: str) -> Pattern[str]:
    """Compile and validate a custom regex against ReDoS and zero-length matches."""
    if not isinstance(pattern, str) or not pattern.strip():
        raise ValueError("Custom PII regex pattern must be a non-empty string.")
    if len(pattern) > MAX_CUSTOM_PII_PATTERN_LENGTH:
        raise ValueError(
            f"Custom PII regex pattern cannot exceed {MAX_CUSTOM_PII_PATTERN_LENGTH} characters."
        )
    if _BACKREF_RE.search(pattern):
        raise ValueError("Backreferences are not allowed in custom PII regex patterns.")
    _assert_no_nested_quantifiers(pattern)

    try:
        compiled = re.compile(pattern)
    except re.error as exc:
        raise ValueError(f"Invalid custom PII regex pattern: {exc}") from exc

    if compiled.search("") is not None:
        raise ValueError("Custom PII regex pattern cannot match an empty string.")

    for probe in _PROBE_INPUTS:
        started = time.perf_counter()
        compiled.search(probe)
        if (time.perf_counter() - started) > 0.01:
            raise ValueError("Custom PII regex pattern failed ReDoS latency safety check.")

    return compiled
