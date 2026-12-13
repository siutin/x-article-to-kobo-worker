// Article extractor — port of the "semantic" (server-rendered) flavor of
// x-article-to-kobo/src/content/extractor.js + the meta fallbacks from
// detector.js. Runs on a linkedom parse of the raw fetched HTML; X serves
// the full article body SSR (logged-out view), which is the only flavor
// reachable without a session anyway.

import { parseHTML } from "linkedom";
import { sanitizeInline } from "./sanitize.js";
import { isFillerText, normalizeForCompare } from "./util.js";

const text = (el) => (el && el.textContent != null ? String(el.textContent) : "");

// Tags whose entire subtree is skipped.
const SEM_SKIP = new Set([
  "STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "IFRAME",
  "SELECT", "TEXTAREA", "FORM", "NAV", "FOOTER", "HEADER",
]);

function* walkElements(root) {
  const kids = root.children ? Array.from(root.children) : [];
  for (const c of kids) {
    yield c;
    yield* walkElements(c);
  }
}

function markSubtree(el, seen) {
  seen.add(el);
  el.querySelectorAll("*").forEach((n) => seen.add(n));
}

const nl2br = (html) => html.replace(/\n/g, "<br>");

function upgradeImageUrl(src) {
  try {
    const u = new URL(src);
    if (/pbs\.twimg\.com\/media\//.test(u.href)) {
      u.searchParams.set("name", "orig");
    }
    return u.href;
  } catch (_) {
    return src;
  }
}

// KaTeX markup carries the LaTeX source in an <annotation> element.
function pushMath(el, segments) {
  el.querySelectorAll(".katex").forEach((span) => {
    const ann = span.querySelector('annotation[encoding="application/x-tex"]');
    const mathNode = span.querySelector("math");
    const display =
      mathNode && mathNode.getAttribute("display") === "block"
        ? "block"
        : "inline";
    const tex = ann ? (ann.textContent || "").trim() : (span.textContent || "").trim();
    if (tex) segments.push({ type: "math", tex, display });
  });
}

function extractSemantic(container) {
  const segments = [];
  const seen = new WeakSet();

  for (const el of walkElements(container)) {
    if (seen.has(el)) continue;
    const tag = el.tagName.toUpperCase();

    if (SEM_SKIP.has(tag)) {
      markSubtree(el, seen);
      continue;
    }

    if (tag === "PRE") {
      markSubtree(el, seen);
      const codeEl = el.querySelector("code") || el;
      const cls = codeEl.className || el.className || "";
      const language = /language-([\w-]+)/.exec(cls)?.[1] || "";
      const t = (codeEl.textContent || "").replace(/\s+$/, "");
      if (t) segments.push({ type: "code", language, text: t });
      continue;
    }

    if (tag === "UL" || tag === "OL") {
      markSubtree(el, seen);
      const items = Array.from(el.children)
        .filter((c) => c.tagName.toUpperCase() === "LI")
        .map((li) => nl2br(sanitizeInline(li)))
        .filter(Boolean);
      if (items.length) segments.push({ type: "list", ordered: tag === "OL", items });
      continue;
    }

    if (tag === "BLOCKQUOTE") {
      markSubtree(el, seen);
      const html = nl2br(sanitizeInline(el));
      if (html) segments.push({ type: "quote", html });
      continue;
    }

    if (/^H[1-6]$/.test(tag)) {
      markSubtree(el, seen);
      const level = Number(tag.slice(1));
      const clone = el.cloneNode(true);
      clone.querySelectorAll(".katex").forEach((n) => n.remove());
      const html = sanitizeInline(clone);
      if (html) segments.push({ type: "heading", level, html });
      pushMath(el, segments);
      continue;
    }

    if (tag === "IMG") {
      seen.add(el);
      const src = el.getAttribute("src") || "";
      if (!src) continue;
      const parentLink = el.closest("a");
      const linkHref = parentLink ? parentLink.getAttribute("href") || "" : "";
      const linkSrc = /pbs\.twimg\.com\/media\//.test(linkHref) ? linkHref : null;
      const isMedia =
        /pbs\.twimg\.com\/media\//.test(src) || !!linkSrc || !!el.closest("figure");
      if (!isMedia) continue; // avatars, emoji, UI chrome
      const fig = el.closest("figure");
      const cap = fig && fig.querySelector("figcaption");
      segments.push({
        type: "image",
        src: upgradeImageUrl(linkSrc || src),
        alt: el.getAttribute("alt") || (cap ? text(cap).trim() : ""),
      });
      continue;
    }

    if (tag === "HR") {
      seen.add(el);
      segments.push({ type: "separator" });
      continue;
    }

    if (tag === "P") {
      if (el.querySelector(".katex")) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll(".katex").forEach((n) => n.remove());
        const html = nl2br(sanitizeInline(clone));
        if (html && !isFillerText(text(clone).trim())) {
          segments.push({ type: "text", html });
        }
        pushMath(el, segments);
        continue;
      }
      const html = nl2br(sanitizeInline(el));
      if (html && !isFillerText(text(el).trim())) {
        segments.push({ type: "text", html });
      }
      continue;
    }

    // Everything else — descend.
  }

  return dedupeCodeEcho(segments);
}

// Same "plain-text echo of the next code block" guard as the extension.
function dedupeCodeEcho(segments) {
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    const cur = segments[i];
    const next = segments[i + 1];
    if (cur && cur.type === "text" && next && next.type === "code") {
      const textNorm = normalizeForCompare(
        String(cur.html || "").replace(/<[^>]*>/g, " ")
      );
      const codeNorm = normalizeForCompare(next.text);
      const langCode = normalizeForCompare((next.language || "") + " " + next.text);
      if (textNorm === codeNorm || textNorm === langCode) continue;
    }
    out.push(cur);
  }
  return out;
}

function cleanDocTitle(t) {
  return String(t || "")
    .replace(/\s*\|\s*[^|]*\(@[A-Za-z0-9_]+\)\s*on X\s*$/i, "")
    .replace(/\s*\|\s*X\s*$/i, "")
    .replace(/\s*on X\s*$/i, "")
    .trim();
}

function decodeEntities(s) {
  return String(s == null ? "" : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function extractArticle(html) {
  const { document } = parseHTML(html);
  const meta = (sel) => {
    const m = document.querySelector(sel);
    const v = m && m.getAttribute("content");
    return v && v.trim() ? decodeEntities(v.trim()) : null;
  };

  const container =
    document.querySelector("[data-article-body-html]") ||
    document.querySelector("div.x-article-body");
  if (!container) {
    return { ok: false, error: "no-article-body", title: meta('meta[property="og:title"]') };
  }

  const title =
    meta('meta[property="og:title"]') ||
    text(document.querySelector("h1.font-article")).trim() ||
    text(document.querySelector('[data-testid="twitter-article-title"]')).trim() ||
    cleanDocTitle(document.title);

  const authorName = meta('meta[name="author"]');
  const creator = meta('meta[name="twitter:creator"]');
  const byline = authorName ? { name: authorName, handle: creator || null } : null;

  const publishedAt =
    meta('meta[property="article:published_time"]') ||
    (document.querySelector("time[datetime]") || {}).getAttribute?.("datetime") ||
    null;

  return {
    ok: true,
    article: {
      url: meta('meta[property="og:url"]') || null,
      title,
      byline,
      publishedAt,
      coverUrl: meta('meta[property="og:image"]'),
      segments: extractSemantic(container),
    },
  };
}
