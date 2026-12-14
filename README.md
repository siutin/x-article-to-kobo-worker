# x-article-to-kobo-worker

Export X (Twitter) long-form Articles to **EPUB or PDF** from a Cloudflare Worker — download the file or push it straight to a Google Drive folder (e.g. `/Rakuten Kobo/` for Kobo e-readers). No browser involved: X server-renders the article body in the raw page HTML, so a plain `fetch` + HTML parse does the whole job.

Companion to the browser extension [x-article-to-kobo](https://github.com/siutin/x-article-to-kobo); shares the same segment model and EPUB markup.

## Usage

```bash
# Download a file
curl -o article.epub "https://<worker>.workers.dev/export?u=https://x.com/<user>/article/<id>"
curl -o article.pdf  "https://<worker>.workers.dev/export?u=https://x.com/<user>/article/<id>&format=pdf"

# Upload to Drive (returns the Drive file as JSON)
curl -X POST https://<worker>.workers.dev/export \
  -H 'Content-Type: application/json' \
  -d '{"u":"https://x.com/<user>/article/<id>","format":"epub","deliver":"drive"}'

# Both — bytes in the body, Drive result in X-Drive-Id / X-Drive-Link headers
curl -o article.epub "https://<worker>.workers.dev/export?u=<url>&deliver=both"
```

| Param | Values | Default |
|---|---|---|
| `u` / `url` | `https://x.com/<user>/article/<id>` or `https://x.com/<user>/status/<id>` (share links from the X app are `/status/` URLs — the worker rewrites them) | required |
| `format` | `epub`, `pdf` | `epub` |
| `deliver` | `file`, `drive`, `both` | `file` |
| `folder` | Drive folder path | `DRIVE_FOLDER_PATH` var (`/Rakuten Kobo/`) |

## Access control

The `/export` endpoint is public by URL. Anyone who finds it could otherwise use `deliver=drive` to push files into **your** Drive via the stored refresh token, so:

- **`deliver=drive`/`both` is refused (403) unless `AUTH_TOKEN` is set.** `deliver=file` works openly (it only costs a few ms of CPU).
- Set `AUTH_TOKEN` to require `Authorization: Bearer <token>` on **all** `/export` calls — recommended once Drive secrets are in:

  ```bash
  npx wrangler secret put AUTH_TOKEN   # any long random string
  curl -H "Authorization: Bearer <token>" ".../export?u=<url>&deliver=drive"
  ```

OAuth-wise there is no exposure either way: a stranger who somehow reaches your consent URL can only grant access to *their own* Drive — your refresh token and client secret live only in Worker secrets and are never served.

## CLI helper

`tools/export.sh` calls the worker for you — reads `AUTH_TOKEN` from `.dev.vars`:

```bash
tools/export.sh "https://x.com/<user>/article/<id>"            # download → out/
tools/export.sh "https://x.com/<user>/article/<id>" drive      # Drive upload (JSON receipt)
tools/export.sh "https://x.com/<user>/article/<id>" both pdf   # both, PDF format
WORKER_URL=http://localhost:8787 tools/export.sh ...           # against `wrangler dev`
```

## iOS Shortcut

`tools/make-shortcut.mjs` generates an unsigned `.shortcut` (XML plist) that
sends a share-sheet URL to `/export`:

```bash
node tools/make-shortcut.mjs --worker https://<WORKER_URL>   # deliver=drive, epub
node tools/make-shortcut.mjs --worker https://<WORKER_URL> --deliver file --format pdf
```

Since iOS 15 only **signed** `.shortcut` files can be installed, sign it once on
a Mac signed into iCloud, then share the signed file or an iCloud link:

```bash
shortcuts sign --mode anyone -i "out/X Article to Kobo.shortcut" \
  -o "X Article to Kobo (signed).shortcut"
```

At install time the shortcut asks each user for the worker URL and their
`AUTH_TOKEN` (import questions), so **one signed file serves every user** — no
per-user builds needed. See [`docs/ios-shortcut-generation.md`](docs/ios-shortcut-generation.md)
for why server-side signing isn't possible and the other distribution options.

## Deploy

```bash
npm install
npm run deploy          # wrangler deploy
```

Drive upload needs three secrets (see below); without them the worker still works in `deliver=file` mode.

### Google Drive setup

The worker uses an OAuth **refresh token**, not a service account — service accounts have zero storage quota and can only write to Workspace Shared Drives (personal Gmail can't create them).

1. In Google Cloud console, on the project used by the extension (or a new one): **enable the Drive API**, set the OAuth consent screen to **In production** (the default "Testing" expires refresh tokens after 7 days).
2. Create an OAuth client of type **Desktop app** (loopback `http://127.0.0.1` redirect needs no registration; a **Web application** client also works if you register `http://127.0.0.1:8788/callback`). This is a *different* client from the extension's "Chrome Extension" client — the extension's ID doesn't support the refresh-token flow.
3. Add the `https://www.googleapis.com/auth/drive` scope on the consent screen's Scopes page — same choice as the extension and for the same reason: `drive.file` can only see folders the app created itself, while Kobo's `Rakuten Kobo` folder almost always predates this app, so the narrower scope would land files in a duplicate folder Kobo never syncs. `drive` is a *restricted* scope — for personal use that just means one "unverified app → Advanced" click-through at consent; it would only matter if you later verify/distribute the app.
4. Run the one-time consent helper:

   ```bash
   node tools/get-refresh-token.mjs <client_id> <client_secret>
   # open the printed URL, approve, refresh token prints
   ```

   **Consent as the Google account that owns the Drive folder.** The refresh token's Drive is the consenting account's — if several accounts are signed in, append `&login_hint=<email>` to the printed URL to force the right one. Consenting the wrong account is how files end up in a newly created duplicate `Rakuten Kobo` folder in somebody else's Drive.

5. Set the secrets:

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put GOOGLE_REFRESH_TOKEN
   npx wrangler secret put AUTH_TOKEN   # optional
   ```

6. Optional: change `DRIVE_FOLDER_PATH` in `wrangler.toml` (`[vars]`).

> Personal use needs no app verification — an unverified production app still issues refresh tokens; the restricted `drive` scope just shows an "unverified app" notice at consent (Advanced → Continue). Publishing to production requires a homepage URL + privacy policy URL — declare `github.com` (or any host you publish them on) under Branding → Authorised domains, then point the links at this repo's `docs/privacy.md` / `docs/terms.md`; Search Console verification is only needed if you submit the app itself for verification. If you ever want the app verified, the `drive` scope would require restricted-scope verification + a third-party security assessment — see [`docs/verification.md`](docs/verification.md).

## How it works

```
POST /export ─→ fetch(article URL) ─→ linkedom parse
                                      ├─ og:title / author / twitter:creator /
                                      │  article:published_time / og:image metas
                                      └─ [data-article-body-html] → segments
                                          (text/heading/list/quote/code/math/image)
                ┌─────────────────────┴──────────────────────┐
         epub.js (JSZip)                              pdf.js (pdf-lib)
                └─────────────────────┬──────────────────────┘
                          file bytes or Drive resumable upload
                          (OAuth refresh-token → access token)
```

Same article data model as the extension (`title/byline/publishedAt/coverUrl/segments`), so output matches it. Note: only the public server-rendered view is reachable — articles gated behind login/Premium can't be fetched this way (use the extension for those).

## Structure

```
src/index.js    — /export router, auth, format/deliver dispatch
src/extract.js  — linkedom-based extractor (semantic flavor port + metas)
src/sanitize.js — inline sanitizer (allowlist → sanitized inline HTML)
src/images.js   — image fetch + magic-byte sniffing
src/epub.js     — EPUB 3 packaging (JSZip), Kobo-tuned CSS
src/pdf.js      — PDF renderer (pdf-lib, A4, styled inline runs)
src/cjk-font.js — shared CJK support: fetch coverage font, subset via hb-subset wasm
src/harfbuzz-subset.wasm — hb-subset (HarfBuzz) compiled module
src/drive.js    — OAuth refresh-token exchange + resumable upload
tools/get-refresh-token.mjs — one-time OAuth consent helper
```

## CJK support

Articles containing non-WinAnsi text (Chinese, Japanese, Korean, …) automatically get a font embedded:

- Fetch `NotoSansCJKsc` (~16 MB, covers zh/ja/ko) once per request via the Workers Cache API
- Subset it to just the article's codepoints with `hb-subset` (HarfBuzz compiled to wasm — workerd forbids runtime compilation, so it ships as a `CompiledWasm` module)
- **EPUB**: embeds the subset (~100–150 KB) as `OEBPS/fonts/cjk.otf` + `@font-face` — needed because Kobo devices may lack CJK system fonts
- **PDF**: embeds the subset whole via pdf-lib; declared types are fixed post-`flush()` to `CIDFontType0`/`FontFile3`/`OpenType` (pdf-lib mislabels CFF streams as TrueType — `font.cff` never matches fontkit's `font["CFF "]`)

English articles skip all of this — no font is fetched or embedded.

## Limitations

- Emoji render as a box (Noto CJK has no emoji glyphs)
- PDF hyperlinks are styled but not clickable
- `deliver=drive` requires the secrets above; otherwise `503 drive-not-configured`
