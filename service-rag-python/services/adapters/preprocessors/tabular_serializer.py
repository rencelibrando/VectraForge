"""D4: Shared tabular serializer (``markdown_table`` and ``row_kv_records``) and preprocessor."""

from __future__ import annotations

import re
from typing import List, Optional, Sequence, Tuple

from schemas.contracts import (
    DocumentQualityMetrics,
    ExtractedSegment,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.ports.preprocessor import BaseDocumentPreprocessor

_MD_SEP_CELL_RE = re.compile(r"^:?-{2,}:?$")
_HEADING_PREFIX_RE = re.compile(r"^#{1,6}\s+(?:Sheet:\s*)?(.+?)\s*$")
_ESCAPED_PIPE_SENTINEL = "\x00VF_PIPE\x00"


def escape_table_cell(value: object) -> str:
    if value is None:
        return ""
    return " ".join(str(value).split()).replace("|", "\\|")


def unescape_table_cell(value: str) -> str:
    return value.replace("\\|", "|").strip()


def clean_table_matrix(
    raw_rows: Sequence[Sequence[object]],
) -> Tuple[List[str], List[List[str]]]:
    """Normalize a 2D table matrix by removing empty rows and empty spacer columns."""
    normalized_rows: List[List[str]] = []
    max_cols = 0
    for row in raw_rows:
        cells = [escape_table_cell(cell) for cell in row]
        while cells and not cells[-1]:
            cells.pop()
        if not any(cells):
            continue
        max_cols = max(max_cols, len(cells))
        normalized_rows.append(cells)

    if not normalized_rows or max_cols == 0:
        return [], []

    padded_rows = [(r + [""] * max_cols)[:max_cols] for r in normalized_rows]
    non_empty_col_indices = [
        col_idx
        for col_idx in range(max_cols)
        if any(row[col_idx] for row in padded_rows)
    ]
    if not non_empty_col_indices:
        return [], []

    compacted = [
        [row[idx] for idx in non_empty_col_indices]
        for row in padded_rows
    ]
    headers = compacted[0]
    data_rows = compacted[1:]
    return headers, data_rows


def serialize_table(
    headers: Sequence[str],
    rows: Sequence[Sequence[str]],
    *,
    mode: str = "markdown_table",
    title: Optional[str] = None,
) -> str:
    """Render headers and data rows as either a Markdown table or self-contained KV lines."""
    clean_headers = [escape_table_cell(h) for h in headers]
    if not clean_headers and not rows:
        return ""

    col_count = max(len(clean_headers), max((len(r) for r in rows), default=0))
    if col_count == 0:
        return ""

    padded_headers = (clean_headers + [""] * col_count)[:col_count]
    clean_title = " ".join(str(title or "").split()).strip()

    if str(mode).strip().lower() == "row_kv_records":
        effective_headers = [
            unescape_table_cell(h) or f"Column {idx + 1}"
            for idx, h in enumerate(padded_headers)
        ]
        if not rows:
            prefix = f"{clean_title} | " if clean_title else ""
            return f"{prefix}Columns: " + ", ".join(effective_headers)

        record_lines: List[str] = []
        for raw_row in rows:
            padded_row = ([escape_table_cell(c) for c in raw_row] + [""] * col_count)[:col_count]
            pairs = [
                f"{effective_headers[idx]}: {unescape_table_cell(val)}"
                for idx, val in enumerate(padded_row)
                if unescape_table_cell(val) != ""
            ]
            if not pairs:
                continue
            body = " | ".join(pairs)
            record_lines.append(f"{clean_title} | {body}" if clean_title else body)
        return "\n".join(record_lines)

    header_line = "| " + " | ".join(padded_headers) + " |"
    if not rows:
        return f"## {clean_title}\n\n{header_line}" if clean_title else header_line

    sep_line = "| " + " | ".join(["---"] * col_count) + " |"
    lines = [header_line, sep_line]
    for raw_row in rows:
        padded_row = ([escape_table_cell(c) for c in raw_row] + [""] * col_count)[:col_count]
        lines.append("| " + " | ".join(padded_row) + " |")
    rendered = "\n".join(lines)
    return f"## {clean_title}\n\n{rendered}" if clean_title else rendered


def _split_markdown_pipe_row(line: str) -> Optional[List[str]]:
    stripped = line.strip()
    if not stripped.startswith("|") or not stripped.endswith("|") or len(stripped) < 3:
        return None
    protected = stripped.replace("\\|", _ESCAPED_PIPE_SENTINEL)
    inner = protected[1:-1]
    return [cell.replace(_ESCAPED_PIPE_SENTINEL, "\\|").strip() for cell in inner.split("|")]


def _is_markdown_table_separator(line: str) -> bool:
    cells = _split_markdown_pipe_row(line)
    if not cells:
        return False
    return all(bool(_MD_SEP_CELL_RE.match(cell.strip())) for cell in cells)


def convert_markdown_tables_to_row_kv(
    text: str,
    *,
    default_title: Optional[str] = None,
) -> Tuple[str, int]:
    """Convert pipe-delimited Markdown tables in ``text`` into ``row_kv_records`` lines."""
    if not text or "|" not in text:
        return text, 0

    lines = text.splitlines()
    out_lines: List[str] = []
    i = 0
    converted_count = 0
    active_title = default_title

    while i < len(lines):
        line = lines[i]
        heading_match = _HEADING_PREFIX_RE.match(line.strip())
        if heading_match:
            active_title = heading_match.group(1).strip()

        if i + 1 < len(lines):
            header_cells = _split_markdown_pipe_row(line)
            if header_cells is not None and _is_markdown_table_separator(lines[i + 1]):
                data_rows: List[List[str]] = []
                j = i + 2
                while j < len(lines):
                    row_cells = _split_markdown_pipe_row(lines[j])
                    if row_cells is None:
                        break
                    data_rows.append(row_cells)
                    j += 1

                table_title = active_title or default_title
                # Drop redundant preceding "## Sheet: X" line when it matches the inline row title
                if out_lines and table_title:
                    prev_non_empty = len(out_lines) - 1
                    while prev_non_empty >= 0 and not out_lines[prev_non_empty].strip():
                        prev_non_empty -= 1
                    if prev_non_empty >= 0:
                        pm = _HEADING_PREFIX_RE.match(out_lines[prev_non_empty].strip())
                        if pm and pm.group(1).strip() == table_title:
                            del out_lines[prev_non_empty:]

                serialized = serialize_table(
                    [unescape_table_cell(h) for h in header_cells],
                    [[unescape_table_cell(c) for c in row] for row in data_rows],
                    mode="row_kv_records",
                    title=table_title,
                )
                if serialized:
                    out_lines.append(serialized)
                    converted_count += 1
                i = j
                continue

        out_lines.append(line)
        i += 1

    return "\n".join(out_lines).strip(), converted_count


class TabularSerializerPreprocessor(BaseDocumentPreprocessor):
    """Transforms Markdown tables to ``row_kv_records`` when requested by KB config."""

    stage_name = "tabular_serializer"

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        return config.tabular_mode == "row_kv_records"

    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        if not self.is_enabled(config):
            return doc

        if not doc.segments:
            converted, _ = convert_markdown_tables_to_row_kv(doc.full_text)
            return doc.model_copy(update={"full_text": converted})

        updated_segments: List[ExtractedSegment] = []
        for seg in doc.segments:
            title = seg.metadata.get("sheet_name") or seg.metadata.get("section_heading")
            converted, count = convert_markdown_tables_to_row_kv(
                seg.text,
                default_title=str(title).strip() if title else None,
            )
            if count > 0 and metrics.tables_extracted == 0:
                metrics.tables_extracted += count
            if converted.strip():
                updated_segments.append(
                    ExtractedSegment(text=converted, metadata=dict(seg.metadata))
                )

        full_text = "\n\n".join(s.text for s in updated_segments if s.text)
        return doc.model_copy(update={"segments": updated_segments, "full_text": full_text})
