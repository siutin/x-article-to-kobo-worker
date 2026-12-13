// EPUB generator — port of the EPUB half of x-article-to-kobo/src/shared/convert.js.
// Same markup, same CSS, same layout rules; only the image model changed
// (bytes + sniffed ext instead of blob/dataUrl/dims).

import JSZip from "jszip";
import { esc } from "./util.js";
import {
  NON_WINANSI,
  fetchCjkFontBytes,
  subsetFont,
  usedCodepoints,
} from "./cjk-font.js";

const xhtmlInline = (html) =>
  String(html || "").replace(/\s*<br\s*\/?>\s*/gi, "<br/>");

const trimEdgeBreaks = (html) =>
  String(html || "")
    .replace(/^\s*(?:<br\s*\/?>\s*)+/i, "")
    .replace(/(?:\s*<br\s*\/?>)+\s*$/i, "")
    .trim();

const collapseBreaks = (html) =>
  xhtmlInline(trimEdgeBreaks(html)).replace(/(?:<br\/>){2,}/gi, "<br/>");

function splitBreakParagraphs(html) {
  return trimEdgeBreaks(html)
    .split(/(?:\s*<br\s*\/?>\s*){2,}/i)
    .map((part) => xhtmlInline(part).trim())
    .filter(Boolean);
}

const bylineText = (article) => {
  const b = article.byline;
  if (!b) return "";
  return b.handle ? `${b.name} (${b.handle})` : b.name;
};

const hasVisibleText = (html) =>
  !!xhtmlInline(html).replace(/<br\s*\/?>/g, "").trim();

function visibleSegments(article) {
  return (article.segments || [])
    .filter((seg) => {
      switch (seg.type) {
        case "text":
        case "heading":
        case "quote":
          return hasVisibleText(seg.html);
        case "list":
          return (seg.items || []).some(hasVisibleText);
        default:
          return true;
      }
    })
    .map((seg) =>
      seg.type === "list"
        ? Object.assign({}, seg, { items: seg.items.filter(hasVisibleText) })
        : seg
    );
}

// Styled for 6" e-ink (Kobo): no background fills — large low-contrast fills
// dither to gray slabs on e-ink, so blocks are cued by borders alone. When a
// CJK font is embedded, it sits after the latin faces as a per-glyph fallback.
const EPUB_CSS = (cjk) => `
${cjk ? '@font-face { font-family: "XATK CJK"; src: url("fonts/cjk.otf"); }\n' : ""}body { font-family: Georgia, "Times New Roman"${cjk ? ', "XATK CJK"' : ""}, serif; margin: 0; line-height: 1.55; color: #111; text-indent: 0; }
h1.title { font-size: 1.5em; margin-bottom: 0.2em; }
p.byline { color: #555; font-size: 0.9em; margin-top: 0; }
p.source { font-size: 0.8em; word-wrap: break-word; overflow-wrap: break-word; }
p.source a { color: #1d9bf0; }
h1,h2,h3,h4,h5,h6 { font-family: Helvetica, Arial${cjk ? ', "XATK CJK"' : ""}, sans-serif; line-height: 1.25; }
p { margin: 0 0 0.9em 0; text-indent: 0; orphans: 2; widows: 2; }
blockquote { margin: 1em 0; padding: 0.4em 1em; border-left: 3px solid #1d9bf0; color: #333; }
pre { border: 1px solid #999; padding: 0.7em; font-family: "Courier New"${cjk ? ', "XATK CJK"' : ""}, monospace; font-size: 0.85em; white-space: pre-wrap; word-wrap: break-word; }
code { font-family: "Courier New"${cjk ? ', "XATK CJK"' : ""}, monospace; font-size: 0.9em; }
figure { margin: 1em 0; text-align: center; }
figure img { max-width: 100%; height: auto; }
figcaption { font-size: 0.8em; color: #666; margin-top: 0.3em; }
div.math { font-style: italic; color: #333; margin: 0.8em 0; padding: 0.5em; }
div.math.display { text-align: center; }
hr { border: none; border-top: 1px solid #999; margin: 1.5em 0; }
`;

function segmentsToXhtml(article, images) {
  const parts = [];
  const imgIds = new Map(); // url -> href

  if (article.coverUrl && images.get(article.coverUrl)) {
    const cover = images.get(article.coverUrl);
    imgIds.set(article.coverUrl, `images/cover.${cover.ext}`);
    parts.push(`<figure><img src="images/cover.${cover.ext}" alt="cover"/></figure>`);
  }

  let imgN = 0;
  for (const seg of visibleSegments(article)) {
    switch (seg.type) {
      case "heading": {
        const lvl = Math.min(6, Math.max(1, seg.level || 2));
        const html = collapseBreaks(seg.html);
        if (html) parts.push(`<h${lvl}>${html}</h${lvl}>`);
        break;
      }
      case "text":
        for (const part of splitBreakParagraphs(seg.html)) {
          parts.push(`<p>${part}</p>`);
        }
        break;
      case "list": {
        const tag = seg.ordered ? "ol" : "ul";
        const items = seg.items
          .map((i) => collapseBreaks(i))
          .filter(Boolean)
          .map((i) => `<li>${i}</li>`)
          .join("");
        if (items) parts.push(`<${tag}>${items}</${tag}>`);
        break;
      }
      case "quote": {
        const paras = splitBreakParagraphs(seg.html)
          .map((part) => `<p>${part}</p>`)
          .join("");
        if (paras) parts.push(`<blockquote>${paras}</blockquote>`);
        break;
      }
      case "code":
        parts.push(
          `<pre><code${seg.language ? ` class="language-${esc(seg.language)}"` : ""}>${esc(seg.text)}</code></pre>`
        );
        break;
      case "math":
        parts.push(
          `<div class="math ${seg.display === "block" ? "display" : ""}">${esc(seg.tex)}</div>`
        );
        break;
      case "image": {
        const fetched = images.get(seg.src);
        if (!fetched) break;
        let href;
        if (seg.src === article.coverUrl && imgIds.has(seg.src)) {
          href = imgIds.get(seg.src);
        } else {
          imgN += 1;
          href = `images/img${imgN}.${fetched.ext}`;
          imgIds.set(seg.src, href);
        }
        const alt = seg.alt ? `<figcaption>${esc(seg.alt)}</figcaption>` : "";
        parts.push(
          `<figure><img src="${href}" alt="${esc(seg.alt || "image")}"/>${alt}</figure>`
        );
        break;
      }
      case "separator":
        parts.push("<hr/>");
        break;
      default:
        break;
    }
  }
  return { body: parts.join("\n"), imgIds };
}

// Dominant-script guess for dc:language — Kobo uses it for CJK line-breaking.
function detectLang(article) {
  const s = JSON.stringify(article);
  let han = 0,
    kana = 0,
    hangul = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c >= 0x4e00 && c <= 0x9fff) han++;
    else if (c >= 0x3040 && c <= 0x30ff) kana++;
    else if (c >= 0xac00 && c <= 0xd7af) hangul++;
  }
  if (hangul > han + kana) return "ko";
  if (kana > 0 && kana >= han * 0.2) return "ja";
  if (han > 0) return "zh";
  return "en";
}

// article: {url,title,byline,publishedAt,coverUrl,segments}; images: fetchImages() result.
// Returns { bytes: Uint8Array, fetchedImages: n }.
export async function buildEpub(article, images) {
  const { body, imgIds } = segmentsToXhtml(article, images);
  const byline = bylineText(article);
  const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const uid = `urn:x-article-to-kobo:${Date.now()}`;

  // Embed a CJK font subset when the article needs it — Kobos without CJK
  // system fonts render tofu otherwise. Font failure degrades gracefully.
  const allText = JSON.stringify(article);
  let font = null;
  if (NON_WINANSI.test(allText)) {
    try {
      const fontBytes = await fetchCjkFontBytes();
      if (fontBytes) font = subsetFont(fontBytes, usedCodepoints(allText));
    } catch (e) {
      console.warn("CJK font embed failed:", e);
    }
  }

  const manifestImgs = [...imgIds.entries()]
    .map(([url, href]) => {
      const id =
        href === `images/cover.${images.get(url).ext}`
          ? "cover-img"
          : href.replace(/^images\/|\..+$/g, "");
      const coverProp = url === article.coverUrl ? ' properties="cover-image"' : "";
      return `<item id="${id}" href="${href}" media-type="${images.get(url).mime}"${coverProp}/>`;
    })
    .join("\n    ");

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${esc(article.url || uid)}</dc:identifier>
    <dc:title>${esc(article.title)}</dc:title>
    ${byline ? `<dc:creator>${esc(byline)}</dc:creator>` : ""}
    <dc:language>${detectLang(article)}</dc:language>
    <dc:source>${esc(article.url || "")}</dc:source>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="content" href="content.xhtml" media-type="application/xhtml+xml"/>
    ${font ? '<item id="font-cjk" href="fonts/cjk.otf" media-type="font/otf"/>' : ""}
    ${manifestImgs}
  </manifest>
  <spine toc="ncx">
    <itemref idref="content"/>
  </spine>
</package>`;

  const contentXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
  <title>${esc(article.title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1 class="title">${esc(article.title)}</h1>
  ${byline ? `<p class="byline">${esc(byline)}${article.publishedAt ? ` · ${esc(String(article.publishedAt).slice(0, 10))}` : ""}</p>` : ""}
  <p class="source"><a href="${esc(article.url || "")}">${esc(article.url || "")}</a></p>
  <hr/>
${body}
</body>
</html>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${esc(article.title)}</title></head>
<body><nav epub:type="toc"><ol><li><a href="content.xhtml">${esc(article.title)}</a></li></ol></nav></body>
</html>`;

  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${esc(article.url || uid)}"/></head>
  <docTitle><text>${esc(article.title)}</text></docTitle>
  <navMap><navPoint id="n1" playOrder="1"><navLabel><text>${esc(article.title)}</text></navLabel><content src="content.xhtml"/></navPoint></navMap>
</ncx>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", containerXml);
  zip.file("OEBPS/content.opf", opf);
  zip.file("OEBPS/style.css", EPUB_CSS(!!font));
  if (font) zip.file("OEBPS/fonts/cjk.otf", font, { binary: true });
  zip.file("OEBPS/content.xhtml", contentXhtml);
  zip.file("OEBPS/nav.xhtml", navXhtml);
  zip.file("OEBPS/toc.ncx", ncx);

  for (const [url, href] of imgIds) {
    const fetched = images.get(url);
    if (fetched) zip.file(`OEBPS/${href}`, fetched.bytes, { binary: true });
  }

  const bytes = await zip.generateAsync({
    type: "uint8array",
    mimeType: "application/epub+zip",
    compression: "DEFLATE",
  });
  return { bytes, fetchedImages: imgIds.size };
}
