#!/usr/bin/env bash
# Export an X article via the worker. AUTH_TOKEN is read from .dev.vars.
#
#   tools/export.sh <article-url> [deliver] [format] [folder]
#   tools/export.sh "https://x.com/u/article/123" drive epub
#
# deliver: file (default) | drive | both
# format:  epub (default) | pdf
# Env:     XATK_WORKER_URL overrides the endpoint (default: deployed worker;
#          use http://localhost:8787 for `wrangler dev`).

set -euo pipefail
cd "$(dirname "$0")/.."

URL="${1:?usage: tools/export.sh <article-url> [deliver] [format] [folder]}"
DELIVER="${2:-file}"
FORMAT="${3:-epub}"
FOLDER="${4:-}"
WORKER="${XATK_WORKER_URL:-https://<WORKER_URL>}"

TOKEN="$(grep -E '^AUTH_TOKEN=' .dev.vars | cut -d= -f2- | tr -d '[:space:]' || true)"
AUTH=()
if [ -n "$TOKEN" ]; then
  AUTH=(-H "Authorization: Bearer $TOKEN")
fi

BODY="{\"u\":\"$URL\",\"deliver\":\"$DELIVER\",\"format\":\"$FORMAT\""
[ -n "$FOLDER" ] && BODY="$BODY,\"folder\":\"$FOLDER\""
BODY="$BODY}"

if [ "$DELIVER" = "file" ] || [ "$DELIVER" = "both" ]; then
  mkdir -p out
  before=$(ls -t out/ 2>/dev/null | head -1)
  curl -sS -X POST "$WORKER/export" "${AUTH[@]}" \
    -H 'Content-Type: application/json' -d "$BODY" \
    -OJ -w "http %{http_code}  %{size_download}B\n" --create-dirs --output-dir out/
  newest=$(ls -t out/ 2>/dev/null | head -1)
  [ "$newest" != "$before" ] && echo "saved: out/$newest"
else
  curl -sS -X POST "$WORKER/export" "${AUTH[@]}" \
    -H 'Content-Type: application/json' -d "$BODY"
  echo
fi
