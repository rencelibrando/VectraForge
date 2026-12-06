"""C5: Structure-aware chunker preserving fenced code blocks, lists, and Markdown tables."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Tuple

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.recursive_chunker import (
    DEFAULT_SEPARATORS,
    _pack_units_with_overlap,
    _split_atomic_units,
)
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    slice_by_tokens,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE_OPEN_RE = re.compile(r"^(`{3,}|~{3,})(.*)$")
_TABLE_SEP_RE = re.compile(r"^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$")
_LIST_ITEM_RE = re.compile(r"^(?:[-*+]|\d+[.)])\s+")


@dataclass(frozen=True)
class StructuralBlock:
    """Typed lexical unit extracted from Markdown/prose segment text."""

    kind: str  # heading | fenced_code | markdown_table | list_block | paragraph
    text: str
    fence: str = ""
    fence_lang: str = ""


def _is_table_row(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("|") and "|" in stripped[1:]


def lex_structural_blocks(text: str) -> List[StructuralBlock]:
    """Parse segment text into typed structural blocks preserving code fences and tables."""
    lines = (text or "").splitlines()
    blocks: List[StructuralBlock] = []
    n = len(lines)
    i = 0

    while i < n:
        raw_line = lines[i]
        stripped = raw_line.strip()
        if not stripped:
            i += 1
            continue

        fence_match = _FENCE_OPEN_RE.match(stripped)
        if fence_match:
            fence_seq = fence_match.group(1)
            fence_char = fence_seq[0]
            fence_len = len(fence_seq)
            lang = fence_match.group(2).strip()
            code_lines = [raw_line]
            i += 1
            while i < n:
                cur_line = lines[i]
                code_lines.append(cur_line)
                cur_stripped = cur_line.strip()
                if (
                    len(cur_stripped) >= fence_len
                    and set(cur_stripped) == {fence_char}
                ):
                    i += 1
                    break
                i += 1
            blocks.append(
                StructuralBlock(
                    kind="fenced_code",
                    text="\n".join(code_lines).strip(),
                    fence=fence_seq,
                    fence_lang=lang,
                )
            )
            continue

        if _HEADING_RE.match(stripped):
            blocks.append(StructuralBlock(kind="heading", text=stripped))
            i += 1
            continue

        if (
            i + 1 < n
            and _is_table_row(raw_line)
            and _TABLE_SEP_RE.match(lines[i + 1].strip())
        ):
            table_lines = [raw_line.rstrip(), lines[i + 1].rstrip()]
            i += 2
            while i < n and _is_table_row(lines[i]):
                table_lines.append(lines[i].rstrip())
                i += 1
            blocks.append(
                StructuralBlock(
                    kind="markdown_table",
                    text="\n".join(table_lines).strip(),
                )
            )
            continue

        if _LIST_ITEM_RE.match(stripped):
            list_lines = [raw_line.rstrip()]
            i += 1
            while i < n:
                nxt = lines[i]
                nxt_stripped = nxt.strip()
                if not nxt_stripped:
                    break
                if (
                    _LIST_ITEM_RE.match(nxt_stripped)
                    or nxt.startswith(("  ", "\t"))
                ) and not _FENCE_OPEN_RE.match(nxt_stripped):
                    list_lines.append(nxt.rstrip())
                    i += 1
                else:
                    break
            blocks.append(
                StructuralBlock(
                    kind="list_block",
                    text="\n".join(list_lines).strip(),
                )
            )
            continue

        para_lines = [raw_line.rstrip()]
        i += 1
        while i < n:
            nxt = lines[i]
            nxt_stripped = nxt.strip()
            if not nxt_stripped:
                break
            if (
                _FENCE_OPEN_RE.match(nxt_stripped)
                or _HEADING_RE.match(nxt_stripped)
                or _LIST_ITEM_RE.match(nxt_stripped)
                or (
                    i + 1 < n
                    and _is_table_row(nxt)
                    and _TABLE_SEP_RE.match(lines[i + 1].strip())
                )
            ):
                break
            para_lines.append(nxt.rstrip())
            i += 1
        blocks.append(
            StructuralBlock(kind="paragraph", text="\n".join(para_lines).strip())
        )

    return blocks


def _split_oversized_table(table_text: str, chunk_size: int) -> List[Tuple[str, int]]:
    """Split a Markdown table along row boundaries while repeating header + separator."""
    lines = [ln for ln in table_text.splitlines() if ln.strip()]
    if len(lines) <= 2:
        return [(p, count_tokens(p)) for p in slice_by_tokens(table_text, chunk_size, 0)]

    header_block = f"{lines[0]}\n{lines[1]}"
    header_tokens = count_tokens(header_block)
    if header_tokens + 4 >= chunk_size:
        return [(p, count_tokens(p)) for p in slice_by_tokens(table_text, chunk_size, 0)]

    data_rows = lines[2:]
    chunks: List[Tuple[str, int]] = []
    current_rows: List[str] = []

    for row in data_rows:
        candidate_rows = [*current_rows, row]
        candidate_text = f"{header_block}\n" + "\n".join(candidate_rows)
        candidate_tokens = count_tokens(candidate_text)
        if candidate_tokens <= chunk_size:
            current_rows = candidate_rows
            continue

        if current_rows:
            emitted = f"{header_block}\n" + "\n".join(current_rows)
            chunks.append((emitted, count_tokens(emitted)))
            current_rows = []

        single_row_text = f"{header_block}\n{row}"
        single_row_tokens = count_tokens(single_row_text)
        if single_row_tokens <= chunk_size:
            current_rows = [row]
        else:
            for piece in slice_by_tokens(single_row_text, chunk_size, 0):
                chunks.append((piece, count_tokens(piece)))

    if current_rows:
        emitted = f"{header_block}\n" + "\n".join(current_rows)
        chunks.append((emitted, count_tokens(emitted)))

    return chunks


def _split_oversized_code(block: StructuralBlock, chunk_size: int) -> List[Tuple[str, int]]:
    """Split an oversized fenced code block by line, preserving opening/closing fences."""
    lines = block.text.splitlines()
    if len(lines) <= 2:
        return [(p, count_tokens(p)) for p in slice_by_tokens(block.text, chunk_size, 0)]

    open_fence = lines[0]
    close_fence = block.fence or "```"
    if lines[-1].strip().startswith(("```", "~~~")):
        close_fence = lines[-1].strip()
        body_lines = lines[1:-1]
    else:
        body_lines = lines[1:]

    wrapper_tokens = count_tokens(f"{open_fence}\n\n{close_fence}")
    if wrapper_tokens + 4 >= chunk_size:
        return [(p, count_tokens(p)) for p in slice_by_tokens(block.text, chunk_size, 0)]

    chunks: List[Tuple[str, int]] = []
    current_lines: List[str] = []

    for line in body_lines:
        candidate_lines = [*current_lines, line]
        candidate_text = "\n".join([open_fence, *candidate_lines, close_fence])
        if count_tokens(candidate_text) <= chunk_size:
            current_lines = candidate_lines
            continue

        if current_lines:
            emitted = "\n".join([open_fence, *current_lines, close_fence])
            chunks.append((emitted, count_tokens(emitted)))
            current_lines = []

        single_text = "\n".join([open_fence, line, close_fence])
        if count_tokens(single_text) <= chunk_size:
            current_lines = [line]
        else:
            for piece in slice_by_tokens(line, max(1, chunk_size - wrapper_tokens), 0):
                wrapped = f"{open_fence}\n{piece}\n{close_fence}"
                if count_tokens(wrapped) <= chunk_size:
                    chunks.append((wrapped, count_tokens(wrapped)))
                else:
                    for sub in slice_by_tokens(wrapped, chunk_size, 0):
                        chunks.append((sub, count_tokens(sub)))

    if current_lines:
        emitted = "\n".join([open_fence, *current_lines, close_fence])
        chunks.append((emitted, count_tokens(emitted)))

    return chunks


def _split_oversized_list(text: str, chunk_size: int) -> List[Tuple[str, int]]:
    lines = text.splitlines()
    items: List[str] = []
    cur: List[str] = []
    for line in lines:
        if _LIST_ITEM_RE.match(line.strip()) and cur:
            items.append("\n".join(cur))
            cur = [line]
        else:
            cur.append(line)
    if cur:
        items.append("\n".join(cur))

    pieces: List[Tuple[str, int]] = []
    buf: List[str] = []
    for item in items:
        cand = "\n".join([*buf, item]) if buf else item
        if count_tokens(cand) <= chunk_size:
            buf.append(item)
            continue
        if buf:
            joined = "\n".join(buf)
            pieces.append((joined, count_tokens(joined)))
            buf = []
        item_toks = count_tokens(item)
        if item_toks <= chunk_size:
            buf = [item]
        else:
            for sub, sub_tok in _split_atomic_units(item, chunk_size, DEFAULT_SEPARATORS):
                pieces.append((sub, sub_tok))
    if buf:
        joined = "\n".join(buf)
        pieces.append((joined, count_tokens(joined)))
    return pieces


def split_text_structure_aware(
    text: str,
    chunk_size: int,
    chunk_overlap: int,
) -> List[Tuple[str, int]]:
    """Split text preserving atomic code/list/table blocks with row-header repetition."""
    blocks = lex_structural_blocks(text)
    if not blocks:
        return []

    units: List[Tuple[str, int, bool]] = []  # (text, token_count, is_atomic_split)
    i = 0
    while i < len(blocks):
        blk = blocks[i]
        # Attach standalone heading to its immediate following block when possible
        if blk.kind == "heading" and i + 1 < len(blocks):
            nxt = blocks[i + 1]
            combined = f"{blk.text}\n\n{nxt.text}"
            combined_tokens = count_tokens(combined)
            if combined_tokens <= chunk_size:
                units.append((combined, combined_tokens, nxt.kind in ("markdown_table", "fenced_code")))
                i += 2
                continue
            if nxt.kind == "markdown_table":
                heading_tokens = count_tokens(blk.text) + 2
                if heading_tokens < chunk_size // 2:
                    sub_tables = _split_oversized_table(nxt.text, chunk_size - heading_tokens)
                    for idx, (tbl, _) in enumerate(sub_tables):
                        if idx == 0:
                            merged = f"{blk.text}\n\n{tbl}"
                            units.append((merged, count_tokens(merged), True))
                        else:
                            units.append((tbl, count_tokens(tbl), True))
                    i += 2
                    continue

        blk_tokens = count_tokens(blk.text)
        if blk_tokens <= chunk_size:
            units.append((blk.text, blk_tokens, blk.kind in ("markdown_table", "fenced_code")))
        elif blk.kind == "markdown_table":
            for piece, tok in _split_oversized_table(blk.text, chunk_size):
                units.append((piece, tok, True))
        elif blk.kind == "fenced_code":
            for piece, tok in _split_oversized_code(blk, chunk_size):
                units.append((piece, tok, True))
        elif blk.kind == "list_block":
            for piece, tok in _split_oversized_list(blk.text, chunk_size):
                units.append((piece, tok, False))
        else:
            for piece, tok in _split_atomic_units(
                blk.text, chunk_size, DEFAULT_SEPARATORS, known_tokens=blk_tokens
            ):
                units.append((piece, tok, False))
        i += 1

    # Pack small adjacent prose units while keeping split tables/code blocks independent
    output: List[Tuple[str, int]] = []
    prose_buffer: List[Tuple[str, int]] = []

    def flush_prose() -> None:
        if not prose_buffer:
            return
        output.extend(_pack_units_with_overlap(prose_buffer, chunk_size, chunk_overlap))
        prose_buffer.clear()

    for unit_text, unit_tokens, is_atomic_special in units:
        if is_atomic_special:
            flush_prose()
            output.append((unit_text, unit_tokens))
        else:
            prose_buffer.append((unit_text, unit_tokens))
    flush_prose()
    return output


class StructureAwareChunker(BaseChunker):
    """Preserves Markdown tables (repeating headers), fenced code blocks, and lists."""

    strategy_name: str = "structure_aware"

    def chunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
    ) -> List[DocumentChunk]:
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        results: List[DocumentChunk] = []
        chunk_idx = 0
        for seg in segments:
            pieces = split_text_structure_aware(seg.text, chunk_size, chunk_overlap)
            for piece, tok_count in pieces:
                clean = piece.strip()
                if not clean:
                    continue
                results.append(
                    build_document_chunk(
                        doc=doc,
                        chunk_index=chunk_idx,
                        content=clean,
                        metadata=dict(seg.metadata),
                        index_version=index_version,
                        embedding_model_id=embedding_model_id,
                        embedding_dim=embedding_dim,
                        token_count=tok_count,
                    )
                )
                chunk_idx += 1
        return results
