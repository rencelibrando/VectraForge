/**
 * Allowlist HTML sanitizer for client-rendered DOCX previews (mammoth output).
 *
 * Strips executable elements (script, iframe, object, embed, style, form),
 * inline event handlers (on*), and unsafe URI schemes (javascript:, vbscript:,
 * non-image data: URIs) before rendering preview markup.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "sup",
  "sub",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
  "img",
]);

const STRIP_WITH_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "noscript",
  "svg",
  "math",
]);

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  a: new Set(["href", "title", "target", "rel"]),
  img: new Set(["src", "alt", "title", "width", "height"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
};

const SAFE_HREF_RE = /^(https?:|mailto:|tel:|#|\/)/i;
const SAFE_IMG_SRC_RE = /^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i;

function isSafeUrl(attrName: string, rawValue: string): boolean {
  const cleaned = rawValue.replace(/[\u0000-\u0020]+/g, "").trim();
  if (!cleaned) return false;
  if (attrName === "href") {
    return SAFE_HREF_RE.test(cleaned);
  }
  if (attrName === "src") {
    return SAFE_IMG_SRC_RE.test(cleaned);
  }
  return false;
}

/**
 * Fallback regex sanitizer for non-DOM environments (Node unit tests / SSR).
 */
function sanitizeHtmlFallback(rawHtml: string): string {
  let out = String(rawHtml || "");
  out = out.replace(/<(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/<(script|style|iframe|object|embed|svg|math)[^>]*\/?>/gi, "");
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(/\s+(href|src)\s*=\s*("([^"]*)"|'([^']*)')/gi, (match, attr, _quoted, dq, sq) => {
    const val = dq ?? sq ?? "";
    return isSafeUrl(String(attr).toLowerCase(), val) ? match : "";
  });
  return out;
}

/**
 * Sanitize mammoth-generated DOCX HTML safely using DOMParser when in browser.
 */
export function sanitizePreviewHtml(rawHtml: string): string {
  if (!rawHtml) return "";

  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return sanitizeHtmlFallback(rawHtml);
  }

  const doc = new DOMParser().parseFromString(rawHtml, "text/html");

  const cleanNode = (node: Node): void => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.COMMENT_NODE) {
        node.removeChild(child);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) {
        continue;
      }

      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (STRIP_WITH_CONTENT_TAGS.has(tag)) {
        node.removeChild(el);
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        cleanNode(el);
        while (el.firstChild) {
          node.insertBefore(el.firstChild, el);
        }
        node.removeChild(el);
        continue;
      }

      const allowedAttrs = ALLOWED_ATTRS_BY_TAG[tag];
      for (const attr of Array.from(el.attributes)) {
        const attrName = attr.name.toLowerCase();
        if (!allowedAttrs || !allowedAttrs.has(attrName)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if ((attrName === "href" || attrName === "src") && !isSafeUrl(attrName, attr.value)) {
          el.removeAttribute(attr.name);
        }
      }

      if (tag === "a") {
        if (el.getAttribute("href")) {
          el.setAttribute("rel", "noopener noreferrer nofollow");
          el.setAttribute("target", "_blank");
        } else {
          el.removeAttribute("target");
          el.removeAttribute("rel");
        }
      }

      cleanNode(el);
    }
  };

  cleanNode(doc.body);
  return doc.body.innerHTML;
}
