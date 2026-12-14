// x-article-to-kobo-worker — X Article → EPUB/PDF → file or Google Drive, on Cloudflare
// Workers. No browser: X server-renders the article body in the raw HTML.

import { extractArticle } from "./extract.js";
import { fetchImages } from "./images.js";
import { buildEpub } from "./epub.js";
import { buildPdf } from "./pdf.js";
import { driveConfigured, uploadToDrive, listNamedFolders, tokenScope } from "./drive.js";
import { safeFilename, UA } from "./util.js";

const MIMES = { epub: "application/epub+zip", pdf: "application/pdf" };

// Share links from the X apps come in several shapes — the article view's path
// segment is always the publishing post's ID, so status→article is a pure
// rewrite (X's separate article entity ID only appears in /i/article/ links,
// which are passed through as-is; if it's an entity ID the fetch just fails).
function normalizeArticleUrl(raw) {
  try {
    const u = new URL(raw);
    if (!/^(www\.|mobile\.)?(x|twitter)\.com$/i.test(u.hostname)) return null;
    let m = u.pathname.match(/^\/([^/]+)\/(?:status|article)\/(\d+)/i);
    if (m) return `https://x.com/${m[1]}/article/${m[2]}`;
    m = u.pathname.match(/^\/i\/(?:web\/status|status|article)\/(\d+)/i);
    if (m) return `https://x.com/i/article/${m[1]}`;
    return null;
  } catch {
    return null;
  }
}

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });

export default {
  async fetch(request, env) {
    const u = new URL(request.url);

    if (u.pathname === "/") {
      return json({
        name: "x-article-to-kobo-worker",
        usage: "POST /export {u, format?, deliver?} or GET /export?u=<url>",
        format: "epub | pdf (default epub)",
        deliver: "file | drive | both (default file)",
        auth: env.AUTH_TOKEN ? "required" : "open-downloads",
        drive: driveConfigured(env) ? "configured" : "not-configured",
      });
    }

    if (!["/export", "/drive/folders"].includes(u.pathname)) {
      return json({ error: "not-found" }, 404);
    }
    if (!["GET", "POST"].includes(request.method)) {
      return json({ error: "method-not-allowed" }, 405);
    }
    if (env.AUTH_TOKEN) {
      const auth = request.headers.get("Authorization") || "";
      if (auth !== `Bearer ${env.AUTH_TOKEN}`) {
        return json({ error: "unauthorized" }, 401);
      }
    }

    // Diagnostic: which folders named X can this token see? (drive.file only
    // returns app-created folders — the quickest way to tell a duplicate
    // "Rakuten Kobo" from a real find.)
    if (u.pathname === "/drive/folders") {
      if (!driveConfigured(env)) {
        return json({ error: "drive-not-configured" }, 503);
      }
      const name = u.searchParams.get("name") || "Rakuten Kobo";
      const contains = u.searchParams.get("contains") === "1";
      try {
        const [scope, folders] = await Promise.all([
          tokenScope(env),
          listNamedFolders(env, name, contains),
        ]);
        return json({ scope, name, folders });
      } catch (err) {
        return json(
          { error: "drive-list", detail: String(err && err.message ? err.message : err) },
          502
        );
      }
    }

    let params = {};
    if (request.method === "POST") {
      try {
        params = await request.json();
      } catch (_) {
        return json({ error: "invalid-json" }, 400);
      }
    }
    const articleUrl = normalizeArticleUrl(
      params.u || params.url || u.searchParams.get("u")
    );
    const format = params.format || u.searchParams.get("format") || "epub";
    const deliver = params.deliver || u.searchParams.get("deliver") || "file";
    const folderPath =
      params.folder || u.searchParams.get("folder") || env.DRIVE_FOLDER_PATH;

    if (!articleUrl) {
      return json(
        {
          error: "bad-url",
          expect:
            "https://x.com/<user>/article/<id> or https://x.com/<user>/status/<id>",
        },
        400
      );
    }
    if (!MIMES[format]) return json({ error: "bad-format" }, 400);
    if (!["file", "drive", "both"].includes(deliver)) {
      return json({ error: "bad-deliver" }, 400);
    }

    try {
      const res = await fetch(articleUrl, {
        headers: { "User-Agent": UA, Accept: "text/html" },
      });
      if (!res.ok) {
        return json({ error: `x-fetch-${res.status}` }, 502);
      }
      const ex = extractArticle(await res.text());
      if (!ex.ok) {
        return json({ error: ex.error, title: ex.title || null }, 422);
      }
      const article = ex.article;
      const images = await fetchImages(article);
      const built =
        format === "epub"
          ? await buildEpub(article, images)
          : await buildPdf(article, images);
      const filename = safeFilename(article, format);
      const mime = MIMES[format];

      let driveFile = null;
      let driveError = null;
      if (deliver !== "file") {
        // Drive delivery writes into the owner's Drive using a stored
        // refresh token — without AUTH_TOKEN anyone who finds this URL could
        // spam it. Downloads-only is the safe open mode.
        if (!env.AUTH_TOKEN) {
          return json({ error: "drive-requires-auth-token" }, 403);
        }
        if (!driveConfigured(env)) {
          return json({ error: "drive-not-configured" }, 503);
        }
        try {
          driveFile = await uploadToDrive(env, built.bytes, filename, mime, folderPath);
        } catch (err) {
          driveError = String(err && err.message ? err.message : err);
        }
      }

      if (deliver === "drive") {
        if (driveError) return json({ error: "drive-upload", detail: driveError }, 502);
        return json({
          ok: true,
          title: article.title,
          filename,
          drive: driveFile,
        });
      }

      // file | both → return bytes; drive result rides in headers for "both".
      const headers = {
        "Content-Type": mime,
        "Content-Disposition": `attachment; filename="${filename}"`,
      };
      if (driveFile) {
        headers["X-Drive-Id"] = driveFile.id;
        if (driveFile.webViewLink) headers["X-Drive-Link"] = driveFile.webViewLink;
      } else if (driveError) {
        headers["X-Drive-Error"] = driveError.slice(0, 200);
      }
      return new Response(built.bytes, { headers });
    } catch (err) {
      return json(
        { error: "internal", detail: String(err && err.message ? err.message : err) },
        500
      );
    }
  },
};
