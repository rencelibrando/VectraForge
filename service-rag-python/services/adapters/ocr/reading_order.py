"""Pure geometric reading-order sorting for OCR bounding polygons."""

from __future__ import annotations

from dataclasses import dataclass
from statistics import median
from typing import List, Sequence, Tuple

from schemas.contracts import OcrLine


@dataclass(frozen=True)
class _BoxMetrics:
    line: OcrLine
    x_min: float
    x_max: float
    y_min: float
    y_max: float
    y_center: float
    height: float


def _extract_metrics(line: OcrLine, fallback_index: int) -> _BoxMetrics:
    xs: List[float] = []
    ys: List[float] = []
    for point in line.bbox:
        if len(point) >= 2:
            xs.append(float(point[0]))
            ys.append(float(point[1]))

    if not xs or not ys:
        y_pos = float(fallback_index) * 20.0
        return _BoxMetrics(
            line=line,
            x_min=0.0,
            x_max=0.0,
            y_min=y_pos,
            y_max=y_pos + 16.0,
            y_center=y_pos + 8.0,
            height=16.0,
        )

    x_min = min(xs)
    x_max = max(xs)
    y_min = min(ys)
    y_max = max(ys)
    height = max(1.0, y_max - y_min)
    return _BoxMetrics(
        line=line,
        x_min=x_min,
        x_max=x_max,
        y_min=y_min,
        y_max=y_max,
        y_center=(y_min + y_max) * 0.5,
        height=height,
    )


def _same_visual_row(
    anchor: _BoxMetrics,
    candidate: _BoxMetrics,
    row_tolerance: float,
) -> bool:
    """Return True when two boxes belong on the same horizontal visual line."""
    # Reject boxes that horizontally overlap substantially (stacked lines in narrow column).
    horiz_overlap = min(anchor.x_max, candidate.x_max) - max(anchor.x_min, candidate.x_min)
    min_width = max(1.0, min(anchor.x_max - anchor.x_min, candidate.x_max - candidate.x_min))
    if horiz_overlap > 0.4 * min_width:
        return False

    # Vertical overlap ratio or small center delta relative to box height.
    vert_overlap = min(anchor.y_max, candidate.y_max) - max(anchor.y_min, candidate.y_min)
    min_height = max(1.0, min(anchor.height, candidate.height))
    if vert_overlap >= 0.45 * min_height:
        return True

    return abs(anchor.y_center - candidate.y_center) <= row_tolerance


def sort_ocr_lines_reading_order(lines: Sequence[OcrLine]) -> Tuple[List[OcrLine], str]:
    """Order ``OcrLine`` items into top-to-bottom, left-to-right visual reading order.

    Returns ``(ordered_lines, joined_text)`` where boxes on the same visual row are
    joined with single spaces and distinct rows are separated by newlines.
    """
    non_empty = [ln for ln in lines if (ln.text or "").strip()]
    if not non_empty:
        return [], ""

    metrics = [_extract_metrics(line, idx) for idx, line in enumerate(non_empty)]
    median_height = median(m.height for m in metrics)
    row_tolerance = max(4.0, 0.55 * median_height)

    # Sort primarily by y_center, then x_min before clustering into visual rows.
    metrics.sort(key=lambda m: (m.y_center, m.x_min))

    rows: List[List[_BoxMetrics]] = []
    for item in metrics:
        placed = False
        # Compare against the most recent rows (bounded scan keeps complexity near O(n)).
        for row in reversed(rows[-6:]):
            anchor = row[-1]
            if _same_visual_row(anchor, item, row_tolerance):
                row.append(item)
                placed = True
                break
        if not placed:
            rows.append([item])

    # Sort each row left-to-right and rows top-to-bottom by average y_center.
    for row in rows:
        row.sort(key=lambda m: (m.x_min, m.y_center))
    rows.sort(key=lambda r: (sum(m.y_center for m in r) / len(r), r[0].x_min))

    ordered_lines: List[OcrLine] = []
    text_rows: List[str] = []
    for row in rows:
        row_texts: List[str] = []
        for box in row:
            cleaned = box.line.text.strip()
            if cleaned:
                ordered_lines.append(box.line)
                row_texts.append(cleaned)
        if row_texts:
            text_rows.append(" ".join(row_texts))

    return ordered_lines, "\n".join(text_rows).strip()
