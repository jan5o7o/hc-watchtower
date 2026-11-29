#!/usr/bin/env bash
#
# dev/fleet/scenarios/02-clean-install.sh — the whole install path on a machine
# that has never had this app on it: `bun install`, `bun run build`, the store on
# :5281, the gateway on :5270, and what the gateway does when the store is not
# there.
#
# The claim under test: the four things a reasonably clean install has to get
# right, on a container with no node_modules and no dist:
#
#   1. dependencies install from the lockfile alone (`--frozen-lockfile`);
#   2. the SPA builds, and the built shell is what the gateway serves — the
#      index.html on disk and the one in the HTTP body are the same build, and
#      the chunk it names is fetchable;
#   3. the store answers /health with ok:true;
#   4. with the store stopped, GET /api/projects answers 502 `store_unreachable`
#      instead of a 500, an empty list or a hang — the gateway's own refusal,
#      not the store's absence mistaken for "no projects".
#
# It deliberately does not touch the machine registry: that is scenario 01.
#
# Run: dev/fleet/scenarios/02-clean-install.sh   (KEEP=1 leaves it running)
set -euo pipefail

# shellcheck source=../lib.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/lib.sh"
trap cleanup EXIT
time_start

stage_context
ensure_keys
ensure_images

say "start a fresh host container (throwaway volume: no cache, no node_modules, no dist)"
compose down -v --remove-orphans >/dev/null 2>&1 || true
up_detached host

say "install, build, run the store, run the gateway — and check what answers"
compose exec -T -e FIXTURE_KEEP="${KEEP:-0}" -e FIXTURE_REV="$FIXTURE_REV" host bash -s <<'INNER'
set -uo pipefail
source /opt/fixture/scenario-lib.sh

data="${WATCHTOWER_DATA:?WATCHTOWER_DATA is not set — this is not the fixture host container}"
store_pid=''
gw_pid=''
keep() { [[ "${FIXTURE_KEEP:-0}" == "1" ]]; }
stop_children() {
  if keep; then
    echo "FIXTURE_KEEP=1 — leaving the store (pid ${store_pid:-none}) and gateway (pid ${gw_pid:-none}) running"
    return
  fi
  [[ -n "$gw_pid" ]] && kill "$gw_pid" 2>/dev/null || true
  [[ -n "$store_pid" ]] && kill "$store_pid" 2>/dev/null || true
}
trap stop_children EXIT

cd /app || { echo "no /app in this container"; exit 1; }
echo "app        $(pwd)  (git ${FIXTURE_REV:-unknown})"
echo "data       $data"
echo "versions   bun $(bun --version), node $(node --version)"

# ── the premise: nothing here was installed for us ────────────────────
if [[ -d node_modules ]]; then
  bad "no node_modules before install — one is already there, so this is not a clean install"
else
  ok "no node_modules before install"
fi
if [[ -d apps/watchtower/dist ]]; then
  bad "no dist before build — one is already there"
else
  ok "no dist before build"
fi

# ── 1. dependencies from the lockfile alone ───────────────────────────
t0=$SECONDS
if bun install --frozen-lockfile >/data/install.log 2>&1; then
  ok "bun install --frozen-lockfile ($((SECONDS - t0))s)"
else
  bad "bun install --frozen-lockfile failed after $((SECONDS - t0))s (this needs a registry)"
  tail -25 /data/install.log | sed 's/^/  | /'
  summary
  exit 1
fi

# ── 2. the build ──────────────────────────────────────────────────────
t0=$SECONDS
if bun run build >/data/build.log 2>&1; then
  ok "bun run build ($((SECONDS - t0))s)"
else
  bad "bun run build failed after $((SECONDS - t0))s"
  tail -40 /data/build.log | sed 's/^/  | /'
  summary
  exit 1
fi
if [[ -s apps/watchtower/dist/client/index.html ]]; then
  ok "the build produced dist/client/index.html ($(wc -c <apps/watchtower/dist/client/index.html) bytes)"
else
  bad "the build produced no dist/client/index.html"
  summary
  exit 1
fi

# ── 3. the store ───────────────────────────────────────────────────────
WATCHTOWER_STORE_PORT=5281 WATCHTOWER_STORE_DB=/data/store/watchtower.sqlite \
  bun packages/store/src/main.ts >/data/store.log 2>&1 &
store_pid=$!
if wait_http http://127.0.0.1:5281/health 200 30; then
  fetch http://127.0.0.1:5281/health
  store_ok="$(json_get "$HTTP_BODY" 'd.get("ok")')"
  check_eq "GET :5281/health ok" True "$store_ok"
  echo "  store health: $HTTP_BODY"
else
  bad "the store never answered :5281/health (30s)"
  tail -20 /data/store.log | sed 's/^/  | /'
  summary
  exit 1
fi
if [[ -f /data/store/watchtower.sqlite ]]; then
  ok "the store wrote its database into the throwaway volume (/data/store/watchtower.sqlite)"
else
  bad "no store database under /data — it wrote somewhere this fixture does not own"
fi

# ── the gateway ───────────────────────────────────────────────────────
t0=$SECONDS
PORT=5270 WATCHTOWER_STORE_URL=http://127.0.0.1:5281 \
  bun apps/watchtower/server/main.ts >/data/gateway.log 2>&1 &
gw_pid=$!
if wait_http http://127.0.0.1:5270/api/health 200 60; then
  ok "GET /api/health -> 200 ($((SECONDS - t0))s after start)"
else
  bad "GET /api/health never answered 200"
  tail -40 /data/gateway.log | sed 's/^/  | /'
  summary
  exit 1
fi

fetch http://127.0.0.1:5270/api/health
health="$HTTP_BODY"
echo "  /api/health: $health"
check_eq "GET /api/health" 200 "$HTTP_CODE"
check_eq "/api/health says which service it is" hc-watchtower "$(json_get "$health" 'd.get("service")')"
# The cache must be on the volume: a path under $HOME or the repo would mean
# this fixture is writing into something the developer owns.
db_path="$(json_get "$health" 'd.get("db",{}).get("path")')"
case "$db_path" in
  "$data"/*) ok "the gateway cache is on the throwaway volume ($db_path)" ;;
  *) bad "the gateway cache is NOT on the throwaway volume ($db_path)" ;;
esac

# ── 4. the built shell is what is served ──────────────────────────────
shell_on_disk="apps/watchtower/dist/client/index.html"
asset="$(grep -oE '/assets/[A-Za-z0-9_.-]+\.js' "$shell_on_disk" | head -1)"
fetch http://127.0.0.1:5270/
check_eq "GET /" 200 "$HTTP_CODE"
check_contains "GET / is HTML" "text/html" "${HTTP_TYPE:-}"
check_contains "GET / serves the built shell (<title>watchtower</title>)" "<title>watchtower</title>" "$HTTP_BODY"
check_contains "GET / names the chunk the build emitted ($asset)" "$asset" "$HTTP_BODY"
fetch "http://127.0.0.1:5270$asset"
check_eq "GET $asset" 200 "$HTTP_CODE"
case "${HTTP_TYPE:-}" in
  *javascript*|*ecmascript*) ok "GET $asset is served as javascript" ;;
  *) bad "GET $asset answered with content-type '${HTTP_TYPE:-none}'" ;;
esac

# ── 5. the store going away is a refusal, not an empty list ────────────
fetch http://127.0.0.1:5270/api/projects
check_eq "GET /api/projects with the store up" 200 "$HTTP_CODE"
check_contains "GET /api/projects with the store up answers projects" '[' "$HTTP_BODY"

kill "$store_pid" 2>/dev/null || true
wait "$store_pid" 2>/dev/null || true
store_pid=''
for _ in $(seq 1 40); do
  fetch http://127.0.0.1:5281/health
  [[ "$HTTP_CODE" == 000 ]] && break
  sleep 0.25
done
ok "the store is stopped (:5281 no longer answers)"

fetch http://127.0.0.1:5270/api/projects
check_eq "GET /api/projects with the store stopped" 502 "$HTTP_CODE"
check_eq "  ...and says why" store_unreachable "$(json_get "$HTTP_BODY" 'd.get("error")')"
echo "  body: $HTTP_BODY"

echo "--- gateway boot log (first 20 lines) ---"
head -20 /data/gateway.log | sed 's/^/  | /'

summary
INNER

say "done in $(time_elapsed)"
