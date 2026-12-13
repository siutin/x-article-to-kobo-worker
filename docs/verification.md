# Google OAuth Verification — submission kit

The worker only needs the **non-sensitive** `drive.file` scope, so at most
**basic brand verification** is required (~2–3 business days). No sensitive or
restricted scope verification and no third-party security assessment apply —
unless you later add a sensitive/restricted scope.

You likely don't need this at all: personal use works fine unverified. This kit
exists for if/when you want the app verified (custom logo on the consent
screen, no unverified status, ability to onboard other users).

## Checklist

- [ ] Consent screen **In production** (publishing status)
- [ ] App name: `xatk-worker` (or "X Article to Kobo — Worker")
- [ ] App logo: 120×120 PNG, transparent or white background
- [ ] User support email: your Gmail
- [ ] Application home page: `https://github.com/<you>/xatk-worker`
- [ ] Privacy policy URL: publish `docs/privacy.md` somewhere fetchable
      (GitHub Pages for this repo is easiest: Settings → Pages → main `/docs`)
- [ ] Terms of service URL: same, `docs/terms.md`
- [ ] Authorized domain: the domain hosting the two policy pages
- [ ] Declared scopes: `.../auth/drive.file` only
- [ ] Per-scope justification (below)
- [ ] Demo video (~60s, unlisted YouTube): OAuth consent flow →
      `POST /export` → file appears in Drive

## Scope justification (paste into the form)

> **drive.file** — The app converts a publicly accessible web article (a URL
> the user submits) into an EPUB/PDF document and, at the user's explicit
> request, uploads the generated file into a folder in the user's own Google
> Drive (default "/Rakuten Kobo/" for Kobo e-reader sync). The app only ever
> reads and writes files and folders it created itself; it does not list,
> read, modify, or delete any pre-existing user files. `drive.file` is the
> narrowest scope that permits creating that folder and the uploaded files.

## Demo video script (~60s)

1. Show the Cloud project OAuth consent screen (scopes = `drive.file`).
2. Run `node tools/get-refresh-token.mjs <id> <secret>` → open the printed
   consent URL → approve → refresh token prints.
3. `wrangler secret put GOOGLE_*` (blur the values).
4. `curl -X POST .../export -d '{"u":"<article url>","deliver":"drive"}'` →
   JSON with `drive.id`.
5. Open Google Drive → show the file inside `/Rakuten Kobo/`.
