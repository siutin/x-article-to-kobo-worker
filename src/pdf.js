// PDF generator — pdf-lib port of the pdfmake half of convert.js. Renders
// the same segment stream to A4 with standard fonts. Limitations vs the
// extension version: WinAnsi charset only (non-Latin glyphs become '?'),
// links render styled but not clickable.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { parseHTML } from "linkedom";

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 50;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = MARGIN;
const TOP = PAGE_H - MARGIN;

// WinAnsi (cp1252-ish): latin-1 plus the extra punctuation pdf-lib's
// standard fonts can encode. Anything else would throw at draw time.
const CP1252_EXTRA =
  "\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152" +
  "\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161" +
  "\u203A\u0153\u017E\u0178\u00A0";
const cp1252 = (s) =>
  String(s ?? "").replace(
    new RegExp(`[^\\x20-\\x7E${CP1252_EXTRA}\\xA1-\\xFF\\n\\t]`, "g"),
    "?"
  );

// ---- inline runs ------------------------------------------------------------

const collapseBreaks = (html) =>
  String(html || "")
    .replace(/^\s*(?:<br\s*\/?>\s*)+/i, "")
    .replace(/(?:\s*<br\s*\/?>)+\s*$/i, "")
    .replace(/\s*<br\s*\/?>\s*/gi, "<br/>")
    .replace(/(?:<br\/>){2,}/gi, "<br/>")
    .trim();

// Parse sanitized inline HTML into styled runs via linkedom.
function htmlToRuns(html) {
  const { document } = parseHTML(`<div>${collapseBreaks(html)}</div>`);
  const root = document.documentElement;
  const runs = [];
  const push = (node, style) => {
    if (node.nodeType === 3) {
      if (node.nodeValue) runs.push({ text: node.nodeValue, style });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toUpperCase();
    if (tag === "BR") {
      runs.push({ text: "\n", style });
      return;
    }
    const s = Object.assign({}, style);
    if (tag === "A") {
      s.link = node.getAttribute("href") || null;
      s.underline = true;
      s.color = [0.02, 0.35, 0.85];
    } else if (tag === "STRONG" || tag === "B") {
      s.bold = true;
    } else if (tag === "EM" || tag === "I") {
      s.italic = true;
    } else if (tag === "CODE") {
      s.code = true;
    } else if (tag === "S") {
      s.strike = true;
    } else if (tag === "SUP") {
      s.raise = 0.35;
      s.scale = 0.72;
    } else if (tag === "SUB") {
      s.raise = -0.2;
      s.scale = 0.72;
    }
    for (const c of node.childNodes) push(c, s);
  };
  for (const c of root.childNodes) push(c, {});
  return runs;
}

// ---- writer -----------------------------------------------------------------

class Writer {
  constructor(doc, fonts) {
    this.doc = doc;
    this.fonts = fonts;
    this.page = doc.addPage([PAGE_W, PAGE_H]);
    this.y = TOP;
  }
  ensure(h) {
    if (this.y - h < BOTTOM) this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = TOP;
  }
  font(run) {
    if (run.code) return this.fonts.code;
    if (run.bold && run.italic) return this.fonts.boldItalic || this.fonts.bold;
    if (run.bold) return this.fonts.bold;
    if (run.italic) return this.fonts.italic;
    return this.fonts.regular;
  }
  // Wrap styled runs into lines [{runs:[{text,style}],width}]; '\n' in runs = break.
  wrap(runs, size, width) {
    const lines = [];
    let line = { runs: [], width: 0 };
    const flush = () => {
      lines.push(line);
      line = { runs: [], width: 0 };
    };
    const emitWord = (word, style) => {
      const f = this.font(style);
      const w = f.widthOfTextAtSize(cp1252(word), size * (style.scale || 1));
      if (line.width + w > width && line.runs.length) flush();
      line.runs.push({ text: word, style, width: w });
      line.width += w;
    };
    for (const run of runs) {
      for (const piece of run.text.split(/(\n)/)) {
        if (piece === "\n") {
          flush();
          continue;
        }
        if (!piece) continue;
        const words = piece.split(/(\s+)/);
        for (const word of words) {
          if (!word) continue;
          const isSpace = /^\s+$/.test(word);
          if (isSpace && !line.runs.length) continue; // drop leading space
          if (isSpace && line.width > width - 1) continue; // trailing space
          emitWord(word, run.style);
        }
      }
    }
    flush();
    return lines.filter((l) => l.runs.length);
  }
  drawLines(runs, opts = {}) {
    const size = opts.size || 11;
    const lead = opts.leading || size * 1.42;
    const x0 = MARGIN + (opts.indent || 0);
    const width = CONTENT_W - (opts.indent || 0);
    const color = opts.color || [0.07, 0.07, 0.07];
    const lines = this.wrap(runs, size, width);
    if (opts.before) this.y -= opts.before;
    for (const line of lines) {
      this.ensure(lead);
      this.y -= lead;
      let x = x0;
      for (const r of line.runs) {
        const f = this.font(r.style);
        const s = size * (r.style.scale || 1);
        const c = r.style.color || color;
        this.page.drawText(cp1252(r.text), {
          x,
          y: this.y + (r.style.raise || 0) * size,
          size: s,
          font: f,
          color: rgb(c[0], c[1], c[2]),
        });
        if (r.style.underline) {
          this.page.drawLine({
            start: { x, y: this.y - 1.5 },
            end: { x: x + r.width, y: this.y - 1.5 },
            thickness: 0.6,
            color: rgb(c[0], c[1], c[2]),
          });
        }
        if (r.style.strike) {
          this.page.drawLine({
            start: { x, y: this.y + s * 0.3 },
            end: { x: x + r.width, y: this.y + s * 0.3 },
            thickness: 0.5,
            color: rgb(c[0], c[1], c[2]),
          });
        }
        x += r.width;
      }
    }
    this.y -= opts.after || 0;
    return lines.length;
  }
  text(str, opts) {
    return this.drawLines([{ text: String(str ?? ""), style: {} }], opts);
  }
  rule() {
    this.ensure(20);
    this.y -= 12;
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: PAGE_W - MARGIN, y: this.y },
      thickness: 0.7,
      color: rgb(0.6, 0.6, 0.6),
    });
    this.y -= 10;
  }
}

const HEADING_SIZE = { 1: 19, 2: 16, 3: 13.5, 4: 12, 5: 11.5, 6: 11.5 };

async function embedImage(doc, fetched) {
  try {
    if (fetched.ext === "jpg") return await doc.embedJpg(fetched.bytes);
    if (fetched.ext === "png") return await doc.embedPng(fetched.bytes);
  } catch (_) {}
  return null; // gif/webp/svg/broken — pdf-lib standard embeds only
}

async function drawImage(doc, w, fetched, maxW, maxH, alt) {
  const img = await embedImage(doc, fetched);
  if (!img) return;
  const scale = Math.min(maxW / img.width, maxH / img.height, 1);
  const dw = img.width * scale;
  const dh = img.height * scale;
  w.ensure(dh + (alt ? 14 : 0) + 8);
  w.y -= dh;
  w.page.drawImage(img, {
    x: MARGIN + (CONTENT_W - dw) / 2,
    y: w.y,
    width: dw,
    height: dh,
  });
  if (alt) w.drawLines([{ text: alt, style: { italic: true } }], {
    size: 9,
    indent: 0,
    color: [0.4, 0.4, 0.4],
    before: 6,
  });
  w.y -= 8;
}

const textRuns = (html) => htmlToRuns(html);
const plainRuns = (str) => [{ text: String(str ?? ""), style: {} }];

// article: {url,title,byline,publishedAt,coverUrl,segments}; images: fetchImages() result.
// Returns { bytes: Uint8Array, pages: n }.
export async function buildPdf(article, images) {
  const doc = await PDFDocument.create();
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
    code: await doc.embedFont(StandardFonts.Courier),
  };
  const w = new Writer(doc, fonts);

  doc.setTitle(cp1252(article.title || "X Article"));
  const creator = article.byline
    ? `${article.byline.name}${article.byline.handle ? " " + article.byline.handle : ""}`
    : "x-article-to-kobo-worker";
  doc.setAuthor(cp1252(creator));
  doc.setProducer("x-article-to-kobo-worker (pdf-lib)");
  doc.setCreationDate(new Date());

  w.drawLines([{ text: article.title || "X Article", style: { bold: true } }], {
    size: 20,
    leading: 25,
  });
  if (creator) {
    w.drawLines(
      [
        { text: creator, style: { italic: true } },
        {
          text: article.publishedAt
            ? `  ·  ${String(article.publishedAt).slice(0, 10)}`
            : "",
          style: {},
        },
      ],
      { size: 10, color: [0.35, 0.35, 0.35], before: 8 }
    );
  }
  if (article.url) {
    w.drawLines(
      [{ text: article.url, style: { link: article.url, underline: true, color: [0.02, 0.35, 0.85] } }],
      { size: 8.5, color: [0.02, 0.35, 0.85], before: 6 }
    );
  }
  w.y -= 4;
  w.rule();

  if (article.coverUrl && images.get(article.coverUrl)) {
    await drawImage(doc, w, images.get(article.coverUrl), 400, 300, null);
  }

  for (const seg of article.segments || []) {
    switch (seg.type) {
      case "heading": {
        const lvl = Math.min(6, Math.max(1, seg.level || 2));
        w.drawLines(
          textRuns(seg.html).map((r) => ({
            text: r.text,
            style: Object.assign({ bold: true }, r.style),
          })),
          { size: HEADING_SIZE[lvl] || 12, leading: (HEADING_SIZE[lvl] || 12) * 1.3, before: 14, after: 2 }
        );
        break;
      }
      case "text":
        w.drawLines(textRuns(seg.html), { size: 11, before: 2, after: 8 });
        break;
      case "list":
        for (const [i, item] of (seg.items || []).entries()) {
          const bullet = seg.ordered ? `${i + 1}.  ` : "•  ";
          w.drawLines(
            [{ text: bullet, style: {} }, ...textRuns(item)],
            { size: 11, indent: 14, before: i === 0 ? 2 : 0, after: 4 }
          );
        }
        w.y -= 4;
        break;
      case "quote": {
        w.ensure(30);
        const topY = w.y;
        w.drawLines(
          textRuns(seg.html).map((r) => ({
            text: r.text,
            style: Object.assign({ italic: true }, r.style),
          })),
          { size: 10.5, indent: 16, color: [0.25, 0.25, 0.25], before: 2, after: 8 }
        );
        w.page.drawLine({
          start: { x: MARGIN + 6, y: topY + 4 },
          end: { x: MARGIN + 6, y: w.y + 4 },
          thickness: 2,
          color: rgb(0.11, 0.63, 0.95),
        });
        break;
      }
      case "code": {
        const lines = String(seg.text || "").split("\n");
        const size = 9;
        const lead = size * 1.3;
        w.y -= 4;
        for (const l of lines) {
          w.ensure(lead + 8);
          w.y -= lead;
          w.page.drawText(cp1252(l), {
            x: MARGIN + 8,
            y: w.y,
            size,
            font: fonts.code,
            color: rgb(0.12, 0.12, 0.12),
          });
        }
        w.y -= 10;
        break;
      }
      case "math":
        w.drawLines(plainRuns(seg.tex), {
          size: 10,
          color: [0.3, 0.3, 0.3],
          before: 4,
          after: 6,
        });
        break;
      case "image": {
        const fetched = images.get(seg.src);
        if (fetched) await drawImage(doc, w, fetched, 445, 420, seg.alt || null);
        break;
      }
      case "separator":
        w.rule();
        break;
      default:
        break;
    }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawText(String(i + 1), {
      x: PAGE_W / 2 - 4,
      y: 26,
      size: 9,
      font: fonts.regular,
      color: rgb(0.55, 0.55, 0.55),
    });
  });

  const bytes = await doc.save();
  return { bytes, pages: pages.length };
}
