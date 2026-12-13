// PDF generator — pdf-lib port of the pdfmake half of convert.js. Renders
// the same segment stream to A4. Standard Helvetica/Courier for WinAnsi
// text; any run containing other characters (CJK, emoji, …) is drawn with
// an embedded Noto Sans CJK subset (hb-subset wasm) fetched at request
// time. Limitations
// vs the extension version: links render styled but not clickable, CJK
// has a single weight (bold headings render regular).

import { PDFDocument, StandardFonts, rgb, PDFName } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { parseHTML } from "linkedom";
import {
  NON_WINANSI,
  fetchCjkFontBytes,
  subsetFont,
  usedCodepoints,
} from "./cjk-font.js";

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 50;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = MARGIN;
const TOP = PAGE_H - MARGIN;

const cp1252 = (s) =>
  String(s ?? "").replace(new RegExp(NON_WINANSI.source, "g"), "?");

async function loadCjkFont(doc, text) {
  try {
    const bytes = await fetchCjkFontBytes();
    if (!bytes) return null;
    const subset = subsetFont(bytes, usedCodepoints(text));
    return await doc.embedFont(subset, { subset: false });
  } catch (e) {
    console.warn("CJK font load failed:", e);
    throw new Error(`cjk-font: ${e && e.message ? e.message : e}`);
  }
}

// pdf-lib's isCFF check reads font.cff, which @pdf-lib/fontkit only exposes
// as font["CFF "] — so OpenType-CFF fonts are declared CIDFontType2/FontFile2
// (TrueType) while the stream is really an OTTO sfnt. Poppler warns and
// stricter readers may reject it; rewrite the declared types after flush.
function fixCffDeclaration(doc, font) {
  try {
    const ctx = doc.context;
    const fontDict = ctx.lookup(font.ref);
    const desc = ctx.lookup(fontDict.get(PDFName.of("DescendantFonts")));
    if (!desc) return;
    const cid = ctx.lookup(desc.get(0));
    cid.set(PDFName.of("Subtype"), PDFName.of("CIDFontType0"));
    const fd = ctx.lookup(cid.get(PDFName.of("FontDescriptor")));
    const ffRef = fd.get(PDFName.of("FontFile2"));
    if (!ffRef) return;
    fd.delete(PDFName.of("FontFile2"));
    fd.set(PDFName.of("FontFile3"), ffRef);
    ctx.lookup(ffRef).dict.set(PDFName.of("Subtype"), PDFName.of("OpenType"));
  } catch (_) {}
}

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
  // Returns {font, text} ready to draw — non-WinAnsi text goes to the CJK
  // font verbatim; everything else is cp1252-sanitized for the standard fonts.
  pickFont(text, style) {
    if (this.fonts.cjk && NON_WINANSI.test(text))
      return { font: this.fonts.cjk, text };
    return { font: this.font(style), text: cp1252(text) };
  }
  // Wrap styled runs into lines [{runs:[{text,style,font}],width}]; '\n' in runs = break.
  wrap(runs, size, width) {
    const lines = [];
    let line = { runs: [], width: 0 };
    const flush = () => {
      lines.push(line);
      line = { runs: [], width: 0 };
    };
    const emitWord = (word, style) => {
      const { font: f, text } = this.pickFont(word, style);
      const w = f.widthOfTextAtSize(text, size * (style.scale || 1));
      if (line.width + w > width && line.runs.length) flush();
      line.runs.push({ text, style, width: w, font: f });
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
        const f = r.font;
        const s = size * (r.style.scale || 1);
        const c = r.style.color || color;
        this.page.drawText(r.text, {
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
  doc.registerFontkit(fontkit);
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
    code: await doc.embedFont(StandardFonts.Courier),
    cjk: NON_WINANSI.test(JSON.stringify(article))
      ? await loadCjkFont(doc, JSON.stringify(article))
      : null,
  };
  const w = new Writer(doc, fonts);

  doc.setTitle(article.title || "X Article");
  const creator = article.byline
    ? `${article.byline.name}${article.byline.handle ? " " + article.byline.handle : ""}`
    : "x-article-to-kobo-worker";
  doc.setAuthor(creator);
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
          const { font: cf, text: ct } = w.pickFont(l, { code: true });
          w.page.drawText(ct, {
            x: MARGIN + 8,
            y: w.y,
            size,
            font: cf,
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

  await doc.flush();
  if (fonts.cjk) fixCffDeclaration(doc, fonts.cjk);
  const bytes = await doc.save();
  return { bytes, pages: pages.length };
}
