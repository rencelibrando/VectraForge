"""Pure configuration resolution helpers for Workspace Defaults, KB Inheritance, and Sub-KB Profiles."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

INHERITANCE_SECTIONS = (
    "llm",
    "prompt",
    "retrieval",
    "generation",
    "guardrails",
    "processing",
)


def deep_merge_dicts(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """Recursively merge two dictionaries without mutating either input."""
    merged: Dict[str, Any] = dict(base or {})
    for key, val in (patch or {}).items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = deep_merge_dicts(merged[key], val)
        else:
            merged[key] = val
    return merged


def resolve_effective_kb_row(
    kb_row: Dict[str, Any],
    workspace_settings: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Resolve Workspace All-in-One Defaults into a KB row copy per config_inheritance."""
    resolved: Dict[str, Any] = dict(kb_row)
    for json_col in (
        "retrieval_config",
        "prompt_config",
        "generation_config",
        "guardrail_config",
        "chunking_config",
        "processing_config",
    ):
        raw = resolved.get(json_col)
        resolved[json_col] = dict(raw) if isinstance(raw, dict) else {}

    ws = workspace_settings if isinstance(workspace_settings, dict) else {}
    rag_defaults = ws.get("rag_defaults") if isinstance(ws.get("rag_defaults"), dict) else {}
    inheritance_raw = (
        resolved.get("config_inheritance")
        if isinstance(resolved.get("config_inheritance"), dict)
        else {}
    )
    inheritance: Dict[str, str] = {
        sec: (
            "inherit"
            if str(inheritance_raw.get(sec) or "override").strip().lower() == "inherit"
            else "override"
        )
        for sec in INHERITANCE_SECTIONS
    }
    resolved["config_inheritance"] = inheritance

    if inheritance["llm"] == "inherit" and isinstance(rag_defaults.get("llm"), dict):
        llm_def = rag_defaults["llm"]
        if "default_llm_connection_id" in llm_def:
            resolved["default_llm_connection_id"] = llm_def.get("default_llm_connection_id")
        if "fallback_llm_connection_id" in llm_def:
            resolved["fallback_llm_connection_id"] = llm_def.get("fallback_llm_connection_id")

    if inheritance["prompt"] == "inherit" and isinstance(rag_defaults.get("prompt"), dict):
        prompt_def = rag_defaults["prompt"]
        if isinstance(prompt_def.get("system_prompt"), str) and prompt_def["system_prompt"].strip():
            resolved["system_prompt"] = prompt_def["system_prompt"]
        if isinstance(prompt_def.get("prompt_config"), dict):
            resolved["prompt_config"] = deep_merge_dicts(
                resolved["prompt_config"], prompt_def["prompt_config"]
            )

    if inheritance["retrieval"] == "inherit" and isinstance(rag_defaults.get("retrieval"), dict):
        ret_def = rag_defaults["retrieval"].get("retrieval_config")
        if isinstance(ret_def, dict):
            resolved["retrieval_config"] = deep_merge_dicts(resolved["retrieval_config"], ret_def)

    if inheritance["generation"] == "inherit" and isinstance(rag_defaults.get("generation"), dict):
        gen_def = rag_defaults["generation"].get("generation_config")
        if isinstance(gen_def, dict):
            resolved["generation_config"] = deep_merge_dicts(resolved["generation_config"], gen_def)

    if inheritance["guardrails"] == "inherit" and isinstance(rag_defaults.get("guardrails"), dict):
        guard_def = rag_defaults["guardrails"].get("guardrail_config")
        if isinstance(guard_def, dict):
            resolved["guardrail_config"] = deep_merge_dicts(resolved["guardrail_config"], guard_def)

    if inheritance["processing"] == "inherit" and isinstance(rag_defaults.get("processing"), dict):
        proc_def = rag_defaults["processing"]
        if proc_def.get("chunking_strategy"):
            resolved["chunking_strategy"] = str(proc_def["chunking_strategy"])
        if proc_def.get("chunk_size") is not None:
            resolved["chunk_size"] = int(proc_def["chunk_size"])
        if proc_def.get("chunk_overlap") is not None:
            resolved["chunk_overlap"] = int(proc_def["chunk_overlap"])
        if isinstance(proc_def.get("chunking_config"), dict):
            resolved["chunking_config"] = deep_merge_dicts(
                resolved["chunking_config"], proc_def["chunking_config"]
            )
        if isinstance(proc_def.get("processing_config"), dict):
            resolved["processing_config"] = deep_merge_dicts(
                resolved["processing_config"], proc_def["processing_config"]
            )

    return resolved


def resolve_profile_ingestion_config(
    effective_kb: Dict[str, Any],
    profile_row: Optional[Dict[str, Any]],
) -> Tuple[str, int, int, Dict[str, Any], Dict[str, Any]]:
    """Return (chunking_strategy, chunk_size, chunk_overlap, chunking_config, processing_config)."""
    strategy = str(effective_kb.get("chunking_strategy") or "recursive")
    chunk_size = int(effective_kb.get("chunk_size") or 512)
    chunk_overlap = int(effective_kb.get("chunk_overlap") or 64)
    chunking_cfg = (
        dict(effective_kb.get("chunking_config") or {})
        if isinstance(effective_kb.get("chunking_config"), dict)
        else {}
    )
    processing_cfg = (
        dict(effective_kb.get("processing_config") or {})
        if isinstance(effective_kb.get("processing_config"), dict)
        else {}
    )

    if not isinstance(profile_row, dict):
        return strategy, chunk_size, chunk_overlap, chunking_cfg, processing_cfg

    if profile_row.get("chunking_strategy"):
        strategy = str(profile_row["chunking_strategy"])
    if profile_row.get("chunk_size") is not None:
        chunk_size = int(profile_row["chunk_size"])
    if profile_row.get("chunk_overlap") is not None:
        chunk_overlap = int(profile_row["chunk_overlap"])
    if isinstance(profile_row.get("chunking_config"), dict):
        chunking_cfg = deep_merge_dicts(chunking_cfg, profile_row["chunking_config"])
    if isinstance(profile_row.get("processing_config"), dict):
        processing_cfg = deep_merge_dicts(processing_cfg, profile_row["processing_config"])

    return strategy, chunk_size, chunk_overlap, chunking_cfg, processing_cfg


def resolve_profile_retrieval_config(
    base_retrieval_config: Dict[str, Any],
    profile_row: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Merge a content profile's retrieval overrides onto the KB retrieval config."""
    base = dict(base_retrieval_config or {})
    if not isinstance(profile_row, dict):
        return base
    patch = profile_row.get("retrieval_config")
    if isinstance(patch, dict) and patch:
        return deep_merge_dicts(base, patch)
    return base


def resolve_profile_guardrail_config(
    base_guardrail_config: Dict[str, Any],
    profile_row: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Merge a content profile's guardrail overrides onto the KB guardrail config."""
    base = dict(base_guardrail_config or {})
    if not isinstance(profile_row, dict):
        return base
    patch = profile_row.get("guardrail_config")
    if isinstance(patch, dict) and patch:
        return deep_merge_dicts(base, patch)
    return base


def _is_profile_excluded_by_filter(
    profile_match: Dict[str, Any],
    metadata_filter: Optional[Dict[str, Any]],
) -> bool:
    """Conservatively return True only when a top-level metadata_filter provably excludes profile_match."""
    if not isinstance(profile_match, dict) or not profile_match:
        return False
    if not isinstance(metadata_filter, dict) or not metadata_filter:
        return False

    for key, profile_expected in profile_match.items():
        if key.startswith("$") or key not in metadata_filter:
            continue
        filter_val = metadata_filter[key]
        prof_vals = (
            {str(v) for v in profile_expected}
            if isinstance(profile_expected, list)
            else {str(profile_expected)}
        )
        if isinstance(filter_val, dict):
            if "$eq" in filter_val and str(filter_val["$eq"]) not in prof_vals:
                return True
            if "$in" in filter_val and isinstance(filter_val["$in"], list):
                allowed = {str(v) for v in filter_val["$in"]}
                if not (prof_vals & allowed):
                    return True
        elif not isinstance(filter_val, list):
            if str(filter_val) not in prof_vals:
                return True
    return False


def filter_active_profiles(
    profiles: Sequence[Dict[str, Any]],
    *,
    requested_profiles: Optional[Sequence[str]] = None,
    metadata_filter: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Select enabled profiles matching caller selection and top-level metadata filters."""
    enabled = [dict(p) for p in (profiles or []) if isinstance(p, dict) and p.get("is_enabled", True)]
    if requested_profiles:
        wanted = {str(item).strip().lower() for item in requested_profiles if str(item or "").strip()}
        if wanted:
            enabled = [
                p
                for p in enabled
                if str(p.get("slug") or "").lower() in wanted
                or str(p.get("id") or "").lower() in wanted
            ]
    return [
        p
        for p in enabled
        if not _is_profile_excluded_by_filter(p.get("metadata_match") or {}, metadata_filter)
    ]
