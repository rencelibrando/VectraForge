"""D6: Low-signal chunk filtering plus exact SHA-256 and 64-bit SimHash deduplication."""

from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from typing import Dict, List, Set

from schemas.contracts import (
    DocumentChunk,
    DocumentQualityMetrics,
    KbProcessingConfig,
)
from services.ports.preprocessor import BaseChunkFilter

_TOKEN_RE = re.compile(r"[a-z0-9]+", re.IGNORECASE)


def _alnum_ratio(text: str) -> float:
    compact = "".join((text or "").split())
    if not compact:
        return 0.0
    alnum = sum(1 for ch in compact if ch.isalnum())
    return alnum / float(len(compact))


def _normalized_sha256(text: str) -> str:
    norm = " ".join((text or "").lower().split())
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def compute_simhash64(text: str) -> int:
    """Compute a deterministic 64-bit weighted token SimHash fingerprint."""
    tokens = [tok.lower() for tok in _TOKEN_RE.findall(text or "")]
    if not tokens:
        return 0

    weighted_features: List[tuple[str, int]] = [(tok, 2) for tok in tokens]
    for i in range(len(tokens) - 1):
        weighted_features.append((f"{tokens[i]} {tokens[i + 1]}", 1))

    bit_weights = [0] * 64
    for feat, weight in weighted_features:
        digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
        val = int.from_bytes(digest, "big", signed=False)
        for bit in range(64):
            if (val >> bit) & 1:
                bit_weights[bit] += weight
            else:
                bit_weights[bit] -= weight

    fingerprint = 0
    for bit, weight in enumerate(bit_weights):
        if weight > 0:
            fingerprint |= 1 << bit
    return fingerprint


def _band_keys(fingerprint: int) -> List[tuple[int, int]]:
    return [
        (band, (fingerprint >> (band * 16)) & 0xFFFF)
        for band in range(4)
    ]


class ChunkQualityFilter(BaseChunkFilter):
    """Drops noisy low-signal chunks and exact/near duplicates before embedding."""

    filter_name = "chunk_quality_filter"

    def filter_chunks(
        self,
        chunks: List[DocumentChunk],
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> List[DocumentChunk]:
        if not chunks:
            return []

        single_chunk_doc = sum(1 for c in chunks if c.chunk_role != "parent") <= 1
        seen_hashes: Set[str] = set()
        simhash_buckets: Dict[tuple[int, int], List[int]] = defaultdict(list)
        all_simhashes: List[int] = []
        kept_non_parents: List[DocumentChunk] = []
        surviving_parent_ids: Set[str] = set()

        min_tokens = int(config.min_chunk_tokens)
        min_alnum = float(config.min_alnum_ratio)
        max_hamming = int(config.simhash_max_hamming_distance)

        for chunk in chunks:
            if chunk.chunk_role == "parent":
                continue

            text = (chunk.content or "").strip()
            if not text:
                metrics.dropped_low_signal_chunks += 1
                continue

            if not single_chunk_doc and min_tokens > 0 and chunk.token_count < min_tokens:
                metrics.dropped_low_signal_chunks += 1
                continue

            if min_alnum > 0.0 and _alnum_ratio(text) < min_alnum:
                metrics.dropped_low_signal_chunks += 1
                continue

            if config.deduplicate_chunks:
                digest = _normalized_sha256(text)
                if digest in seen_hashes:
                    metrics.deduplicated_chunks += 1
                    continue
                seen_hashes.add(digest)

            if config.near_deduplicate_chunks and chunk.token_count >= 8:
                fp = compute_simhash64(text)
                is_near_dup = False
                if max_hamming <= 3:
                    candidates: Set[int] = set()
                    for key in _band_keys(fp):
                        candidates.update(simhash_buckets.get(key, ()))
                else:
                    candidates = set(all_simhashes)

                for prev_fp in candidates:
                    if (fp ^ prev_fp).bit_count() <= max_hamming:
                        is_near_dup = True
                        break

                if is_near_dup:
                    metrics.near_deduplicated_chunks += 1
                    continue

                all_simhashes.append(fp)
                for key in _band_keys(fp):
                    simhash_buckets[key].append(fp)

            kept_non_parents.append(chunk)
            if chunk.parent_chunk_id:
                surviving_parent_ids.add(chunk.parent_chunk_id)

        kept_non_parent_ids = {c.chunk_id for c in kept_non_parents}
        kept: List[DocumentChunk] = [
            c
            for c in chunks
            if (c.chunk_role == "parent" and c.chunk_id in surviving_parent_ids)
            or (c.chunk_role != "parent" and c.chunk_id in kept_non_parent_ids)
        ]

        if len(kept) == len(chunks):
            return kept

        id_map: Dict[str, str] = {}
        for idx, chunk in enumerate(kept):
            id_map[chunk.chunk_id] = f"{chunk.document_id}_v{chunk.index_version}_c{idx}"

        reindexed: List[DocumentChunk] = []
        for idx, chunk in enumerate(kept):
            new_id = id_map[chunk.chunk_id]
            new_parent_id = (
                id_map.get(chunk.parent_chunk_id, chunk.parent_chunk_id)
                if chunk.parent_chunk_id
                else None
            )
            meta = dict(chunk.metadata)
            if new_parent_id is not None and "parent_chunk_id" in meta:
                meta["parent_chunk_id"] = new_parent_id
            reindexed.append(
                chunk.model_copy(
                    update={
                        "chunk_index": idx,
                        "chunk_id": new_id,
                        "parent_chunk_id": new_parent_id,
                        "metadata": meta,
                    }
                )
            )
        return reindexed
