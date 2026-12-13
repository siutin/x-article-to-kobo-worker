// Shared CJK font support for the PDF and EPUB builders. Noto Sans CJK SC
// (~16 MB OTF, covers zh/ja/ko) is fetched once per request, cached across
// requests via the Workers Cache API, and subset to the article's codepoints
// with hb-subset running as a CompiledWasm module (workerd forbids runtime
// compile). Produces a ~50 KB font with valid tables — pdf-lib's own
// subsetter emits fonts poppler can't read for large CJK fonts.

import hbSubsetWasm from "./harfbuzz-subset.wasm";

const CJK_FONT_URL =
  "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf";

// WinAnsi (cp1252-ish) coverage check: latin-1 plus the extra punctuation
// pdf-lib's standard fonts can encode. Anything else needs the CJK font.
const CP1252_EXTRA =
  "\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152" +
  "\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161" +
  "\u203A\u0153\u017E\u0178\u00A0";
export const NON_WINANSI = new RegExp(
  `[^\\x20-\\x7E${CP1252_EXTRA}\\xA1-\\xFF\\n\\t]`
);

let hbExportsCache = null;
function hbExports() {
  if (!hbExportsCache) {
    hbExportsCache = new WebAssembly.Instance(hbSubsetWasm).exports;
  }
  return hbExportsCache;
}

// Returns a new font containing only `codepoints` (+ printable ASCII so
// mixed-script runs keep their latin glyphs).
export function subsetFont(fontBytes, codepoints) {
  const hb = hbExports();
  const src =
    fontBytes instanceof Uint8Array ? fontBytes : new Uint8Array(fontBytes);
  const inPtr = hb.malloc(src.length);
  // malloc may grow memory — create the view after the call.
  new Uint8Array(hb.memory.buffer, inPtr, src.length).set(src);
  const inBlob = hb.hb_blob_create(
    inPtr,
    src.length,
    0, // HB_MEMORY_MODE_DUPLICATE
    0,
    0
  );
  const face = hb.hb_face_create(inBlob, 0);
  const input = hb.hb_subset_input_create_or_fail();
  if (!input) throw new Error("hb_subset_input_create_or_fail failed");
  const uniSet = hb.hb_subset_input_unicode_set(input);
  for (const cp of codepoints) hb.hb_set_add(uniSet, cp);
  const outFace = hb.hb_subset_or_fail(face, input);
  if (!outFace) throw new Error("hb_subset_or_fail failed");
  const outBlob = hb.hb_face_reference_blob(outFace);
  const len = hb.hb_blob_get_length(outBlob);
  const dataPtr = hb.hb_blob_get_data(outBlob, 0);
  const out = new Uint8Array(hb.memory.buffer, dataPtr, len).slice();
  hb.hb_blob_destroy(outBlob);
  hb.hb_face_destroy(outFace);
  hb.hb_subset_input_destroy(input);
  hb.hb_face_destroy(face);
  hb.hb_blob_destroy(inBlob);
  hb.free(inPtr);
  return out;
}

export const usedCodepoints = (s) => {
  const set = new Set();
  for (let i = 0x20; i <= 0x7e; i++) set.add(i);
  for (const ch of String(s)) set.add(ch.codePointAt(0));
  return set;
};

// Raw OTF bytes for the coverage font, or null on fetch failure.
// caches.default.put consumes the body, so the cached copy is a clone.
export async function fetchCjkFontBytes() {
  const req = new Request(CJK_FONT_URL);
  let res =
    typeof caches !== "undefined" ? await caches.default.match(req) : null;
  if (res && res.ok) return await res.arrayBuffer();
  const f = await fetch(CJK_FONT_URL);
  if (!f.ok) return null;
  const bytes = await f.arrayBuffer();
  if (typeof caches !== "undefined") {
    await caches.default.put(
      req,
      new Response(bytes.slice(0), {
        headers: { "Cache-Control": "public, max-age=86400" },
      })
    );
  }
  return bytes;
}
