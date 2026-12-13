// Image fetching shared by both converters. Replaces the extension's
// blob/dataUrl/dims pipeline with raw bytes + magic-byte sniffing (a Worker
// has no Image/FileReader); an unrecognised payload counts as unfetchable,
// which mirrors the old "dims.w === 0 means broken bytes" guard.

import { UA } from "./util.js";

function sniffExt(u8, url) {
  if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50) return "png";
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8) return "jpg";
  if (u8.length >= 6 && u8[0] === 0x47 && u8[1] === 0x49) return "gif";
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50
  ) return "webp";
  const tail = /\.(png|gif|webp|jpe?g)(?:\?|$)/i.exec(String(url));
  return tail ? tail[1].toLowerCase().replace("jpeg", "jpg") : null;
}

// Fetch every distinct image URL once. Returns Map<url, {bytes,ext,mime}|null>.
export async function fetchImages(article) {
  const urls = new Set();
  if (article.coverUrl) urls.add(article.coverUrl);
  for (const seg of article.segments || []) {
    if (seg.type === "image" && seg.src) urls.add(seg.src);
  }
  const map = new Map();
  await Promise.all(
    [...urls].map(async (url) => {
      try {
        const res = await fetch(url, { headers: { "User-Agent": UA } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = await res.arrayBuffer();
        const ext = sniffExt(new Uint8Array(bytes), url);
        if (!ext) throw new Error("unrecognised image payload");
        map.set(url, {
          bytes,
          ext,
          mime: { png: "image/png", gif: "image/gif", webp: "image/webp" }[ext] || "image/jpeg",
        });
      } catch (_) {
        map.set(url, null); // an image failure must not kill the export
      }
    })
  );
  return map;
}
