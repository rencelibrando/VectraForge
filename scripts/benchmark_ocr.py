"""Benchmark OCR engines against the deterministic ground-truth fixture set."""

from __future__ import annotations

import argparse
import json
import re
import resource
import sys
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Tuple

import pymupdf
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVICE_DIR = REPO_ROOT / "service-rag-python"
FIXTURES_DIR = SERVICE_DIR / "tests" / "fixtures" / "ocr"

if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def levenshtein_distance(seq_a: List[Any] | str, seq_b: List[Any] | str) -> int:
    len_a = len(seq_a)
    len_b = len(seq_b)
    if len_a == 0:
        return len_b
    if len_b == 0:
        return len_a

    prev = list(range(len_b + 1))
    for i, item_a in enumerate(seq_a, start=1):
        curr = [i]
        for j, item_b in enumerate(seq_b, start=1):
            cost = 0 if item_a == item_b else 1
            curr.append(min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost))
        prev = curr
    return prev[-1]


def compute_cer_wer(reference: str, hypothesis: str) -> Tuple[float, float]:
    ref_norm = normalize_text(reference)
    hyp_norm = normalize_text(hypothesis)

    cer = (
        levenshtein_distance(ref_norm, hyp_norm) / float(len(ref_norm))
        if ref_norm
        else (0.0 if not hyp_norm else 1.0)
    )
    ref_words = ref_norm.split()
    hyp_words = hyp_norm.split()
    wer = (
        levenshtein_distance(ref_words, hyp_words) / float(len(ref_words))
        if ref_words
        else (0.0 if not hyp_words else 1.0)
    )
    return round(cer, 4), round(wer, 4)


def load_fixture_images(fixture_path: Path, kind: str, dpi: int = 200) -> List[Image.Image]:
    if kind == "pdf":
        images: List[Image.Image] = []
        with pymupdf.open(str(fixture_path)) as doc:
            for page in doc:
                pix = page.get_pixmap(dpi=dpi)
                images.append(Image.frombytes("RGB", [pix.width, pix.height], pix.samples))
        return images
    return [Image.open(fixture_path).convert("RGB")]


def build_ocr_runner(engine_name: str) -> Callable[[Image.Image], str]:
    if engine_name == "tesseract":
        import pytesseract

        return lambda img: pytesseract.image_to_string(img, timeout=25).strip()

    from services.adapters.ocr import build_default_ocr_registry

    registry = build_default_ocr_registry()
    engine = registry.get(engine_name)
    return lambda img: engine.recognize(img).text


def get_peak_rss_mb() -> float:
    # Linux ru_maxrss is in kilobytes.
    usage = resource.getrusage(resource.RUSAGE_SELF)
    return round(usage.ru_maxrss / 1024.0, 2)


def run_benchmark(engine_name: str, dpi: int = 200, stress_pages: int = 0) -> Dict[str, Any]:
    manifest = json.loads((FIXTURES_DIR / "ground_truth.json").read_text(encoding="utf-8"))
    runner = build_ocr_runner(engine_name)

    results: Dict[str, Any] = {}
    total_cer = 0.0
    total_wer = 0.0
    total_pages = 0
    total_ms = 0.0

    for key, spec in manifest.items():
        fixture_path = FIXTURES_DIR / spec["file"]
        images = load_fixture_images(fixture_path, spec["kind"], dpi=dpi)
        t0 = time.perf_counter()
        extracted_pages = [runner(img) for img in images]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        for img in images:
            img.close()

        extracted_text = "\n".join(p for p in extracted_pages if p)
        cer, wer = compute_cer_wer(spec["ground_truth"], extracted_text)
        page_count = max(1, len(extracted_pages))

        results[key] = {
            "file": spec["file"],
            "pages": page_count,
            "cer": cer,
            "wer": wer,
            "latency_ms": round(elapsed_ms, 1),
            "latency_ms_per_page": round(elapsed_ms / page_count, 1),
            "extracted_preview": extracted_text[:180],
        }
        total_cer += cer
        total_wer += wer
        total_pages += page_count
        total_ms += elapsed_ms

    count = max(1, len(results))
    summary: Dict[str, Any] = {
        "engine": engine_name,
        "dpi": dpi,
        "python_version": sys.version.split()[0],
        "mean_cer": round(total_cer / count, 4),
        "mean_wer": round(total_wer / count, 4),
        "total_pages": total_pages,
        "mean_latency_ms_per_page": round(total_ms / max(1, total_pages), 1),
        "peak_rss_mb": get_peak_rss_mb(),
        "fixtures": results,
    }

    if stress_pages > 0:
        sample_img = Image.open(FIXTURES_DIR / "table_multicolumn_layout.png").convert("RGB")
        rss_before = get_peak_rss_mb()
        t_stress = time.perf_counter()
        for _ in range(stress_pages):
            runner(sample_img)
        stress_elapsed = time.perf_counter() - t_stress
        sample_img.close()
        summary["stress_loop"] = {
            "pages": stress_pages,
            "total_seconds": round(stress_elapsed, 2),
            "ms_per_page": round((stress_elapsed * 1000.0) / stress_pages, 1),
            "rss_before_mb": rss_before,
            "peak_rss_after_mb": get_peak_rss_mb(),
        }

    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark OCR accuracy and latency.")
    parser.add_argument("--engine", default="paddleocr_onnx")
    parser.add_argument("--dpi", type=int, default=200)
    parser.add_argument("--stress-pages", type=int, default=0)
    parser.add_argument("--save", type=str, default="")
    args = parser.parse_args()

    report = run_benchmark(args.engine, dpi=args.dpi, stress_pages=args.stress_pages)
    payload = json.dumps(report, indent=2)
    sys.stdout.write(payload + "\n")
    if args.save:
        out_path = Path(args.save)
        out_path.write_text(payload + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
