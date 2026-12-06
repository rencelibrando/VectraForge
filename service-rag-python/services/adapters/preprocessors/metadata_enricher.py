"""D5: Deterministic language detection, title, heading outline, and keyphrase enrichment."""

from __future__ import annotations

import math
import re
from collections import Counter
from pathlib import Path
from typing import Dict, FrozenSet, List, Optional, Tuple

from schemas.contracts import (
    DocumentQualityMetrics,
    ExtractedSegment,
    KbProcessingConfig,
    NormalizedDocument,
)
from services.ports.preprocessor import BaseDocumentPreprocessor

_MD_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9_-]{1,}|[0-9]+")
_LATIN_WORD_RE = re.compile(r"[A-Za-z\u00C0-\u024F]{2,}")

_LANGUAGE_TO_FTS: Dict[str, str] = {
    "en": "english",
    "es": "spanish",
    "fr": "french",
    "de": "german",
    "pt": "portuguese",
}

_STOPWORDS_BY_LANG: Dict[str, FrozenSet[str]] = {
    "en": frozenset(
        {
            "the", "and", "for", "that", "this", "with", "from", "are", "was", "were",
            "have", "has", "not", "but", "all", "can", "will", "into", "their", "which",
            "about", "more", "than", "also", "when", "where", "what", "who", "how",
            "each", "other", "such", "only", "been", "being", "over", "under", "between",
            "through", "during", "before", "after", "above", "below", "must", "should",
            "could", "would", "may", "might", "shall", "using", "used", "use", "per",
        }
    ),
    "es": frozenset(
        {
            "los", "las", "una", "uno", "para", "con", "por", "como", "pero", "sobre",
            "entre", "este", "esta", "estos", "estas", "todo", "todos", "tiene", "desde",
            "hasta", "cuando", "donde", "quien", "cual", "sus", "del", "que",
        }
    ),
    "fr": frozenset(
        {
            "les", "des", "une", "pour", "avec", "dans", "sur", "par", "plus", "comme",
            "mais", "sont", "cette", "tout", "tous", "entre", "sous", "chez", "sans",
            "depuis", "avant", "apres", "nous", "vous", "ils", "elles", "aux", "que",
        }
    ),
    "de": frozenset(
        {
            "der", "die", "das", "und", "den", "dem", "des", "eine", "einer", "eines",
            "einem", "mit", "von", "fuer", "auf", "ist", "sind", "war", "nicht", "auch",
            "als", "wie", "bei", "nach", "aus", "ueber", "unter", "zwischen", "durch",
        }
    ),
    "pt": frozenset(
        {
            "os", "as", "uma", "para", "com", "por", "como", "mais", "mas", "sobre",
            "entre", "este", "esta", "estes", "estas", "todo", "todos", "tem", "desde",
            "ate", "quando", "onde", "quem", "qual", "seus", "suas", "dos", "das", "que",
        }
    ),
    "tl": frozenset(
        {
            "ang", "mga", "nang", "para", "hindi", "ito", "iyan", "iyon", "kanyang",
            "kanilang", "mula", "hanggang", "tungkol", "dahil", "kapag", "kung", "bawat",
            "lahat", "may", "mga", "siya", "sila", "kami", "tayo", "namin", "atin",
        }
    ),
}

_ALL_STOPWORDS: FrozenSet[str] = frozenset().union(*_STOPWORDS_BY_LANG.values()) | frozenset(
    {"sheet", "page", "slide", "section", "document", "table", "row", "column"}
)


def detect_language(text: str) -> Tuple[Optional[str], str]:
    """Deterministically infer ISO-639-1 language and Postgres FTS config without ML weights."""
    sample = (text or "")[:12000]
    if not sample.strip():
        return None, "simple"

    cjk_count = 0
    kana_count = 0
    hangul_count = 0
    cyrillic_count = 0
    arabic_count = 0
    thai_count = 0
    for ch in sample:
        code = ord(ch)
        if 0x4E00 <= code <= 0x9FFF:
            cjk_count += 1
        elif 0x3040 <= code <= 0x30FF:
            kana_count += 1
        elif 0xAC00 <= code <= 0xD7AF:
            hangul_count += 1
        elif 0x0400 <= code <= 0x04FF:
            cyrillic_count += 1
        elif 0x0600 <= code <= 0x06FF:
            arabic_count += 1
        elif 0x0E00 <= code <= 0x0E7F:
            thai_count += 1

    non_ws = max(1, sum(1 for ch in sample if not ch.isspace()))
    if kana_count >= 5 and kana_count / non_ws >= 0.05:
        return "ja", "simple"
    if hangul_count >= 5 and hangul_count / non_ws >= 0.08:
        return "ko", "simple"
    if cjk_count >= 8 and cjk_count / non_ws >= 0.10:
        return "zh", "simple"
    if cyrillic_count >= 10 and cyrillic_count / non_ws >= 0.15:
        return "ru", "simple"
    if arabic_count >= 10 and arabic_count / non_ws >= 0.15:
        return "ar", "simple"
    if thai_count >= 10 and thai_count / non_ws >= 0.15:
        return "th", "simple"

    latin_words = [w.lower() for w in _LATIN_WORD_RE.findall(sample)]
    if len(latin_words) < 5:
        return None, "simple"

    scores: Dict[str, int] = {
        lang: sum(1 for w in latin_words if w in sw)
        for lang, sw in _STOPWORDS_BY_LANG.items()
    }
    best_lang, best_score = max(scores.items(), key=lambda kv: kv[1])
    if best_score < 2:
        # Fallback for short technical English docs lacking common stopwords
        if all(ord(ch) < 128 for w in latin_words[:20] for ch in w):
            return "en", "english"
        return None, "simple"

    return best_lang, _LANGUAGE_TO_FTS.get(best_lang, "simple")


def _clean_filename_title(filename: str) -> Optional[str]:
    stem = Path(filename or "").stem.strip()
    if not stem:
        return None
    cleaned = re.sub(r"[_-]+", " ", stem)
    cleaned = " ".join(cleaned.split()).strip()
    if not cleaned:
        return None
    return cleaned.title() if cleaned.islower() else cleaned


def _extract_heading_outline(doc: NormalizedDocument) -> List[str]:
    outline: List[str] = []
    seen: set[str] = set()

    def add_heading(raw: str) -> None:
        clean = " ".join(raw.split()).strip()
        if not clean or len(clean) > 120:
            return
        key = clean.lower()
        if key not in seen:
            seen.add(key)
            outline.append(clean)

    for seg in doc.segments:
        meta_heading = seg.metadata.get("section_heading")
        if isinstance(meta_heading, str) and meta_heading.strip():
            add_heading(meta_heading)
        for line in seg.text.splitlines():
            match = _MD_HEADING_RE.match(line.strip())
            if match:
                add_heading(match.group(2))
        if len(outline) >= 25:
            break

    return outline[:25]


def _extract_doc_title(doc: NormalizedDocument, outline: List[str]) -> Optional[str]:
    for seg in doc.segments[:3]:
        for line in seg.text.splitlines():
            match = _MD_HEADING_RE.match(line.strip())
            if match and len(match.group(1)) == 1:
                candidate = match.group(2).strip()
                if candidate:
                    return candidate[:140]
    if outline:
        return outline[0][:140]
    return _clean_filename_title(doc.filename)


def _extract_keyphrases(
    doc: NormalizedDocument,
    outline: List[str],
    *,
    max_keywords: int = 8,
) -> List[str]:
    """Extract deterministic top keyphrases via segment-spread TF + heading boost."""
    segments_text = [s.text for s in doc.segments if s.text] or ([doc.full_text] if doc.full_text else [])
    if not segments_text:
        return []

    term_freq: Counter[str] = Counter()
    seg_doc_freq: Counter[str] = Counter()

    for text in segments_text:
        tokens = [
            tok.lower()
            for tok in _WORD_RE.findall(text[:8000])
            if len(tok) >= 3 and not tok.isdigit() and tok.lower() not in _ALL_STOPWORDS
        ]
        if not tokens:
            continue
        seg_terms: set[str] = set()
        for idx, tok in enumerate(tokens):
            term_freq[tok] += 1
            seg_terms.add(tok)
            if idx + 1 < len(tokens):
                nxt = tokens[idx + 1]
                bigram = f"{tok} {nxt}"
                term_freq[bigram] += 1
                seg_terms.add(bigram)
        for term in seg_terms:
            seg_doc_freq[term] += 1

    if not term_freq:
        return []

    heading_blob = " ".join(outline).lower()
    scored: List[Tuple[float, str]] = []
    for term, tf in term_freq.items():
        if " " in term and tf < 2 and term not in heading_blob:
            continue
        spread = 1.0 + math.log1p(seg_doc_freq[term])
        heading_boost = 1.6 if term in heading_blob else 1.0
        length_boost = 1.25 if " " in term else 1.0
        score = (1.0 + math.log1p(tf)) * spread * heading_boost * length_boost
        scored.append((score, term))

    scored.sort(key=lambda item: (-item[0], item[1]))
    chosen: List[str] = []
    for _, term in scored:
        if any(term in existing and term != existing for existing in chosen):
            continue
        chosen.append(term)
        if len(chosen) >= max_keywords:
            break
    return chosen


class MetadataEnricher(BaseDocumentPreprocessor):
    """Detects document language and enriches document/segment metadata with title and keywords."""

    stage_name = "metadata_enricher"

    def is_enabled(self, config: KbProcessingConfig) -> bool:
        return bool(config.enrich_metadata)

    def process(
        self,
        doc: NormalizedDocument,
        config: KbProcessingConfig,
        metrics: DocumentQualityMetrics,
    ) -> NormalizedDocument:
        if not self.is_enabled(config):
            return doc

        combined_text = doc.full_text or "\n\n".join(s.text for s in doc.segments if s.text)
        if not combined_text.strip():
            return doc

        lang, fts_lang = detect_language(combined_text)
        outline = _extract_heading_outline(doc)
        doc_title = _extract_doc_title(doc, outline)
        keywords = _extract_keyphrases(doc, outline)

        metrics.detected_language = lang
        metrics.fts_language = fts_lang
        metrics.doc_title = doc_title
        metrics.keywords = keywords
        metrics.sections_count = len(outline)

        doc_meta = dict(doc.metadata)
        if lang:
            doc_meta["language"] = lang
        doc_meta["fts_language"] = fts_lang
        if doc_title:
            doc_meta["doc_title"] = doc_title
        if keywords:
            doc_meta["keywords"] = keywords
        if outline:
            doc_meta["sections"] = outline

        enriched_segments: List[ExtractedSegment] = []
        for seg in doc.segments:
            seg_meta = dict(seg.metadata)
            if lang and "language" not in seg_meta:
                seg_meta["language"] = lang
            seg_meta["fts_language"] = fts_lang
            if doc_title and "doc_title" not in seg_meta:
                seg_meta["doc_title"] = doc_title
            if keywords and "keywords" not in seg_meta:
                seg_meta["keywords"] = keywords
            enriched_segments.append(ExtractedSegment(text=seg.text, metadata=seg_meta))

        return doc.model_copy(
            update={
                "segments": enriched_segments,
                "metadata": doc_meta,
            }
        )
