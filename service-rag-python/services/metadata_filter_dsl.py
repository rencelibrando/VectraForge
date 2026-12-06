"""Validated Metadata Filter DSL AST, SQL compiler, in-memory evaluator, and ACL helper."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

MAX_FILTER_DEPTH = 4
MAX_FILTER_PREDICATES = 25
MAX_LIST_ITEMS = 100
MAX_STRING_LEN = 512
MAX_ACL_GROUPS = 64

FIELD_KEY_RE = re.compile(r"^[a-zA-Z0-9_.\-]{1,64}$")
ACL_GROUP_RE = re.compile(r"^[a-zA-Z0-9_.\-:@/]{1,64}$")
ISO_DATE_PREFIX_RE = re.compile(
    r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])"
    r"([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)?)?$"
)

COMPARISON_OPS = frozenset({"$eq", "$ne", "$in", "$nin", "$gte", "$lte", "$contains"})
LOGICAL_OPS = frozenset({"$and", "$or"})
ALLOWED_SQL_COLUMNS = frozenset({"c.metadata", "dc.metadata", "metadata"})


class MetadataFilterError(ValueError):
    """Raised when a metadata filter or ACL payload violates DSL bounds."""

    code: str = "INVALID_METADATA_FILTER"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def _is_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _validate_scalar(value: Any, *, allow_none: bool = True, op: str = "$eq") -> Any:
    if value is None:
        if allow_none:
            return None
        raise MetadataFilterError(f"Operator {op} does not accept null values.")
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            raise MetadataFilterError(f"Operator {op} requires finite numeric values.")
        return value
    if isinstance(value, str):
        if "\x00" in value or len(value) > MAX_STRING_LEN:
            raise MetadataFilterError(f"String value for {op} exceeds safety limits.")
        return value
    raise MetadataFilterError(f"Operator {op} requires scalar values.")


def _validate_range_bound(value: Any, op: str) -> Tuple[str, Any]:
    if isinstance(value, bool):
        raise MetadataFilterError(f"Operator {op} does not accept boolean bounds.")
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            raise MetadataFilterError(f"Operator {op} requires finite numeric bounds.")
        return "number", value
    if isinstance(value, str) and ISO_DATE_PREFIX_RE.match(value):
        try:
            _parse_iso_datetime(value)
        except ValueError as exc:
            raise MetadataFilterError(f"Invalid ISO date/datetime for {op}: {value}") from exc
        return "date", value
    raise MetadataFilterError(f"Operator {op} requires a number or ISO-8601 date string.")


def _validate_operator_dict(field: str, expr: Dict[str, Any], pred_count: int) -> Tuple[Dict[str, Any], int]:
    if not expr:
        raise MetadataFilterError(f"Filter expression for field '{field}' cannot be empty.")
    normalized: Dict[str, Any] = {}
    for op, val in expr.items():
        if not isinstance(op, str) or op not in COMPARISON_OPS:
            raise MetadataFilterError(f"Unsupported filter operator '{op}' on field '{field}'.")
        pred_count += 1
        if pred_count > MAX_FILTER_PREDICATES:
            raise MetadataFilterError(f"Filter exceeds max {MAX_FILTER_PREDICATES} predicates.")
        if op in ("$eq", "$ne"):
            normalized[op] = _validate_scalar(val, allow_none=True, op=op)
        elif op in ("$in", "$nin"):
            if not isinstance(val, list) or len(val) > MAX_LIST_ITEMS:
                raise MetadataFilterError(f"Operator {op} expects a list of at most {MAX_LIST_ITEMS} items.")
            normalized[op] = [_validate_scalar(item, allow_none=False, op=op) for item in val]
        elif op in ("$gte", "$lte"):
            _validate_range_bound(val, op)
            normalized[op] = val
        elif op == "$contains":
            normalized[op] = _validate_scalar(val, allow_none=False, op=op)
    return normalized, pred_count


def _validate_node(node: Any, depth: int, pred_count: int) -> Tuple[Dict[str, Any], int]:
    if depth > MAX_FILTER_DEPTH:
        raise MetadataFilterError(f"Metadata filter exceeds max nesting depth of {MAX_FILTER_DEPTH}.")
    if not isinstance(node, dict) or not node:
        raise MetadataFilterError("Filter sub-expression must be a non-empty JSON object.")

    out: Dict[str, Any] = {}
    for key, val in node.items():
        if not isinstance(key, str):
            raise MetadataFilterError("Filter keys must be strings.")
        if key in LOGICAL_OPS:
            if not isinstance(val, list) or not val:
                raise MetadataFilterError(f"Logical operator '{key}' requires a non-empty list.")
            children = []
            for item in val:
                child, pred_count = _validate_node(item, depth + 1, pred_count)
                children.append(child)
            out[key] = children
            continue
        if key.startswith("$"):
            raise MetadataFilterError(f"Unsupported top-level logical operator '{key}'.")
        if not FIELD_KEY_RE.match(key):
            raise MetadataFilterError(f"Invalid metadata field key '{key}'.")
        if isinstance(val, dict):
            op_dict, pred_count = _validate_operator_dict(key, val, pred_count)
            out[key] = op_dict
        else:
            pred_count += 1
            if pred_count > MAX_FILTER_PREDICATES:
                raise MetadataFilterError(f"Filter exceeds max {MAX_FILTER_PREDICATES} predicates.")
            out[key] = {"$eq": _validate_scalar(val, allow_none=True, op="shorthand")}
    return out, pred_count


def normalize_and_validate_filter(raw_filter: Any) -> Optional[Dict[str, Any]]:
    """Validate and normalize a flat or DSL metadata filter object."""
    if raw_filter is None:
        return None
    if not isinstance(raw_filter, dict):
        raise MetadataFilterError("metadata_filter must be a JSON object.")
    if not raw_filter:
        return None
    normalized, _ = _validate_node(raw_filter, depth=1, pred_count=0)
    return normalized


def validate_acl_groups(acl_groups: Optional[Sequence[str]]) -> Optional[List[str]]:
    """Validate optional caller ACL group identifiers."""
    if acl_groups is None:
        return None
    if not isinstance(acl_groups, (list, tuple)):
        raise MetadataFilterError("acl_groups must be a list of strings.")
    if len(acl_groups) > MAX_ACL_GROUPS:
        raise MetadataFilterError(f"acl_groups exceeds max {MAX_ACL_GROUPS} entries.")
    seen = set()
    cleaned: List[str] = []
    for raw in acl_groups:
        if not isinstance(raw, str) or not ACL_GROUP_RE.match(raw):
            raise MetadataFilterError(f"Invalid ACL group identifier '{raw}'.")
        if raw not in seen:
            seen.add(raw)
            cleaned.append(raw)
    return cleaned


def merge_metadata_filters(base_filter: Any, override_filter: Any) -> Optional[Dict[str, Any]]:
    """Combine KB default filter and request override filter with strict AND intersection."""
    left = normalize_and_validate_filter(base_filter)
    right = normalize_and_validate_filter(override_filter)
    if left is None:
        return right
    if right is None:
        return left
    terms: List[Dict[str, Any]] = []
    for part in (left, right):
        if len(part) == 1 and "$and" in part:
            terms.extend(part["$and"])
        else:
            terms.append(part)
    merged = {"$and": terms}
    return normalize_and_validate_filter(merged)


def _parse_iso_datetime(text: str) -> datetime:
    normalized = text.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    if len(normalized) == 10:
        normalized = f"{normalized}T00:00:00+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _to_decimal(val: Any) -> Optional[Decimal]:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, (int, float)):
        if not math.isfinite(float(val)):
            return None
        return Decimal(str(val))
    if isinstance(val, str):
        stripped = val.strip()
        if not stripped:
            return None
        try:
            dec = Decimal(stripped)
            return dec if dec.is_finite() else None
        except InvalidOperation:
            return None
    return None


def _in_mem_eq(actual: Any, target: Any) -> bool:
    if target is None:
        return actual is None
    if isinstance(target, bool):
        return isinstance(actual, bool) and actual is target
    if _is_number(target):
        if isinstance(actual, bool) or not _is_number(actual):
            return False
        return Decimal(str(actual)) == Decimal(str(target))
    return isinstance(actual, str) and actual == target


def _in_mem_op(actual: Any, op: str, val: Any) -> bool:
    if op == "$eq":
        return _in_mem_eq(actual, val)
    if op == "$ne":
        return not _in_mem_eq(actual, val)
    if op == "$in":
        return any(_in_mem_eq(actual, item) for item in val)
    if op == "$nin":
        return not any(_in_mem_eq(actual, item) for item in val)
    if op == "$contains":
        if isinstance(val, str):
            if isinstance(actual, str):
                return val.lower() in actual.lower()
            if isinstance(actual, list):
                return any(isinstance(el, str) and el == val for el in actual)
            return False
        if isinstance(actual, list):
            return any(_in_mem_eq(el, val) for el in actual)
        return False
    if op in ("$gte", "$lte"):
        if _is_number(val):
            lhs = _to_decimal(actual)
            rhs = _to_decimal(val)
            if lhs is None or rhs is None:
                return False
            return lhs >= rhs if op == "$gte" else lhs <= rhs
        if not isinstance(actual, str) or not ISO_DATE_PREFIX_RE.match(actual):
            return False
        try:
            lhs_dt = _parse_iso_datetime(actual)
            rhs_dt = _parse_iso_datetime(val)
        except ValueError:
            return False
        return lhs_dt >= rhs_dt if op == "$gte" else lhs_dt <= rhs_dt
    return False


def _eval_node_in_memory(metadata: Dict[str, Any], node: Dict[str, Any]) -> bool:
    for key, val in node.items():
        if key == "$and":
            if not all(_eval_node_in_memory(metadata, child) for child in val):
                return False
        elif key == "$or":
            if not any(_eval_node_in_memory(metadata, child) for child in val):
                return False
        else:
            actual = metadata.get(key)
            for op, operand in val.items():
                if not _in_mem_op(actual, op, operand):
                    return False
    return True


def matches_acl_groups(metadata: Dict[str, Any], acl_groups: Optional[Sequence[str]]) -> bool:
    """Return True when metadata is public to workspace or overlaps caller ACL groups."""
    if acl_groups is None:
        return True
    allowed = metadata.get("allowed_groups")
    if allowed is None:
        return True
    if isinstance(allowed, list):
        if len(allowed) == 0:
            return True
        caller = set(acl_groups)
        return any(isinstance(group, str) and group in caller for group in allowed)
    return False


def matches_metadata_filter(
    metadata: Optional[Dict[str, Any]],
    metadata_filter: Optional[Dict[str, Any]],
    *,
    acl_groups: Optional[Sequence[str]] = None,
) -> bool:
    """Evaluate validated Metadata Filter DSL and ACL groups against a chunk's metadata."""
    meta = metadata or {}
    normalized = normalize_and_validate_filter(metadata_filter)
    validated_acl = validate_acl_groups(acl_groups)
    if normalized is not None and not _eval_node_in_memory(meta, normalized):
        return False
    if not matches_acl_groups(meta, validated_acl):
        return False
    return True


def _compile_eq(col: str, key: str, val: Any) -> Tuple[str, List[Any]]:
    if val is None:
        return f"(({col}->%s IS NULL) OR ({col}->%s = 'null'::jsonb))", [key, key]
    if isinstance(val, bool):
        return f"(jsonb_typeof({col}->%s) = 'boolean' AND ({col}->%s) = to_jsonb(%s::boolean))", [
            key,
            key,
            val,
        ]
    if _is_number(val):
        return (
            f"(CASE WHEN jsonb_typeof({col}->%s) = 'number' AND pg_input_is_valid({col}->>%s, 'numeric') "
            f"THEN (({col}->>%s)::numeric = %s::numeric) ELSE FALSE END)",
            [key, key, key, str(val)],
        )
    return f"(jsonb_typeof({col}->%s) = 'string' AND ({col}->>%s) = %s)", [key, key, val]


def _compile_in(col: str, key: str, vals: List[Any]) -> Tuple[str, List[Any]]:
    if not vals:
        return "(FALSE)", []
    str_vals = [v for v in vals if isinstance(v, str)]
    bool_vals = [v for v in vals if isinstance(v, bool)]
    num_vals = [str(v) for v in vals if _is_number(v)]

    clauses: List[str] = []
    params: List[Any] = []
    if str_vals:
        clauses.append(f"(jsonb_typeof({col}->%s) = 'string' AND ({col}->>%s) = ANY(%s::text[]))")
        params.extend([key, key, str_vals])
    if bool_vals:
        clauses.append(
            f"(jsonb_typeof({col}->%s) = 'boolean' AND (({col}->>%s)::boolean) = ANY(%s::boolean[]))"
        )
        params.extend([key, key, bool_vals])
    if num_vals:
        clauses.append(
            f"(CASE WHEN jsonb_typeof({col}->%s) = 'number' AND pg_input_is_valid({col}->>%s, 'numeric') "
            f"THEN (({col}->>%s)::numeric = ANY(%s::numeric[])) ELSE FALSE END)"
        )
        params.extend([key, key, key, num_vals])
    return f"({' OR '.join(clauses)})", params


def _compile_range(col: str, key: str, op: str, val: Any) -> Tuple[str, List[Any]]:
    sql_op = ">=" if op == "$gte" else "<="
    if _is_number(val):
        return (
            f"(CASE WHEN jsonb_typeof({col}->%s) IN ('number', 'string') "
            f"AND NULLIF({col}->>%s, '') IS NOT NULL "
            f"AND pg_input_is_valid(NULLIF({col}->>%s, ''), 'numeric') "
            f"THEN ((NULLIF({col}->>%s, ''))::numeric {sql_op} %s::numeric) ELSE FALSE END)",
            [key, key, key, key, str(val)],
        )
    return (
        f"(CASE WHEN jsonb_typeof({col}->%s) = 'string' "
        f"AND ({col}->>%s) ~ '^\\d{{4}}-\\d{{2}}-\\d{{2}}' "
        f"AND pg_input_is_valid(NULLIF({col}->>%s, ''), 'timestamptz') "
        f"THEN ((NULLIF({col}->>%s, ''))::timestamptz {sql_op} %s::timestamptz) ELSE FALSE END)",
        [key, key, key, key, _parse_iso_datetime(val).isoformat()],
    )


def _compile_contains(col: str, key: str, val: Any) -> Tuple[str, List[Any]]:
    if isinstance(val, str):
        escaped = val.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        return (
            f"((jsonb_typeof({col}->%s) = 'string' AND ({col}->>%s) ILIKE %s ESCAPE '\\') "
            f"OR (jsonb_typeof({col}->%s) = 'array' AND ({col}->%s) @> jsonb_build_array(%s::text)))",
            [key, key, pattern, key, key, val],
        )
    if isinstance(val, bool):
        return (
            f"(jsonb_typeof({col}->%s) = 'array' AND ({col}->%s) @> jsonb_build_array(%s::boolean))",
            [key, key, val],
        )
    return (
        f"(jsonb_typeof({col}->%s) = 'array' AND ({col}->%s) @> jsonb_build_array(%s::numeric))",
        [key, key, str(val)],
    )


def _compile_field_op(col: str, key: str, op: str, val: Any) -> Tuple[str, List[Any]]:
    if op == "$eq":
        return _compile_eq(col, key, val)
    if op == "$ne":
        sql, params = _compile_eq(col, key, val)
        return f"(NOT COALESCE({sql}, FALSE))", params
    if op == "$in":
        return _compile_in(col, key, val)
    if op == "$nin":
        sql, params = _compile_in(col, key, val)
        return f"(NOT COALESCE({sql}, FALSE))", params
    if op in ("$gte", "$lte"):
        return _compile_range(col, key, op, val)
    return _compile_contains(col, key, val)


def _compile_node(col: str, node: Dict[str, Any]) -> Tuple[str, List[Any]]:
    parts: List[str] = []
    params: List[Any] = []
    for key, val in node.items():
        if key in ("$and", "$or"):
            joiner = " AND " if key == "$and" else " OR "
            sub_parts: List[str] = []
            for child in val:
                c_sql, c_params = _compile_node(col, child)
                sub_parts.append(c_sql)
                params.extend(c_params)
            parts.append(f"({joiner.join(sub_parts)})")
        else:
            for op, operand in val.items():
                op_sql, op_params = _compile_field_op(col, key, op, operand)
                parts.append(op_sql)
                params.extend(op_params)
    return f"({' AND '.join(parts)})", params


def compile_sql_metadata_filter(
    metadata_filter: Optional[Dict[str, Any]],
    *,
    acl_groups: Optional[Sequence[str]] = None,
    column_expr: str = "c.metadata",
) -> Tuple[str, List[Any]]:
    """Compile validated Metadata Filter DSL and ACL groups into parameterized SQL."""
    if column_expr not in ALLOWED_SQL_COLUMNS:
        raise ValueError(f"Disallowed SQL column expression '{column_expr}'.")
    normalized = normalize_and_validate_filter(metadata_filter)
    validated_acl = validate_acl_groups(acl_groups)

    clauses: List[str] = []
    params: List[Any] = []
    if normalized is not None:
        dsl_sql, dsl_params = _compile_node(column_expr, normalized)
        clauses.append(dsl_sql)
        params.extend(dsl_params)

    if validated_acl is not None:
        acl_sql = (
            f"(({column_expr}->'allowed_groups' IS NULL) "
            f"OR ({column_expr}->'allowed_groups' = 'null'::jsonb) "
            f"OR (jsonb_typeof({column_expr}->'allowed_groups') = 'array' "
            f"AND jsonb_array_length({column_expr}->'allowed_groups') = 0) "
            f"OR (%s::int > 0 AND jsonb_typeof({column_expr}->'allowed_groups') = 'array' "
            f"AND jsonb_exists_any({column_expr}->'allowed_groups', %s::text[])))"
        )
        clauses.append(acl_sql)
        params.extend([len(validated_acl), validated_acl])

    if not clauses:
        return "", []
    return " AND ".join(clauses), params
