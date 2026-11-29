#!/usr/bin/env bash
#
# demo.sh — the whole demo flow: stage, build, start, seed, and say what to click.
#
#   ./demo/demo.sh up        # build if needed, start, wait, seed the board
#   ./demo/demo.sh down      # stop and delete this demo's containers and volume
#   ./demo/demo.sh status    # what is running, and whether the gateway answers
#   ./demo/demo.sh logs      # follow the gateway
#   ./demo/demo.sh reset     # down, then up (a fresh data volume)
#
# Requirements on the machine running this: docker with the compose plugin, and
# ssh-keygen. That is the whole list — bun, herdr-core, node and pi are installed
# inside the images, so a laptop with none of them can run this, and a macOS
# `bun` (a Mach-O binary a Linux container cannot execute) is not a problem.
#
# A model provider key is optional, and only decides whether a card can do work:
#
#   OPENROUTER_API_KEY=sk-or-... ./demo/demo.sh up
#
# Nothing here writes outside demo/, and `name:` in compose.yml pins the project,
# so `down -v` can only ever touch this demo.
set -euo pipefail

DEMO_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$DEMO_DIR/.." && pwd)"
COMPOSE_FILE="$DEMO_DIR/compose.yml"
CTX="$DEMO_DIR/.context"
KEYS="$DEMO_DIR/.keys"
URL=http://127.0.0.1:15270

say() { printf '\n== %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# compose reads `env_file: .env` and names it in two services, so the file has to
# exist even when there is nothing in it (a missing env_file is a compose error),
# and the `.pi` mount point has to exist as *this user* or docker creates it as
# root. Both are cheap and both are created here, before any compose call — so
# `status` on a fresh clone works, not only `up`.
prepare() {
  [ -d "$DEMO_DIR/.pi" ] || mkdir -p "$DEMO_DIR/.pi"
  if [ ! -f "$DEMO_DIR/.env" ]; then
    ( umask 077; : >"$DEMO_DIR/.env" )
  fi
  chmod 600 "$DEMO_DIR/.env"
}

compose() { prepare; docker compose -f "$COMPOSE_FILE" "$@"; }

need() { command -v "$1" >/dev/null || die "$1 is required"; }

# ── staging ────────────────────────────────────────────────────────────────
# The build context is demo/.context: the repo source under app/, and the demo's
# own assets. Nothing else — the two binaries that are not in apt are installed
# *inside* the image, from their projects' installers, so this script needs no
# toolchain on the host and no architecture match with it.
stage() {
  need rsync
  prepare

  say "staging the build context"
  mkdir -p "$CTX"
  cp -p "$DEMO_DIR"/assets/* "$CTX"/
  rsync -a --delete \
    --exclude='/dev/' --exclude='/demo/' --exclude='/data/' \
    --exclude='node_modules' --exclude='dist' --exclude='.git' \
    --exclude='*.sqlite' --exclude='*.sqlite-wal' --exclude='*.sqlite-shm' \
    "$REPO_ROOT"/ "$CTX/app"/
  info "app   $(git -C "$REPO_ROOT" describe --always --dirty 2>/dev/null || echo unknown)"
}

ensure_keys() {
  mkdir -p "$KEYS"
  if [ ! -s "$KEYS/id_ed25519" ] || [ ! -s "$KEYS/id_ed25519.pub" ]; then
    say "generating the throwaway ssh keypair"
    rm -f "$KEYS/id_ed25519" "$KEYS/id_ed25519.pub"
    ssh-keygen -q -t ed25519 -N '' -C 'demo — throwaway, do not use' -f "$KEYS/id_ed25519"
  fi
  chmod 600 "$KEYS/id_ed25519"
  chmod 644 "$KEYS/id_ed25519.pub"
}

ensure_env() {
  # Credentials are the one thing this script touches that is really yours, so it
  # takes none without a yes:
  #
  #   * no terminal and no DEMO_USE_ENV_KEYS=1  → copies nothing, says so;
  #   * a terminal                                → lists the variable *names* it
  #                                                 found and asks; default is no;
  #   * DEMO_PI_CONFIG=1                          → copies your pi's own config
  #                                                 (~/.pi/agent) so the demo uses
  #                                                 the login you already have —
  #                                                 never without that flag.
  #
  # Whatever it copies lands in demo/.env and demo/.pi (mode 600), goes only to
  # the machine container, and `demo.sh down` deletes both. Your ~/.pi is only
  # ever read, and only with DEMO_PI_CONFIG=1.
  umask 077
  local found=() line name
  while IFS='=' read -r name _; do
    case "$name" in *_API_KEY) ;; *) continue ;; esac
    case "$name" in DEMO_*) continue ;; esac
    eval "line=\${$name:-}"
    [ -n "$line" ] && found+=("$name")
  done < <(env)

  # A pi already on this machine is worth *saying* out loud — "we did not touch
  # it" is only believable if the demo shows it knows it is there.
  local pi_here=0
  command -v pi >/dev/null 2>&1 && pi_here=1
  PI_CONFIG_USED=0

  local take=0
  if [ "${DEMO_PI_CONFIG:-0}" = 1 ] && [ -f "$HOME/.pi/agent/auth.json" ]; then
    take=1
    take_pi_config
  elif [ "${#found[@]}" -gt 0 ]; then
    if [ "${DEMO_USE_ENV_KEYS:-0}" = 1 ]; then
      take=1
    elif [ -t 0 ] && [ -t 1 ]; then
      info "found in your environment: ${found[*]}"
      info "  Copy ${#found[@]} key(s) into demo/.env for this demo's containers only?"
      info "  (mode 600, given to machine-a alone, deleted by \`demo.sh down\`)"
      printf '  copy them? [y/N] '
      local answer=""
      IFS= read -r answer || answer=""
      case "$answer" in [Yy]*) take=1 ;; esac
    fi
  fi

  : >"$DEMO_DIR/.env"
  local keys=0
  if [ "$take" -eq 1 ] && [ "${DEMO_PI_CONFIG:-0}" != 1 ]; then
    for name in "${found[@]}"; do
      eval "line=\${$name:-}"
      printf '%s=%s\n' "$name" "$line" >>"$DEMO_DIR/.env"
      keys=$((keys + 1))
    done
  fi

  # Which provider pi should default to. An explicit DEMO_PROVIDER wins; otherwise
  # it is inferred from whichever key reached the file, because "you set
  # ANTHROPIC_API_KEY and pi opened on OpenRouter" is a confusing way to fail. The
  # model is only defaulted for OpenRouter (`openrouter/free` — free tier, no
  # spend); elsewhere pi's own default for that provider stands, since inventing a
  # model id for a provider nobody named is worse than a default you can see.
  local provider="${DEMO_PROVIDER:-}"
  if [ -z "$provider" ] && [ "$keys" -gt 0 ]; then
    for candidate in openrouter:OPENROUTER_API_KEY anthropic:ANTHROPIC_API_KEY \
                     openai:OPENAI_API_KEY deepseek:DEEPSEEK_API_KEY \
                     groq:GROQ_API_KEY mistral:MISTRAL_API_KEY; do
      name=${candidate%%:*}
      eval "line=\${${candidate#*:}:-}"
      [ -n "$line" ] && { provider=$name; break; }
    done
  fi
  local model="${DEMO_MODEL:-}"
  [ -z "$model" ] && [ "$provider" = openrouter ] && model=openrouter/free
  [ -n "$provider" ] && printf 'DEMO_PROVIDER=%s\n' "$provider" >>"$DEMO_DIR/.env"
  [ -n "$model" ] && printf 'DEMO_MODEL=%s\n' "$model" >>"$DEMO_DIR/.env"
  chmod 600 "$DEMO_DIR/.env"

  DEMO_KEYS=$keys
  if [ "$keys" -gt 0 ]; then
    info "demo/.env (mode 600): $keys key(s) from your environment; pi defaults to ${provider}${model:+ / $model}"
    DEMO_CREDIT="env keys: ${found[*]} → demo/.env (only machine-a sees them; removed by down)"
  elif [ "$PI_CONFIG_USED" = 1 ]; then
    info "using the pi config you already have (copied read-only into the demo; your ~/.pi is untouched)"
    DEMO_CREDIT="pi config: ~/.pi/agent → demo/.pi (copied; removed by down)"
  elif [ "$pi_here" -eq 1 ]; then
    info "pi is installed here with its own login — the demo does not read it"
    info "  to reuse it: DEMO_PI_CONFIG=1 ./demo/demo.sh reset"
  else
    info "no provider key and no pi config — the demo boots; a card will sit at pi's login prompt"
  fi
  if [ "$keys" -eq 0 ] && [ "$PI_CONFIG_USED" != 1 ] && [ "${#found[@]}" -gt 0 ]; then
    info "  found ${found[*]} but did not copy it; to allow that: DEMO_USE_ENV_KEYS=1 ./demo/demo.sh reset"
  fi
  if [ -z "${DEMO_CREDIT:-}" ]; then
    DEMO_CREDIT="no credentials — a started card waits at pi's login prompt"
  fi
  return 0
}

# Copy the pi config this machine already has, so the demo uses the login its
# owner already paid for instead of asking for a key again. Read-only in spirit:
# the originals are untouched, the copies live in demo/.pi, and `down` deletes
# them. auth.json is the credential; models/settings are its choices.
take_pi_config() {
  local f
  mkdir -p "$DEMO_DIR/.pi"
  chmod 700 "$DEMO_DIR/.pi"
  for f in auth.json settings.json models.json models-store.json; do
    if [ -f "$HOME/.pi/agent/$f" ]; then
      cp "$HOME/.pi/agent/$f" "$DEMO_DIR/.pi/$f"
      chmod 600 "$DEMO_DIR/.pi/$f"
    fi
  done
  PI_CONFIG_USED=1
}

wait_ready() {
  say "waiting for the gateway"
  local i
  for i in $(seq 1 90); do
    if curl -fsS --max-time 2 "$URL/api/health" >/dev/null 2>&1; then
      info "gateway answers on $URL"
      return 0
    fi
    sleep 1
  done
  compose logs --tail 30 host >&2 || true
  die "the gateway did not answer in 90s — ./demo/demo.sh logs"
}

# ── commands ───────────────────────────────────────────────────────────────
up() {
  need docker
  need ssh-keygen
  stage
  ensure_keys
  ensure_env

  say "building and starting (first run compiles the SPA, ~2 min)"
  compose up -d --build >/tmp/hc-watchtower-demo-up.log 2>&1 \
    || { tail -40 /tmp/hc-watchtower-demo-up.log >&2; die "docker compose up failed"; }
  wait_ready

  say "seeding the board"
  compose exec -T host bash -s <"$DEMO_DIR/assets/seed-board.sh" >/tmp/hc-watchtower-demo-seed.log 2>&1 \
    || { cat /tmp/hc-watchtower-demo-seed.log >&2; info "the board is up; the seed did not finish (see above)"; }
  sed 's/^/   /' /tmp/hc-watchtower-demo-seed.log 2>/dev/null || true

  cat <<TXT

  ────────────────────────────────────────────────────────────────────────
   open   $URL

   Board → Demo → the card "Add the first test to demo-repo" is READY.
   Press start. It runs pi in /work/demo-repo on machine-a, and the pill
   follows the real terminal: starting → working → finished, then review.

   The done test is \`cd /work/demo-repo && npm test\` — watch it in the
   session's terminal tab, and read the transcript in the chat tab.

   machines   host (this container) and machine-a, both through a real core
   store       inside the container; its sqlite is on the demo volume
   keys       thrown away with \`./demo/demo.sh down\`
   ────────────────────────────────────────────────────────────────────────

TXT
  info "credentials: ${DEMO_CREDIT:-none}"
  if [ "${DEMO_KEYS:-0}" -eq 0 ] && [ "${PI_CONFIG_USED:-0}" != 1 ]; then
    info "a started card will sit at pi's login prompt. To let it work:"
    info "  OPENROUTER_API_KEY=sk-or-... ./demo/demo.sh reset   (or DEMO_PI_CONFIG=1 to reuse your pi)"
    info "Everything else — machines, sessions, worktrees, the board — works without one."
  fi
}

down() {
  need docker
  say "removing this demo's containers and volume"
  compose down -v --remove-orphans
  # The one thing worth saying out loud: what this demo copied of yours, and that
  # it is gone. The keys are throwaway, but demo/.env and demo/.pi are not.
  local removed=()
  for f in .env .pi; do
    if [ -e "$DEMO_DIR/$f" ]; then rm -rf "${DEMO_DIR:?}/$f"; removed+=("$f"); fi
  done
  if [ "${#removed[@]}" -gt 0 ]; then
    info "removed demo/${removed[*]} — nothing of yours is left in demo/"
  fi
}

status() {
  need docker
  compose ps
  printf '\n'
  if curl -fsS --max-time 3 "$URL/api/health" >/dev/null 2>&1; then
    info "gateway: answering on $URL"
  else
    info "gateway: not answering on $URL"
  fi
}

logs() { need docker; compose logs -f --tail 80 host; }

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) status ;;
  logs) logs ;;
  reset) down; up ;;
  '' | -h | --help)
    sed -n '3,22p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *) die "unknown command: $1 (try --help)" ;;
esac
