# Google OAuth Verification — submission kit

The worker requests the **restricted** `drive` scope (deliberately — see
README: `drive.file` cannot see the pre-existing `Rakuten Kobo` folder). If
you ever verify the app for distribution, that scope requires **restricted
scope verification + a third-party security assessment** (~6 weeks). For
personal use, skip verification entirely — an unverified production app
issues refresh tokens fine; the only cost is the "unverified app" click-through
at consent.

(If the restricted-scope assessment is too heavy for distribution, the
alternative is `drive.file` + requiring users to let the app create the
folder — that trades verification for the duplicate-folder problem.)

## Checklist

- [ ] Consent screen **In production** (publishing status)
- [ ] App name: `x-article-to-kobo-worker` (or "X Article to Kobo — Worker")
- [ ] App logo: [`docs/assets/logo-120.png`](assets/logo-120.png)
      (regenerate with `python3 tools/make-logo.py`)
- [ ] User support email: your Gmail
- [ ] Application home page: `https://github.com/<you>/x-article-to-kobo-worker`
- [ ] Privacy policy + ToS URLs: publish `docs/privacy.md` and `docs/terms.md`
      on a **domain you own** — GitHub Pages (`*.github.io`), `workers.dev`,
      and other public suffixes are rejected by the Authorized domains check
      ("must be a top private domain"). Cheapest path: buy a small domain,
      host the two pages on Cloudflare Pages, verify ownership in Search
      Console, then list it as the authorized domain.
- [ ] Authorized domain: that owned domain
- [ ] Declared scopes: `.../auth/drive` (restricted → triggers restricted-scope
      verification + security assessment; only worth it if distributing)
- [ ] Per-scope justification (below)
- [ ] Demo video (~60s, unlisted YouTube): OAuth consent flow →
      `POST /export` → file appears in Drive

## Scope justification (paste into the form)

> **drive** — The app converts a publicly accessible web article (a URL the
> user submits) into an EPUB/PDF document and, at the user's explicit
> request, uploads the generated file into a folder in the user's own Google
> Drive (default "/Rakuten Kobo/" for Kobo e-reader sync). The target folder
> usually predates the app (Kobo instructs users to create it), so the app
> must *find* an existing folder by name — `drive.file` cannot see
> folders it didn't create. The app does not read user file contents; it
> lists folder metadata only to locate/create the target folder.

## Demo video script (~60s)

1. Show the Cloud project OAuth consent screen (scopes = `drive`).
2. Run `node tools/get-refresh-token.mjs <id> <secret>` → open the printed
   consent URL → approve → refresh token prints.
3. `wrangler secret put GOOGLE_*` (blur the values).
4. `curl -X POST .../export -d '{"u":"<article url>","deliver":"drive"}'` →
   JSON with `drive.id`.
5. Open Google Drive → show the file inside `/Rakuten Kobo/`.
