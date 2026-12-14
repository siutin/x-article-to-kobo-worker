# Agent guidelines — x-article-to-kobo-worker

## Anonymity & secrets — read before ANY commit

This repo is **public**. Everything you write — code, comments, docs,
fixtures, commit messages, filenames — is permanently published.

- Never commit: real hostnames/machine names, external IPs, absolute
  paths containing `/home/<user>`, email addresses, Google account names
  beyond what docs already state, OAuth tokens/refresh tokens, Drive IDs
  beyond the documented `Rakuten Kobo` folder.
- Use placeholders in docs/examples: `<WORKER_URL>`, `<SERVER_IP>`, `<USER>`.
- Secrets live ONLY in `.dev.vars` / `wrangler secret` — never inline.
  `.dev.vars`, `.env*`, `client_secret*.json` are gitignored — never `-f` add.
- Extend `.githooks/denylist.local` (untracked) with private strings the
  hook can't pattern-match (your hostname, IP, etc.).
- **No agent attribution in commits** — no "Generated with",
  "Co-Authored-By", or tool-name trailers. History was rewritten once to
  remove these; don't reintroduce them.
- Before publishing, renaming, or force-pushing: audit full history with
  the `git-secret-scrub` skill.
- If you find a leak: say so immediately — rotate the secret FIRST, then
  scrub history. Never silently rewrite.

## Project specifics

- `src/cjk-font.js` imports `harfbuzz-subset.wasm` — workerd-only
  (`CompiledWasm` rule in wrangler.toml). **Node cannot run `src/`** —
  test via `wrangler dev` + `tools/export.sh` (`WORKER_URL`, `AUTH_TOKEN`).
- Font pipeline: fetch coverage font → hb-subset wasm → embed subset.
  Never reintroduce fontkit subsetting (emits font programs readers
  reject) and keep `fixCffDeclaration` (pdf-lib mis-declares CFF streams
  as TrueType).
- Verify: `node --check` on changed `src/`/`tools/` JS +
  `npx wrangler deploy --dry-run` — both enforced by the pre-commit hook.
