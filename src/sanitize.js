// Inline sanitizer — port of x-article-to-kobo/src/content/sanitize.js to
// linkedom nodes. nodeType constants inlined (linkedom may not export Node).

import { esc } from "./util.js";

const INLINE_TAGS = {
  A: "a",
  B: "strong",
  STRONG: "strong",
  I: "em",
  EM: "em",
  U: "u",
  S: "s",
  STRIKE: "s",
  DEL: "s",
  CODE: "code",
  MARK: "mark",
  SUP: "sup",
  SUB: "sub",
  BR: "br",
};

function isSafeHref(href) {
  if (!href) return false;
  const v = href.trim().toLowerCase();
  return (
    v.startsWith("http://") ||
    v.startsWith("https://") ||
    v.startsWith("mailto:") ||
    v.startsWith("/")
  );
}

function resolveHref(anchor) {
  const raw = anchor.getAttribute("href") || "";
  const text = (anchor.textContent || "").trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (raw.startsWith("/")) return "https://x.com" + raw;
  return raw;
}

function serializeNode(node, out) {
  if (node.nodeType === 3) {
    out.push(esc(node.nodeValue));
    return;
  }
  if (node.nodeType !== 1) return;

  const tag = node.tagName.toUpperCase();

  if (tag === "IMG") {
    const alt = node.getAttribute("alt");
    if (alt) out.push(esc(alt));
    return;
  }

  const mapped = INLINE_TAGS[tag];

  if (mapped === "br") {
    out.push("<br>");
    return;
  }

  if (mapped === "a") {
    const href = resolveHref(node);
    if (isSafeHref(href)) {
      out.push(`<a href="${esc(href)}">`);
      for (const child of node.childNodes) serializeNode(child, out);
      out.push("</a>");
      return;
    }
    for (const child of node.childNodes) serializeNode(child, out);
    return;
  }

  if (mapped) {
    out.push(`<${mapped}>`);
    for (const child of node.childNodes) serializeNode(child, out);
    out.push(`</${mapped}>`);
    return;
  }

  for (const child of node.childNodes) serializeNode(child, out);
}

export function sanitizeInline(el) {
  if (!el) return "";
  const out = [];
  for (const child of el.childNodes) serializeNode(child, out);
  return out.join("").replace(/\s+\n/g, "\n").trim();
}
