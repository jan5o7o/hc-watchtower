#!/usr/bin/env bash
#
# dev/fleet/scenarios/01-fresh-boot.sh — a gateway that boots on a machine with
# no machine registry, and what it says about the fleet.
#
# The claim under test: a *clean install* knows no machines. No `machines.json`
# exists, `WATCHTOWER_MACHINES` is unset, and the cache volume is new — so a
# machine the page offers, or an `ssh -R` process the boot spawns, can only have
# come from the app's own defaults. `server/config.ts` used to ship exactly that:
# a built-in fleet of this host plus two machines it had never dialled, each with
# a `stream_remote_path` pointing into a user's home directory shipped to
# everybody. The stream path is gone from the code; the check below still guards
# against the key coming back.
#
# Two checks, and each has to be able to fail:
#   (a) the machines the gateway reports are exactly one — this host, no target;
#   (b) the boot spawned no reverse ssh forward (`ssh -N -R …`), which is the
#       other thing a hardcoded remote machine did — and which would publish a
#       socket on somebody else's box.
#
# This is the app's *current* behaviour being measured, not a behaviour this
# scenario may edit into place: do not "fix" a FAIL here by changing the seed.
#
# Run: dev/fleet/scenarios/01-fresh-boot.sh      (KEEP=1 leaves it running)
set -euo pipefail

# shellcheck source=../lib.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/lib.sh"
trap cleanup EXIT
time_start

stage_context
ensure_keys
ensure_images

say "start a fresh host container (throwaway volume, no machines.json)"
compose down -v --remove-orphans >/dev/null 2>&1 || true
up_detached host
printf '   container %s is up\n' "$(compose ps --format '{{.Name}}' host 2>/dev/null | head -1)"

say "boot the gateway inside it and read what it reports"
compose exec -T host bash -s <<'INNER'
set -uo pipefail
source /opt/fixture/scenario-lib.sh

data="${WATCHTOWER_DATA:?WATCHTOWER_DATA is not set — this is not the fixture host container}"
spy="${FIXTURE_SSH_LOG:-/data/ssh-spy.log}"
WATCH_WINDOW=${WATCH_WINDOW:-12}

echo "host       $(hostname)"
echo "data       $data"
echo "registry   WATCHTOWER_MACHINES=${WATCHTOWER_MACHINES:-<unset>}"
echo "versions   bun $(bun --version), node $(node --version), hc $(hc --version 2>&1 | head -1)"

# ── the premises: this really is a clean install ──────────────────────
if [[ -z "${WATCHTOWER_MACHINES:-}" ]]; then
  ok "WATCHTOWER_MACHINES is unset (the machine list is whatever the boot decides)"
else
  bad "WATCHTOWER_MACHINES is set to '${WATCHTOWER_MACHINES}' — that is not a clean install"
fi
if [[ -e "$data/machines.json" ]]; then
  bad "no machines.json in $data — one is present"
  cat "$data/machines.json"
else
  ok "no machines.json in $data"
fi
echo "data dir   $(ls -A "$data" 2>/dev/null | tr '\n' ' ' || echo '(does not exist yet)')"

# ── boot, the way `bun run serve` boots ───────────────────────────────
# Truncated first: an ssh this boot did not spawn is not evidence about it.
: >"$spy" 2>/dev/null || true
cd /app
bun apps/watchtower/server/main.ts >/data/gateway.log 2>&1 &
gw=$!
trap 'kill $gw 2>/dev/null || true' EXIT

if wait_http http://127.0.0.1:5270/api/health 200 60; then
  ok "GET /api/health -> 200 (boot finished)"
else
  bad "GET /api/health never answered 200"
  echo "--- /data/gateway.log ---"
  tail -40 /data/gateway.log
  summary
  exit 1
fi

# ── (a) which machines does it report? ────────────────────────────────
fetch http://127.0.0.1:5270/api/machines
check_eq "GET /api/machines" 200 "$HTTP_CODE"
machines="$HTTP_BODY"
echo "machines reported (raw):"
printf '%s\n' "$machines"
printf '%s' "$machines" >/tmp/machines.json
python3 - /tmp/machines.json <<'PY' 2>/dev/null || echo "  (not JSON)"
import json, sys
rows = json.load(open(sys.argv[1]))
for r in rows:
    print('  {!r:10} label={!r} target={!r} hc_name={!r}'.format(
        r.get('id'), r.get('label'), r.get('target'), r.get('hc_name')))
print('  ({} machine row(s))'.format(len(rows)))
PY

if [[ "$HTTP_CODE" != 200 ]]; then
  # An unreadable list is not an empty one: claiming "no invented machines" about
  # a 502 would be the vacuous pass this whole scenario exists to avoid.
  bad "could not read /api/machines (${HTTP_CODE}) — the machine list is unknown, not clean"
elif ! [[ "$(json_get "$machines" 'len(d)')" =~ ^[0-9]+$ ]]; then
  bad "/api/machines did not answer a JSON array"
elif (( $(json_get "$machines" 'len(d)') == 0 )); then
  bad "/api/machines is empty — a gateway always knows the machine it runs on"
else
  ok "the registry has $(json_get "$machines" 'len(d)') row(s)"
  # The property, not the names: a gateway with no registry knows exactly one
  # machine — this host — and it can dial nothing. That is what makes an invented
  # fleet impossible, and it stays true whatever anyone names their machines.
  if [[ "$(json_get "$machines" 'len(d)')" != "1" ]]; then
    bad "the registry has more than one machine — with no registry, this host is the only one"
  else
    ok "exactly one machine, as a registry-less boot should have"
  fi
  # Bracket access: the payload is a list of objects, and `json_get` evaluates a
  # Python expression — `d[0].id` on a dict raises and would read as an empty
  # string, i.e. a silent pass. That is the vacuous-green failure this file keeps
  # having to avoid.
  one_id=$(json_get "$machines" 'd[0]["id"]')
  one_target=$(json_get "$machines" 'd[0]["target"] or ""')
  if [[ -z "$one_id" ]]; then
    bad "could not read the one machine's id at all"
  elif [[ "$one_id" != "local" ]]; then
    bad "the one machine is not 'local' ($one_id)"
  else
    ok "the one machine is this host ('local')"
  fi
  if [[ -z "$one_id" ]]; then
    : # already reported above
  elif [[ -n "$one_target" ]]; then
    bad "the one machine has a dial target ($one_target) — it should be the core's own host"
  else
    ok "the one machine has no ssh target and no stream path"
  fi
  if grep -qiE '"stream_remote_path"\s*:\s*"[^"]+"' <<<"$machines"; then
    bad "a machine carries a stream path — nothing declared one"
  else
    ok "no machine carries an undeclared stream path"
  fi
fi

# ── (b) did the boot spawn a reverse forward? ─────────────────────────
# Two witnesses, because one of them can be raced: the ssh spy records argv
# before the real ssh runs, and `ps` says whether one is alive right now. An
# `ssh -R` against an unresolvable host lives for milliseconds, so the spy is
# the one to trust; the sampling is here so a *surviving* forward cannot hide.
echo "watching for 'ssh -R' for ${WATCH_WINDOW}s ..."
saw_live=''
start=$SECONDS
while (( SECONDS - start < WATCH_WINDOW )); do
  snap="$(ps -eo args= 2>/dev/null || true)"
  while IFS= read -r line; do
    case "$line" in
      *ssh*" -R"*|*ssh*"-R "*) saw_live="$line" ;;
    esac
  done <<<"$snap"
  [[ -n "$saw_live" ]] && break
  sleep 0.1
done

spawned="$(grep -c . "$spy" 2>/dev/null || true)"
[[ -n "$spawned" ]] || spawned=0
echo "ssh invocations this boot spawned: $spawned"
if (( spawned > 0 )); then
  sed 's/^/  spy| /' "$spy"
fi

if grep -qE '(^| )-R( |$)' "$spy" 2>/dev/null; then
  bad "no 'ssh -R' was spawned — the boot published a reverse forward"
  grep -E '(^| )-R( |$)' "$spy" | sed 's/^/     > /'
else
  ok "no 'ssh -R' was spawned (ssh spy: ${spawned} invocation(s), none reverse)"
fi
if [[ -n "$saw_live" ]]; then
  bad "no 'ssh -R' process is alive — found: $saw_live"
else
  ok "no live 'ssh -R' process during the ${WATCH_WINDOW}s watch"
fi

echo "--- gateway boot log (first 15 lines) ---"
head -15 /data/gateway.log | sed 's/^/  | /'

summary
INNER

say "done in $(time_elapsed)"
