#!/usr/bin/env bash
# Export an X article via the worker. AUTH_TOKEN is read from .dev.vars.
#
#   tools/export.sh <article-url> [deliver] [format] [folder]
#   tools/export.sh "https://x.com/u/article/123" drive epub
# /status/ post links work too — the worker rewrites them to /article/.
#
# deliver: file (default) | drive | both
# format:  epub (default) | pdf
# Env:     WORKER_URL — your worker endpoint, required
#          (e.g. http://localhost:8787 for `wrangler dev`).

set -euo pipefail
cd "$(dirname "$0")/.."

URL="${1:?usage: tools/export.sh <article-url> [deliver] [format] [folder]}"
DELIVER="${2:-file}"
FORMAT="${3:-epub}"
FOLDER="${4:-}"
WORKER="${WORKER_URL:?set WORKER_URL to your worker endpoint}"

TOKEN="$(grep -E '^AUTH_TOKEN=' .dev.vars | cut -d= -f2- | tr -d '[:space:]' || true)"
AUTH=()
if [ -n "$TOKEN" ]; then
  AUTH=(-H "Authorization: Bearer $TOKEN")
fi

BODY="{\"u\":\"$URL\",\"deliver\":\"$DELIVER\",\"format\":\"$FORMAT\""
[ -n "$FOLDER" ] && BODY="$BODY,\"folder\":\"$FOLDER\""
BODY="$BODY}"

mkdir -p out
HEADERS=$(mktemp)
BODYFILE=$(mktemp)
trap 'rm -f "$HEADERS" "$BODYFILE"' EXIT

http=$(curl -sS -X POST "$WORKER/export" "${AUTH[@]}" \
  -H 'Content-Type: application/json' -d "$BODY" \
  -D "$HEADERS" -o "$BODYFILE" -w "%{http_code}")

ctype=$(grep -i '^content-type:' "$HEADERS" | tail -1 | tr -d '\r')
if echo "$ctype" | grep -qi 'application/json'; then
  cat "$BODYFILE"; echo
else
  fname=$(sed -n 's/.*filename="\([^"]*\)".*/\1/ip' "$HEADERS" | tail -1)
  [ -z "$fname" ] && fname="export.$FORMAT"
  mv "$BODYFILE" "out/$fname"
  echo "saved: out/$fname"
fi
echo "http $http"
