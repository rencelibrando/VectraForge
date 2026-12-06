/**
 * Metadata Filter DSL, ACL group, and KB list validators mirroring Python contracts.
 */

const FIELD_KEY_RE = /^[a-zA-Z0-9_.\-]{1,64}$/;
const ACL_GROUP_RE = /^[a-zA-Z0-9_.\-:@/]{1,64}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_PREFIX_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)?)?$/;

const COMPARISON_OPS = new Set(['$eq', '$ne', '$in', '$nin', '$gte', '$lte', '$contains']);
const LOGICAL_OPS = new Set(['$and', '$or']);

export const MAX_FILTER_DEPTH = 4;
export const MAX_FILTER_PREDICATES = 25;
export const MAX_LIST_ITEMS = 100;
export const MAX_STRING_LEN = 512;
export const MAX_ACL_GROUPS = 64;
export const MAX_FEDERATED_KBS = 8;

function filterError(message, code = 'INVALID_METADATA_FILTER', status = 400) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function validateScalar(val, { allowNull = true, op = '$eq' } = {}) {
  if (val === null) {
    if (allowNull) return null;
    throw filterError(`Operator ${op} does not accept null values.`);
  }
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw filterError(`Operator ${op} requires finite numeric values.`);
    }
    return val;
  }
  if (typeof val === 'string') {
    if (val.includes('\u0000') || val.length > MAX_STRING_LEN) {
      throw filterError(`String value for ${op} exceeds safety limits.`);
    }
    return val;
  }
  throw filterError(`Operator ${op} requires scalar values.`);
}

function validateRangeBound(val, op) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw filterError(`Operator ${op} requires finite numeric bounds.`);
    }
    return val;
  }
  if (typeof val === 'string' && ISO_DATE_PREFIX_RE.test(val)) {
    const parsed = Date.parse(val.length === 10 ? `${val}T00:00:00Z` : val);
    if (!Number.isNaN(parsed)) return val;
  }
  throw filterError(`Operator ${op} requires a finite number or ISO-8601 date string.`);
}

function validateOperatorDict(field, expr, state) {
  const entries = Object.entries(expr);
  if (entries.length === 0) {
    throw filterError(`Filter expression for field '${field}' cannot be empty.`);
  }
  const normalized = {};
  for (const [op, val] of entries) {
    if (!COMPARISON_OPS.has(op)) {
      throw filterError(`Unsupported filter operator '${op}' on field '${field}'.`);
    }
    state.predicates += 1;
    if (state.predicates > MAX_FILTER_PREDICATES) {
      throw filterError(`Metadata filter exceeds max ${MAX_FILTER_PREDICATES} predicates.`);
    }
    if (op === '$eq' || op === '$ne') {
      normalized[op] = validateScalar(val, { allowNull: true, op });
    } else if (op === '$in' || op === '$nin') {
      if (!Array.isArray(val) || val.length > MAX_LIST_ITEMS) {
        throw filterError(`Operator ${op} expects an array of at most ${MAX_LIST_ITEMS} items.`);
      }
      normalized[op] = val.map((item) => validateScalar(item, { allowNull: false, op }));
    } else if (op === '$gte' || op === '$lte') {
      normalized[op] = validateRangeBound(val, op);
    } else {
      normalized[op] = validateScalar(val, { allowNull: false, op });
    }
  }
  return normalized;
}

function validateNode(node, depth, state) {
  if (depth > MAX_FILTER_DEPTH) {
    throw filterError(`Metadata filter exceeds max nesting depth of ${MAX_FILTER_DEPTH}.`);
  }
  if (!isPlainObject(node) || Object.keys(node).length === 0) {
    throw filterError('Metadata filter sub-expression must be a non-empty JSON object.');
  }

  const out = {};
  for (const [key, val] of Object.entries(node)) {
    if (LOGICAL_OPS.has(key)) {
      if (!Array.isArray(val) || val.length === 0) {
        throw filterError(`Logical operator '${key}' requires a non-empty array.`);
      }
      out[key] = val.map((child) => validateNode(child, depth + 1, state));
      continue;
    }
    if (key.startsWith('$')) {
      throw filterError(`Unsupported top-level operator '${key}'.`);
    }
    if (!FIELD_KEY_RE.test(key)) {
      throw filterError(`Invalid metadata field key '${key}'.`);
    }
    if (isPlainObject(val)) {
      out[key] = validateOperatorDict(key, val, state);
    } else {
      state.predicates += 1;
      if (state.predicates > MAX_FILTER_PREDICATES) {
        throw filterError(`Metadata filter exceeds max ${MAX_FILTER_PREDICATES} predicates.`);
      }
      out[key] = validateScalar(val, { allowNull: true, op: 'shorthand' });
    }
  }
  return out;
}

export function validateMetadataFilterDsl(rawFilter) {
  if (rawFilter === undefined || rawFilter === null) return null;
  if (!isPlainObject(rawFilter)) {
    throw filterError('metadata_filter must be a JSON object or null.');
  }
  if (Object.keys(rawFilter).length === 0) return null;
  return validateNode(rawFilter, 1, { predicates: 0 });
}

export function validateAclGroups(aclGroups) {
  if (aclGroups === undefined || aclGroups === null) return null;
  if (!Array.isArray(aclGroups)) {
    throw filterError('acl_groups must be an array of strings.');
  }
  if (aclGroups.length > MAX_ACL_GROUPS) {
    throw filterError(`acl_groups exceeds maximum of ${MAX_ACL_GROUPS} entries.`);
  }
  const seen = new Set();
  const out = [];
  for (const item of aclGroups) {
    if (typeof item !== 'string' || !ACL_GROUP_RE.test(item)) {
      throw filterError('acl_groups entries must match [a-zA-Z0-9_.-:@/] (1-64 chars).');
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function resolveTargetKbIds(body = {}, fallbackSingleKbId = '') {
  if (body.kb_ids !== undefined && body.kb_ids !== null) {
    if (!Array.isArray(body.kb_ids) || body.kb_ids.length === 0) {
      throw filterError('kb_ids must be a non-empty array of Knowledge Base UUIDs.', 'INVALID_KB_ID');
    }
    const deduped = [];
    const seen = new Set();
    for (const raw of body.kb_ids) {
      const id = String(raw || '').trim();
      if (!UUID_RE.test(id)) {
        throw filterError(`Invalid KB UUID in kb_ids: '${id}'.`, 'INVALID_KB_ID');
      }
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }
    if (deduped.length > MAX_FEDERATED_KBS) {
      throw filterError(
        `At most ${MAX_FEDERATED_KBS} Knowledge Bases can be queried in a single federated request.`,
        'TOO_MANY_KBS'
      );
    }
    return deduped;
  }

  const single = String(body.kb_id || fallbackSingleKbId || '').trim();
  if (!UUID_RE.test(single)) {
    throw filterError('kb_id must be a valid UUID.', 'INVALID_KB_ID');
  }
  return [single];
}
