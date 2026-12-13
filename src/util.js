// Shared helpers — ports of namespace.js / convert.js pieces with no DOM deps.

export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const esc = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

export function safeFilename(article, ext) {
  const base =
    String(article.title || "x-article")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .replace(/[^\p{L}\p{N} ._-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "") || "x-article";
  const d = article.publishedAt ? new Date(article.publishedAt) : new Date();
  const stamp = isNaN(d)
    ? new Date().toISOString().slice(0, 10)
    : d.toISOString().slice(0, 10);
  return `${base}-${stamp.replace(/-/g, "")}.${ext}`;
}

export const normalizeForCompare = (s) =>
  String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

export const isFillerText = (text) => {
  const t = String(text || "").trim();
  return t === "" || t === "\\n" || /^(\\n)+$/.test(t);
};
