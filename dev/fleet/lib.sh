#!/usr/bin/env bash
# shellcheck shell=bash
#
# Shared plumbing for the dev/fleet test fixture — everything that has to happen
# on the docker host rather than inside a container. Sourced by the scenarios;
# not meant to be run by hand (though `source`ing it in a shell is harmless).
#
# What it owns:
#   - the build context (.context/): the repo source plus bun and herdr-core
#     copied from this machine, so no image build depends on downloading either;
#   - the throwaway ssh keypair (.keys/) that lets the host container log into
#     machine-a and machine-b;
#   - the compose invocation, the image build, and the teardown.
#
# Nothing here runs on the app itself, and nothing here writes outside dev/fleet/.

FLEET_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$FLEET_DIR/../.." && pwd)"
COMPOSE_FILE="$FLEET_DIR/compose.yml"
CTX="$FLEET_DIR/.context"
KEYS="$FLEET_DIR/.keys"

# Mirrors the `image:` keys in compose.yml. Named here only so this file can ask
# "is the fixture built?" without a compose subcommand that needs it built first.
HOST_IMAGE="hc-watchtower-fleet/host:dev"
MACHINE_IMAGES=("hc-watchtower-fleet/machine-healthy:dev" "hc-watchtower-fleet/machine-no-python3:dev")

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

say() { printf '\n== %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# A scenario is started and torn down; keep anything alive for inspection with
# KEEP=1. Without it, every run leaves the docker host exactly as it found it.
cleanup() {
  local status=$?
  if [[ "${KEEP:-0}" == "1" ]]; then
    say "KEEP=1 — leaving hc-watchtower-fleet containers and its volume in place"
    printf '   inspect: docker compose -f %s exec host bash\n' "$COMPOSE_FILE"
    printf '   remove:  docker compose -f %s down -v\n' "$COMPOSE_FILE"
    return
  fi
  say "teardown (docker compose down -v: containers and the fleet-data volume)"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  printf '   hc-watchtower-fleet: containers and volumes removed\n'
  return $status
}

# stage_context — build context for Dockerfile.host / Dockerfile.machine.
#
# The source is *copied*, not bind-mounted: `bun install` and `bun run build`
# inside the container then write to the container's own filesystem, so a
# scenario can never leave a container-built dist/ or a container-installed
# node_modules in the checkout it is testing.
stage_context() {
  local bun hc
  bun="${BUN_BIN:-}"
  [[ -n "$bun" ]] || bun="$(command -v bun || true)"
  [[ -n "$bun" ]] || bun="$HOME/.bun/bin/bun"
  [[ -x "$bun" ]] || die "cannot find bun (set BUN_BIN); the fixture copies the host's binary rather than downloading one"

  hc="${HERDR_CORE_BIN:-$HOME/.local/bin/herdr-core}"
  [[ -x "$hc" ]] || die "cannot find herdr-core at $hc (set HERDR_CORE_BIN)"

  command -v rsync >/dev/null || die "rsync is required to stage the build context"

  say "stage build context ($CTX)"
  mkdir -p "$CTX"
  # -p keeps the mtimes, so an unchanged binary is the same layer on the next
  # build and `compose build` stays a cache hit.
  cp -p "$bun" "$CTX/bun"
  cp -p "$hc" "$CTX/herdr-core"
  cp -p "$FLEET_DIR"/assets/* "$CTX"/
  rsync -a --delete \
    --exclude='/dev/' \
    --exclude='/data/' \
    --exclude='node_modules' \
    --exclude='dist' \
    --exclude='.git' \
    --exclude='.impeccable' \
    --exclude='*.sqlite' \
    --exclude='*.sqlite-wal' \
    --exclude='*.sqlite-shm' \
    "$REPO_ROOT"/ "$CTX/app"/
  printf '   bun   %s (%s)\n' "$bun" "$("$bun" --version 2>/dev/null || echo '?')"
  printf '   hc    %s\n' "$("$hc" --version 2>/dev/null | head -1 || echo '?')"
  printf '   app   %s (%s)\n' "$FIXTURE_REV" "$(du -sh "$CTX/app" | cut -f1)"
}

# FIXTURE_REV — the tree the fixture is testing (-dirty when the working tree has
# uncommitted changes, which is the normal case for a change being evaluated).
export FIXTURE_REV="${FIXTURE_REV:-$(git -C "$REPO_ROOT" describe --always --dirty 2>/dev/null || echo unknown)}"

# ensure_keys — the fixture's ssh identity, generated once and never committed.
ensure_keys() {
  mkdir -p "$KEYS"
  if [[ ! -s "$KEYS/id_ed25519" || ! -s "$KEYS/id_ed25519.pub" ]]; then
    say "generate the throwaway ssh keypair ($KEYS)"
    rm -f "$KEYS/id_ed25519" "$KEYS/id_ed25519.pub"
    ssh-keygen -q -t ed25519 -N '' -C 'dev/fleet fixture — throwaway, do not use' -f "$KEYS/id_ed25519" \
      || die "ssh-keygen failed"
  fi
  chmod 600 "$KEYS/id_ed25519"
  chmod 644 "$KEYS/id_ed25519.pub"
}

ensure_images() {
  local missing=0 image
  for image in "$HOST_IMAGE" "${MACHINE_IMAGES[@]}"; do
    docker image inspect "$image" >/dev/null 2>&1 || missing=1
  done
  say "images (build, or a cache hit: $([[ $missing -eq 1 ]] && echo 'nothing cached yet' || echo 'all three built'))"
  # Always run build: with the staged context unchanged this is a cache hit and
  # costs a couple of seconds, and a fixture that silently used a stale image
  # would be worse than one that rebuilds. --quiet because the only interesting
  # output here is a failure.
  compose build --quiet || die "docker compose build failed"
}

# up_detached <service...> — `compose up -d` with the choreography kept quiet.
# Compose prints a line per container per phase, which buries the checks.
up_detached() {
  local log=/tmp/fleet-compose-up.log
  if compose up -d --no-deps "$@" >"$log" 2>&1; then
    grep -E 'Started|Running|Healthy' "$log" | tail -"$#" | sed 's/^ */   /'
  else
    cat "$log" >&2
    die "docker compose up -d $* failed"
  fi
}

# time_start / time_elapsed — one place for the runtime each scenario reports.
time_start() { TIMER_START=$SECONDS; }
time_elapsed() { printf '%ds' $((SECONDS - TIMER_START)); }
