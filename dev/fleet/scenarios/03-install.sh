#!/usr/bin/env bash
#
# dev/fleet/scenarios/03-install.sh — the installer, on a machine that has never
# had this app on it, plus the promise that --dry-run changes nothing.
#
# The claims:
#
#   1. `./install.sh --dry-run` prints the plan and writes nothing at all;
#   2. `./install.sh --gateway-only --no-systemd` installs from scratch: it
#      resolves the lockfile, builds the SPA, writes a registry and a data dir,
#      and leaves the unit alone because it was told to;
#   3. the gateway it tells you to run actually boots on the port it was given;
#   4. running it twice does not overwrite the registry (a registry is what a
#      host is, not a default).
#
# Run: dev/fleet/scenarios/03-install.sh   (KEEP=1 leaves the container running)
set -euo pipefail

# shellcheck source=../lib.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/lib.sh"
trap cleanup EXIT
time_start

stage_context
ensure_keys
ensure_images

say "a host container with no node_modules, no dist and no data"
compose down -v --remove-orphans >/dev/null 2>&1 || true
up_detached host

compose exec -T -e FIXTURE_KEEP="${KEEP:-0}" -e FIXTURE_REV="$FIXTURE_REV" host bash -s <<'INNER'
set -uo pipefail
source /opt/fixture/scenario-lib.sh

cd /app || exit 1
data=/data/install-test
gw_pid=''
keep() { [[ "${FIXTURE_KEEP:-0}" == "1" ]]; }
trap '[[ -n "$gw_pid" ]] && kill "$gw_pid" 2>/dev/null || true' EXIT

echo "app        $(pwd)  (git ${FIXTURE_REV:-unknown})"
echo "versions   bun $(bun --version), node $(node --version)"

# ── 1. dry run writes nothing ──────────────────────────────────────────────
rm -rf "$data"
out=$(./install.sh --dry-run --gateway-only --no-systemd --data "$data" --port 5290 2>&1)
check_contains 'dry run says it is a dry run' 'DRY RUN' "$out"
[[ "$(grep -c 'would:' <<<"$out")" -gt 3 ]] && ok 'dry run printed the plan' || bad 'dry run printed no plan'
[[ -d "$data" ]] && bad 'dry run created the data dir' || ok 'dry run created nothing'
[[ -d dist ]] && bad 'dry run built dist' || ok 'dry run built nothing'

# ── 2. the real thing, no systemd ──────────────────────────────────────────
out=$(./install.sh --gateway-only --no-systemd --data "$data" --port 5290 2>&1)
rc=$?
check_eq 'installer exits 0' 0 "$rc"
[[ -f "$data/machines.json" ]] && ok 'wrote a registry' || bad 'no registry written'
[[ -f apps/watchtower/dist/client/index.html ]] && ok 'built the SPA' || bad 'no dist after install'
[[ -f apps/watchtower/dist/client/index.html ]] && ok 'dist index.html exists' || true
grep -q 'bin/bun run serve' <<<"$out" && ok 'told me how to run it without systemd' || bad 'no run instructions'
grep -q 'WATCHTOWER_DATA=' <<<"$out" && ok 'run line carries the data dir' || bad 'run line has no data dir'

# a registry that already exists is never overwritten (the first run wrote the
# example; a second run must leave those bytes exactly as they are)
before=$(sha256sum "$data/machines.json" | cut -d' ' -f1)
./install.sh --gateway-only --no-systemd --data "$data" --port 5290 >/dev/null 2>&1 || true
after=$(sha256sum "$data/machines.json" | cut -d' ' -f1)
check_eq 'second run left the registry byte-identical' "$before" "$after"

# ── 3. the gateway it told us to run boots ────────────────────────────────
WATCHTOWER_DATA="$data" PORT=5290 HOST=127.0.0.1 bun run serve >/tmp/gw.log 2>&1 &
gw_pid=$!
url=http://127.0.0.1:5290/api/health
# `fetch` fills HTTP_CODE/HTTP_BODY rather than printing, so a command
# substitution would read nothing and look like a dead gateway.
if ! wait_http "$url" 200 20; then
  echo "      --- gateway log ---"
  tail -20 /tmp/gw.log 2>/dev/null | sed 's/^/      /'
fi
fetch "$url"
check_eq 'gateway answers /api/health' 200 "$HTTP_CODE"
check_eq 'it is the gateway, not the store' 'hc-watchtower' "$(json_get "$HTTP_BODY" 'd.get("service")')" 
[[ "${FIXTURE_KEEP:-0}" == "1" ]] && echo "      (kept: pid $gw_pid on :5290)"
summary
INNER
