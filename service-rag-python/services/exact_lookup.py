"""Domain-agnostic relaxed FTS query builder and exact identifier/citation extractor."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, FrozenSet, List, Optional, Sequence

from schemas.contracts import ExactMatchConfig
from schemas.regex_safety import validate_safe_regex

_WORD_TOKEN_RE = re.compile(r"[A-Za-z0-9]+")
_THOUSANDS_RE = re.compile(r"(?<![\d,.])\b([12]),(\d{3})\b(?![\d,])")
_PRE_CURRENCY_RE = re.compile(r"(?:php|₱|\$|pesos?|usd)\s*$", re.IGNORECASE)
_POST_CURRENCY_RE = re.compile(r"^\s*(?:pesos?|php|dollars?|usd)\b", re.IGNORECASE)

_STOPWORDS: FrozenSet[str] = frozenset(
    {
        # English conversational and question words
        "a", "about", "above", "after", "again", "against", "all", "also", "am",
        "an", "and", "any", "are", "as", "at", "be", "because", "been", "before",
        "being", "below", "between", "both", "but", "by", "can", "could", "did",
        "do", "does", "doing", "down", "during", "each", "else", "explain", "few",
        "for", "from", "further", "had", "has", "have", "having", "he", "her",
        "here", "hers", "herself", "him", "himself", "his", "how", "i", "if",
        "in", "into", "is", "it", "its", "itself", "just", "me", "mean",
        "meaning", "might", "more", "most", "must", "my", "myself", "no", "nor",
        "not", "now", "of", "off", "on", "once", "only", "or", "other", "our",
        "ours", "out", "over", "own", "please", "regarding", "said", "same",
        "say", "says", "shall", "she", "should", "so", "some", "such", "tell",
        "than", "that", "the", "their", "theirs", "them", "themselves", "then",
        "there", "these", "they", "this", "those", "through", "to", "too",
        "under", "until", "up", "very", "was", "we", "were", "what", "whats",
        "when", "where", "which", "while", "who", "whom", "whose", "why",
        "will", "with", "would", "you", "your", "yours", "yourself",
        # Tagalog / Filipino conversational and question words
        "akin", "ako", "ang", "ano", "anong", "at", "atin", "ay", "ba",
        "bakit", "bawat", "dahil", "dito", "diyan", "doon", "hanggang", "hindi",
        "ho", "ibig", "ikaw", "ipaliwanag", "ito", "iyan", "iyo", "iyon", "ka",
        "kailan", "kami", "kanila", "kanilang", "kanya", "kanyang", "kapag",
        "kay", "kayo", "kina", "ko", "kung", "lahat", "may", "mayroon",
        "meron", "mga", "mo", "mula", "na", "namin", "nang", "natin", "ng",
        "ngunit", "ni", "nila", "niya", "o", "oo", "paano", "paki",
        "pakipaliwanag", "papaano", "para", "pero", "po", "opo", "sa", "saan",
        "sabihin", "sapagkat", "si", "sila", "sino", "sinong", "siya",
        "subalit", "tayo", "tungkol", "ukol", "wala",
        # Spanish / French / German / Portuguese common stopwords
        "como", "con", "cuando", "del", "desde", "donde", "esta", "este",
        "los", "las", "para", "por", "que", "quien", "sobre", "sus", "una",
        "uno", "avec", "dans", "des", "les", "mais", "par", "pour", "sans",
        "sont", "sur", "der", "die", "das", "ein", "eine", "fuer", "ist",
        "mit", "nicht", "sind", "und", "von", "zu", "com", "dos", "das",
        "mais", "mas", "nao", "os", "as", "uma",
    }
)

_RELAXED_SYNONYMS: Dict[str, str] = {
    "article": "art",
    "articles": "art",
    "artikulo": "art",
    "art": "article",
    "section": "sec",
    "sections": "sec",
    "sec": "section",
}

_ARTICLE_PREFIX_RE = re.compile(
    r"(?:\bmga\s+)?(?:"
    r"\b(?:art(?:icles?|ikulos?|s)?)\.?|"
    r"\bcivil\s+code(?:\s+(?:articles?|arts?\.?|sec(?:tion)?\.?))?|"
    r"\bfamily\s+code(?:\s+(?:articles?|arts?\.?|sec(?:tion)?\.?))?|"
    r"\br\.?a\.?\s*(?:no\.?\s*)?386(?:\s+(?:articles?|arts?\.?|sec(?:tion)?\.?))?|"
    r"\be\.?o\.?\s*(?:no\.?\s*)?209(?:\s+(?:articles?|arts?\.?|sec(?:tion)?\.?))?|"
    r"\bkodigo\s+sibil(?:\s+(?:artikulo|articles?|arts?\.?))?|"
    r"\bbatas\s+sibil(?:\s+(?:artikulo|articles?|arts?\.?))?"
    r")\s*(?:(?:no|nos|bilang|blg)\b\.?)?\s*[#:\-=]?\s*",
    re.IGNORECASE,
)

_ARTICLE_CHAIN_RE = re.compile(
    r"^\s*(?P<sep>,\s*(?:and\s+|at\s+|saka\s+|&\s*)?|"
    r"(?:and|&|at|saka|vs\.?|versus|to|hanggang|/|-)\s*)"
    r"(?:(?:\bmga\s+)?(?:art(?:icles?|ikulos?|s)?\.?|civil\s+code|family\s+code|"
    r"r\.?a\.?\s*(?:no\.?\s*)?386|e\.?o\.?\s*(?:no\.?\s*)?209)"
    r"\s*(?:(?:no|nos|bilang|blg)\b\.?)?\s*[#:\-=]?\s*)?"
    r"(?P<num>\d{1,4})\b",
    re.IGNORECASE,
)

_ARTICLE_POSTFIX_RE = re.compile(
    r"(?<![\d.])\b(\d{1,4})\b\s*"
    r"(?:of\s+(?:the\s+)?|ng\s+|sa\s+|in\s+(?:the\s+)?|under\s+(?:the\s+)?)?"
    r"(?:civil\s+code|family\s+code|r\.?a\.?\s*(?:no\.?\s*)?386|e\.?o\.?\s*(?:no\.?\s*)?209|"
    r"kodigo\s+sibil|batas\s+sibil)\b",
    re.IGNORECASE,
)

_POSTFIX_STATUTE_GUARD_RE = re.compile(
    r"(?:\b(?:executive\s+order|e\.?\s*o\.?|republic\s+act|r\.?\s*a\.?|act|order|"
    r"presidential\s+decree|p\.?\s*d\.?|batas\s+pambansa|b\.?\s*p\.?|g\.?\s*r\.?|"
    r"a\.?\s*[mc]\.?|b\.?\s*m\.?)\s*(?:nos?\.?\s*)?)$",
    re.IGNORECASE,
)

_SECTION_RE = re.compile(
    r"\b(?:sec(?:tion|s)?\.?)\s*(?:no\.?\s*)?(\d{1,4}(?:-[A-Za-z0-9]+)?)\b",
    re.IGNORECASE,
)

_STATUTE_RE = re.compile(
    r"\b(?P<kind>republic\s+act|r\.?\s*a\.?|executive\s+order|e\.?\s*o\.?|"
    r"presidential\s+decree|p\.?\s*d\.?|batas\s+pambansa|b\.?\s*p\.?)"
    r"\s*(?:no\.?\s*)?(?P<num>\d{1,5})\b",
    re.IGNORECASE,
)

_DOCKET_RE = re.compile(
    r"\b(?P<prefix>G\.?\s*R\.?|A\.?\s*[MC]\.?|B\.?\s*M\.?)"
    r"(?:\s+OCA\s+IPI)?\s*(?P<plural>Nos?\.?)?\s*"
    r"(?P<num>(?:[A-Z]{1,4}-)?\d+(?:-[A-Z0-9]+)*)",
    re.IGNORECASE,
)

_CODE_ID_RE = re.compile(
    r"\b("
    r"[A-Z][A-Z0-9]{1,7}(?:-[A-Z0-9]{1,12})+|"
    r"[A-Z]{2,8}[- ]\d{1,6}(?:\.\d{1,4})?|"
    r"[A-Z]{2,6}\d+(?:\.\d+)+"
    r")\b"
)

_CIVIL_CODE_HINT_RE = re.compile(
    r"\b(?:civil\s+code|r\.?\s*a\.?\s*(?:no\.?\s*)?386|kodigo\s+sibil|batas\s+sibil)\b",
    re.IGNORECASE,
)
_FAMILY_CODE_HINT_RE = re.compile(
    r"\b(?:family\s+code|e\.?\s*o\.?\s*(?:no\.?\s*)?209)\b",
    re.IGNORECASE,
)

_RANGE_SEP_RE = re.compile(r"^(?:to|hanggang|-)$", re.IGNORECASE)
_ENACTMENT_YEARS = frozenset({1949, 1950, 1987, 1988})
_MAX_ARTICLE_RANGE_SPAN = 10
_MAX_DOCKET_RANGE_SPAN = 5


@dataclass(frozen=True)
class ExactLookupTerms:
    """Extracted phrase and metadata probes passed to ``BaseVectorStore.hybrid_search``."""

    phrase_terms: List[str]
    metadata_values: List[str]

    @property
    def is_empty(self) -> bool:
        return not self.phrase_terms and not self.metadata_values


def _normalize_thousands(text: str) -> str:
    def _repl(match: re.Match[str]) -> str:
        before = text[max(0, match.start() - 12) : match.start()]
        after = text[match.end() : min(len(text), match.end() + 12)]
        if _PRE_CURRENCY_RE.search(before) or _POST_CURRENCY_RE.search(after):
            return match.group(0)
        val = int(match.group(1) + match.group(2))
        if 1000 <= val <= 2270:
            return f"{match.group(1)}{match.group(2)}"
        return match.group(0)

    return _THOUSANDS_RE.sub(_repl, text)


def _append_unique(target: List[str], seen: set[str], value: str, *, cap: int) -> None:
    clean = " ".join(str(value or "").split()).strip()
    if not clean or len(target) >= cap:
        return
    key = clean.lower()
    if key not in seen:
        seen.add(key)
        target.append(clean)


def build_relaxed_tsquery_expression(query: str, *, max_terms: int = 24) -> str:
    """Build a stopword-filtered ``OR`` PostgreSQL tsquery string from natural-language text."""
    raw_tokens = _WORD_TOKEN_RE.findall((query or "").lower())
    if not raw_tokens:
        return ""

    kept: List[str] = []
    seen: set[str] = set()
    limit = max(1, min(48, int(max_terms)))

    for tok in raw_tokens:
        if len(kept) >= limit:
            break
        if tok in _STOPWORDS and not tok.isdigit():
            continue
        if len(tok) == 1 and not tok.isdigit():
            continue
        if tok not in seen:
            seen.add(tok)
            kept.append(tok)
        synonym = _RELAXED_SYNONYMS.get(tok)
        if synonym and synonym not in seen and len(kept) < limit:
            seen.add(synonym)
            kept.append(synonym)

    return " | ".join(kept)


def _expand_article_variants(
    num_str: str,
    *,
    is_family_code: bool,
    is_civil_code: bool,
    phrases: List[str],
    phrase_seen: set[str],
    meta_vals: List[str],
    meta_seen: set[str],
    phrase_cap: int,
    meta_cap: int,
) -> None:
    _append_unique(phrases, phrase_seen, f"Article {num_str}", cap=phrase_cap)
    _append_unique(phrases, phrase_seen, f"Art {num_str}", cap=phrase_cap)

    num_int = int(num_str) if num_str.isdigit() else 0
    if is_family_code and not is_civil_code:
        _append_unique(meta_vals, meta_seen, f"EO209-ART{num_str}", cap=meta_cap)
    elif is_civil_code and not is_family_code:
        _append_unique(meta_vals, meta_seen, f"RA386-ART{num_str}", cap=meta_cap)
    else:
        _append_unique(meta_vals, meta_seen, f"RA386-ART{num_str}", cap=meta_cap)
        if 1 <= num_int <= 257:
            _append_unique(meta_vals, meta_seen, f"EO209-ART{num_str}", cap=meta_cap)

    _append_unique(meta_vals, meta_seen, f"ART{num_str}", cap=meta_cap)
    _append_unique(meta_vals, meta_seen, f"Article {num_str}", cap=meta_cap)
    _append_unique(meta_vals, meta_seen, f"Art. {num_str}", cap=meta_cap)
    _append_unique(meta_vals, meta_seen, num_str, cap=meta_cap)


def _extract_legal_citations(
    query: str,
    *,
    phrases: List[str],
    phrase_seen: set[str],
    meta_vals: List[str],
    meta_seen: set[str],
    phrase_cap: int,
    meta_cap: int,
) -> None:
    normalized = _normalize_thousands(query)
    has_family = bool(_FAMILY_CODE_HINT_RE.search(normalized))
    has_civil = bool(_CIVIL_CODE_HINT_RE.search(normalized))

    article_nums: List[str] = []
    for match in _ARTICLE_PREFIX_RE.finditer(normalized):
        sub = normalized[match.end() :]
        num_m = re.match(r"^(\d{1,4})\b", sub)
        if not num_m:
            continue
        first = num_m.group(1)
        article_nums.append(first)
        prev_int = int(first)
        pos = num_m.end()
        while pos < len(sub):
            chain_m = _ARTICLE_CHAIN_RE.match(sub[pos:])
            if not chain_m:
                break
            sep = chain_m.group("sep").strip()
            nxt_str = chain_m.group("num")
            nxt_int = int(nxt_str)
            if _RANGE_SEP_RE.match(sep) and prev_int < nxt_int <= prev_int + _MAX_ARTICLE_RANGE_SPAN:
                for val in range(prev_int + 1, nxt_int + 1):
                    article_nums.append(str(val))
            else:
                article_nums.append(nxt_str)
            prev_int = nxt_int
            pos += chain_m.end()

    for match in _ARTICLE_POSTFIX_RE.finditer(normalized):
        num_str = match.group(1)
        prefix_ctx = normalized[max(0, match.start() - 32) : match.start()]
        if _POSTFIX_STATUTE_GUARD_RE.search(prefix_ctx) or int(num_str) in _ENACTMENT_YEARS:
            continue
        article_nums.append(num_str)

    for num_str in dict.fromkeys(article_nums):
        _expand_article_variants(
            num_str,
            is_family_code=has_family,
            is_civil_code=has_civil,
            phrases=phrases,
            phrase_seen=phrase_seen,
            meta_vals=meta_vals,
            meta_seen=meta_seen,
            phrase_cap=phrase_cap,
            meta_cap=meta_cap,
        )

    for match in _SECTION_RE.finditer(normalized):
        sec_num = match.group(1)
        _append_unique(phrases, phrase_seen, f"Section {sec_num}", cap=phrase_cap)
        _append_unique(phrases, phrase_seen, f"Sec {sec_num}", cap=phrase_cap)
        _append_unique(meta_vals, meta_seen, f"Section {sec_num}", cap=meta_cap)
        _append_unique(meta_vals, meta_seen, f"Sec. {sec_num}", cap=meta_cap)
        _append_unique(meta_vals, meta_seen, sec_num, cap=meta_cap)

    for match in _STATUTE_RE.finditer(normalized):
        kind_raw = re.sub(r"[^a-z]", "", match.group("kind").lower())
        num = match.group("num")
        prefix_map = {
            "republicact": ("RA", "Republic Act"),
            "ra": ("RA", "Republic Act"),
            "executiveorder": ("EO", "Executive Order"),
            "eo": ("EO", "Executive Order"),
            "presidentialdecree": ("PD", "Presidential Decree"),
            "pd": ("PD", "Presidential Decree"),
            "bataspambansa": ("BP", "Batas Pambansa"),
            "bp": ("BP", "Batas Pambansa"),
        }
        abbr, full_label = prefix_map.get(kind_raw, ("", ""))
        if abbr:
            _append_unique(phrases, phrase_seen, f"{abbr} {num}", cap=phrase_cap)
            _append_unique(phrases, phrase_seen, f"{full_label} {num}", cap=phrase_cap)
            _append_unique(meta_vals, meta_seen, f"{abbr}{num}", cap=meta_cap)
            _append_unique(meta_vals, meta_seen, f"{abbr} {num}", cap=meta_cap)

    for match in _DOCKET_RE.finditer(normalized):
        prefix_clean = re.sub(r"[^A-Za-z]", "", match.group("prefix")).upper()
        raw_num = match.group("num").upper()
        dotted = ".".join(prefix_clean) + "."
        expanded_nums: List[str] = [raw_num]
        range_m = re.match(r"^([A-Z]{0,4}-?)(\d+)-(\d+)$", raw_num)
        if range_m:
            lead, start_s, end_s = range_m.groups()
            if len(end_s) <= len(start_s):
                end_full = start_s[: len(start_s) - len(end_s)] + end_s
                start_i, end_i = int(start_s), int(end_full)
                if 0 < end_i - start_i <= _MAX_DOCKET_RANGE_SPAN:
                    expanded_nums = [f"{lead}{n}" for n in range(start_i, end_i + 1)]
        for item in expanded_nums:
            _append_unique(phrases, phrase_seen, f"{prefix_clean} No {item}", cap=phrase_cap)
            _append_unique(phrases, phrase_seen, f"{prefix_clean} {item}", cap=phrase_cap)
            _append_unique(meta_vals, meta_seen, f"{dotted} No. {item}", cap=meta_cap)
            _append_unique(meta_vals, meta_seen, f"{prefix_clean}-{item}", cap=meta_cap)
            _append_unique(meta_vals, meta_seen, item, cap=meta_cap)


def _extract_codes_and_ids(
    query: str,
    *,
    phrases: List[str],
    phrase_seen: set[str],
    meta_vals: List[str],
    meta_seen: set[str],
    phrase_cap: int,
    meta_cap: int,
) -> None:
    for match in _CODE_ID_RE.finditer(query):
        code = match.group(1).strip()
        _append_unique(phrases, phrase_seen, code, cap=phrase_cap)
        _append_unique(meta_vals, meta_seen, code, cap=meta_cap)
        if "-" in code:
            _append_unique(phrases, phrase_seen, code.replace("-", " "), cap=phrase_cap)


def _extract_custom_patterns(
    query: str,
    rules: Sequence[Any],
    *,
    phrases: List[str],
    phrase_seen: set[str],
    meta_vals: List[str],
    meta_seen: set[str],
    phrase_cap: int,
    meta_cap: int,
) -> None:
    for rule in rules:
        pattern = rule.get("pattern") if isinstance(rule, dict) else getattr(rule, "pattern", None)
        if not pattern:
            continue
        try:
            compiled = validate_safe_regex(str(pattern))
        except ValueError:
            continue
        for match in compiled.finditer(query):
            val = match.group(1) if match.lastindex else match.group(0)
            clean = (val or "").strip()
            if clean:
                _append_unique(phrases, phrase_seen, clean, cap=phrase_cap)
                _append_unique(meta_vals, meta_seen, clean, cap=meta_cap)


def extract_exact_terms(
    query: str,
    config: Optional[ExactMatchConfig | Dict[str, Any]],
) -> ExactLookupTerms:
    """Extract canonical exact-match text phrases and metadata lookup keys from a query."""
    if not query or not config:
        return ExactLookupTerms(phrase_terms=[], metadata_values=[])

    cfg = (
        config
        if isinstance(config, ExactMatchConfig)
        else ExactMatchConfig.model_validate(config)
    )
    if not cfg.enabled or cfg.weight <= 0.0:
        return ExactLookupTerms(phrase_terms=[], metadata_values=[])

    phrase_cap = cfg.max_terms
    meta_cap = max(cfg.max_terms * 3, 24)
    phrases: List[str] = []
    meta_vals: List[str] = []
    phrase_seen: set[str] = set()
    meta_seen: set[str] = set()

    presets = set(cfg.presets or [])
    if "legal_citations" in presets:
        _extract_legal_citations(
            query,
            phrases=phrases,
            phrase_seen=phrase_seen,
            meta_vals=meta_vals,
            meta_seen=meta_seen,
            phrase_cap=phrase_cap,
            meta_cap=meta_cap,
        )
    if "codes_and_ids" in presets:
        _extract_codes_and_ids(
            query,
            phrases=phrases,
            phrase_seen=phrase_seen,
            meta_vals=meta_vals,
            meta_seen=meta_seen,
            phrase_cap=phrase_cap,
            meta_cap=meta_cap,
        )
    if cfg.custom_patterns:
        _extract_custom_patterns(
            query,
            cfg.custom_patterns,
            phrases=phrases,
            phrase_seen=phrase_seen,
            meta_vals=meta_vals,
            meta_seen=meta_seen,
            phrase_cap=phrase_cap,
            meta_cap=meta_cap,
        )

    return ExactLookupTerms(phrase_terms=phrases, metadata_values=meta_vals)
