#!/usr/bin/env bash
# release.check — prove the swap has no absent window and keeps old chunks.
#
#   ./scripts/release.check.sh
#
# It builds two flat releases, swaps the second over the first while a tight
# loop watches `dist/client/index.html`, then asks for the first release's
# hashed chunk over HTTP. Any missing index sample fails the check; so does a
# non-200 for the old chunk, and so does a release directory the pruner was
# told to keep.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
TMP=$(mktemp -d)
PREFIX=$TMP/prefix
MONITOR=""
HTTP_PID=""

cleanup() {
  [ -n "$MONITOR" ] && kill "$MONITOR" 2>/dev/null || true
  [ -n "$HTTP_PID" ] && kill "$HTTP_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() { printf 'release.check: FAILED — %s\n' "$*" >&2; exit 1; }
pass() { printf 'release.check: %s\n' "$*"; }

mkdir -p "$PREFIX"

# A flat release: dist/client (TanStack Start), server/, store/, tsconfig.json,
# package.json. The last two are what let the gateway import the board in-process.
mk_release() {
  local dir=$1 hash=$2
  mkdir -p "$dir/dist/client/assets" "$dir/server" "$dir/store/src"
  printf '<!doctype html><title>%s</title><script type="module" src="/assets/chunk-%s.js"></script>\n' \
    "$hash" "$hash" >"$dir/dist/client/index.html"
  printf 'export const build = %s;\n' "$hash" >"$dir/dist/client/assets/chunk-$hash.js"
  printf '{"name":"watchtower","version":"0.0.0"}\n' >"$dir/package.json"
  printf '// server for %s\n' "$hash" >"$dir/server/main.ts"
  printf '// the board, for %s\n' "$hash" >"$dir/store/src/api.ts"
  printf '{"compilerOptions":{"baseUrl":".","paths":{"@watchtower/store":["store/src/api.ts"]}}}\n' \
    >"$dir/tsconfig.json"
}

mk_release "$TMP/a" aaaa
mk_release "$TMP/b" bbbb
mk_release "$TMP/c" cccc
mk_release "$TMP/broken" dddd
rm -f "$TMP/broken/dist/client/index.html"

# ── first install ───────────────────────────────────────────────────────────
"$ROOT/scripts/release.sh" --from "$TMP/a" --prefix "$PREFIX" --no-prune >/dev/null
[ -f "$PREFIX/dist/client/index.html" ] || fail "first install left no shell"
OLD_ASSET=chunk-aaaa.js
[ -f "$PREFIX/dist/client/assets/$OLD_ASSET" ] || fail "first install left no chunk"
pass "first install"

# ── the swap, watched ───────────────────────────────────────────────────────
: >"$TMP/misses"
(
  while :; do
    [ -f "$PREFIX/dist/client/index.html" ] || printf 'missing\n' >>"$TMP/misses"
  done
) &
MONITOR=$!

"$ROOT/scripts/release.sh" --from "$TMP/b" --prefix "$PREFIX" --no-prune >/dev/null
kill "$MONITOR" 2>/dev/null || true
wait "$MONITOR" 2>/dev/null || true
MONITOR=""

if [ -s "$TMP/misses" ]; then
  fail "dist/client/index.html was absent during the swap ($(wc -l <"$TMP/misses") sample(s))"
fi
pass "the shell was present in every sample during the swap"

[ -f "$PREFIX/dist/client/index.html" ] || fail "no shell after the swap"
grep -q 'bbbb' "$PREFIX/dist/client/index.html" || fail "the shell is not the new release"
[ -f "$PREFIX/dist/client/assets/$OLD_ASSET" ] || fail "the previous release's chunk was discarded"
pass "the previous release's chunk survived the swap"

# ── the stale tab's request, over HTTP ──────────────────────────────────────
python3 -u -m http.server 0 --bind 127.0.0.1 --directory "$PREFIX/dist/client" \
  >"$TMP/http.log" 2>&1 &
HTTP_PID=$!
for _ in $(seq 1 50); do
  PORT=$(sed -n 's/.*port \([0-9][0-9]*\).*/\1/p' "$TMP/http.log" | head -1)
  [ -n "${PORT:-}" ] && break
  sleep 0.1
done
[ -n "${PORT:-}" ] || fail "the fixture HTTP server did not start"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/assets/$OLD_ASSET")
[ "$CODE" = 200 ] || fail "old chunk answered $CODE, not 200"
pass "GET /assets/$OLD_ASSET -> 200 after the swap"

# ── a bad release must not touch the live tree ──────────────────────────────
if "$ROOT/scripts/release.sh" --from "$TMP/broken" --prefix "$PREFIX" --no-prune >/dev/null 2>&1; then
  fail "a release with no index.html was accepted"
fi
grep -q 'bbbb' "$PREFIX/dist/client/index.html" || fail "a rejected release changed the live shell"
[ -e "$PREFIX/dist.new" ] && fail "a rejected release left dist.new behind"
pass "a release with no shell is rejected before the swap"

# ── retention ───────────────────────────────────────────────────────────────
"$ROOT/scripts/release.sh" --from "$TMP/c" --prefix "$PREFIX" --no-prune >/dev/null
"$ROOT/scripts/release.sh" --prune --prefix "$PREFIX" --keep 2 >/dev/null
CURRENT=$(cat "$PREFIX/.release-id")
COUNT=$(find "$PREFIX/.releases" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')
[ "$COUNT" = 1 ] || fail "--keep 2 retained $COUNT releases, expected 1 (plus the live tree)"
[ -d "$PREFIX/.releases/$CURRENT" ] && fail "the pruner deleted the live release's own tree"
grep -q 'cccc' "$PREFIX/dist/client/index.html" || fail "the pruner changed the live tree"
pass "--keep 2 kept the live release and one fallback"

# An unreferenced asset older than the TTL is pruned; a referenced one is not.
touch -d '30 days ago' "$PREFIX/dist/client/assets/chunk-aaaa.js"
touch -d '30 days ago' "$PREFIX/dist/client/assets/chunk-cccc.js"
"$ROOT/scripts/release.sh" --prune --prefix "$PREFIX" --keep 2 --asset-ttl 7 >/dev/null
[ -e "$PREFIX/dist/client/assets/chunk-aaaa.js" ] && fail "an unreferenced 30-day-old asset survived the prune"
[ -e "$PREFIX/dist/client/assets/chunk-cccc.js" ] || fail "a referenced asset was pruned"
pass "assets are pruned by age, but never while the live build references them"

pass "all checks passed"
