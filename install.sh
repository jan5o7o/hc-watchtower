#!/usr/bin/env bash
# install — put this gateway on this host, and ask the few questions that matter.
#
#   ./install.sh                 # ask, then build, write an env file, install a unit, start, verify
#   ./install.sh --dry-run       # ask, print every change, touch nothing
#   ./install.sh --yes           # no questions: flags, environment, then the defaults
#   ./install.sh --no-systemd    # write the env file and print how to run it by hand
#   ./install.sh --store-only     # just the store, as its own service (one per host; every gateway shares it)
#
#   --prefix DIR   where the release lives        [~/apps/hc-watchtower]
#   --data DIR     where its state lives          [~/.local/share/watchtower]
#   --port N       the port it listens on         [5270, or the next free one]
#   --bind ADDR    the address it binds           [127.0.0.1]
#   --auth         always require a password      (default: only when not loopback)
#   --no-auth      never require one              (refused off loopback, by the app)
#   --no-store      the board lives in the gateway (the default for a single host)
#   --single       this host is the whole fleet: no registry file written (default with --yes)
#   --fleet        start the registry from deploy/machines.example.json
#
# Six questions, each with the right answer already typed in: press Enter and it
# is installed. Nothing is written until the plan is confirmed, and a machine
# with no terminal — CI, a container, a `bash -s` heredoc — is never prompted at
# all: it uses the flags, then the environment, then the defaults, which is what
# this script did before it asked anything.
#
# It is deliberately boring. What it will never do:
#   · overwrite `machines.json` — a registry is what this host *is*, not a default
#   · touch an existing database, or delete one
#   · invent a machine, a store id, or a stream path
#   · overwrite an env file that already exists (it holds the credential)
#   · run without saying what it is about to change: `--dry-run` first
#
# The one thing it does generate is a password, and only when there is no env
# file at all — printed once, stored mode 600. A fresh install with no credential
# cannot bind anything but loopback, and this script would rather hand you a
# strong one than have you invent "watchtower".
set -euo pipefail

cd "$(dirname "$0")"

SUDO=${SUDO:-sudo}
PREFIX=${PREFIX:-$HOME/apps/hc-watchtower}
DATA=${WATCHTOWER_DATA:-$HOME/.local/share/watchtower}
SERVICE=${SERVICE:-hc-watchtower}
PORT=${PORT:-5270}
HOST=${HOST:-}
WATCHTOWER_STORE_SERVICE=${WATCHTOWER_STORE_SERVICE:-@watchtower/store}
DRY=0
SYSTEMD=1
GATEWAY=1
STORE=0   # the board is embedded by default; a store unit is the opt-in shape
YES=0
AUTH=            # empty = decide from the bind address
PREFIX_GIVEN=0; DATA_GIVEN=0; PORT_GIVEN=0; HOST_GIVEN=0
SYSTEMD_GIVEN=0; AUTH_GIVEN=0; STORE_GIVEN=0
FLEET=            # empty = ask (a terminal) or the old behaviour (no terminal)
FLEET_GIVEN=0

say() { printf '  %s\n' "$*"; }
step() { printf '\n%s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY" -eq 1 ]; then printf '    would: %s\n' "$*"; else "$@"; fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --no-systemd) SYSTEMD=0; SYSTEMD_GIVEN=1 ;;
    --systemd) SYSTEMD=1; SYSTEMD_GIVEN=1 ;;
    --store-only) GATEWAY=0 ;;
    --gateway-only) STORE=0; STORE_GIVEN=1 ;;
    --no-store) STORE=0; STORE_GIVEN=1 ;;
    --yes | -y) YES=1 ;;
    --single) FLEET=0; FLEET_GIVEN=1 ;;
    --fleet) FLEET=1; FLEET_GIVEN=1 ;;
    --auth) AUTH=1; AUTH_GIVEN=1 ;;
    --no-auth) AUTH=0; AUTH_GIVEN=1 ;;
    --prefix) PREFIX=${2:?--prefix needs a path}; PREFIX_GIVEN=1; shift ;;
    --data) DATA=${2:?--data needs a path}; DATA_GIVEN=1; shift ;;
    --port) PORT=${2:?--port needs a number}; PORT_GIVEN=1; shift ;;
    --bind | --host) HOST=${2:?--bind needs an address}; HOST_GIVEN=1; shift ;;
    -h | --help) sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

[ "$DRY" -eq 1 ] && printf '\nDRY RUN — nothing below is executed\n'

# ── 0. is there anybody to ask? ─────────────────────────────────────────────
# A terminal is the whole condition. Everything that drives this script without
# one (CI, dev/fleet/scenarios/03-install.sh, an install piped into `bash -s`)
# gets the flags → environment → defaults path and never blocks on a read.
INTERACTIVE=0
if [ "$YES" -eq 0 ] && [ -t 0 ] && [ -t 1 ]; then INTERACTIVE=1; fi

# `--yes` is "take the defaults, ask me nothing" — and for a fresh install the
# default that cannot be wrong is *this host only*: it writes no registry, so the
# doctor cannot report a fleet nobody asked for. A fleet is opt-in (`--fleet`),
# because guessing machines on somebody else's behalf is the sort of default that
# reads as a bug.
if [ "$YES" -eq 1 ] && [ "$FLEET_GIVEN" -eq 0 ] && [ -z "$FLEET" ]; then
  FLEET=0
fi

ASKED=0
ask() { # ask VAR "question" "default"  — an answer is required to be a number? no: opaque text
  local __var=$1 __q=$2 __def=$3 __ans=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    printf '  %s\n    [%s] ' "$__q" "$__def"
    IFS= read -r __ans || __ans=""
    [ -n "$__ans" ] || __ans=$__def
    ASKED=1
  else
    __ans=$__def
  fi
  printf -v "$__var" '%s' "$__ans"
}

ask_choice() { # ask_choice VAR "question" "1=label one|2=label two" default
  local __var=$1 __q=$2 __opts=$3 __def=$4 __ans=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    printf '  %s\n' "$__q"
    local n=0
    while [ "$n" -lt 9 ]; do
      n=$((n + 1))
      local item
      item=$(printf '%s' "$__opts" | tr '|' '\n' | sed -n "${n}p")
      [ -n "$item" ] || break
      printf '    %s) %s\n' "${item%%=*}" "${item#*=}"
    done
    printf '    [%s] ' "$__def"
    IFS= read -r __ans || __ans=""
    [ -n "$__ans" ] || __ans=$__def
    ASKED=1
  else
    __ans=$__def
  fi
  printf -v "$__var" '%s' "$__ans"
}

ask_yes() { # ask_yes VAR "question" default(y|n) → y|n
  local __var=$1 __q=$2 __def=$3 __ans=""
  if [ "$INTERACTIVE" -eq 1 ]; then
    printf '  %s [%s] ' "$__q" "$__def"
    IFS= read -r __ans || __ans=""
    [ -n "$__ans" ] || __ans=$__def
    case "$__ans" in [Yy]*) __ans=y ;; *) __ans=n ;; esac
    ASKED=1
  else
    __ans=$__def
  fi
  printf -v "$__var" '%s' "$__ans"
}

# Is something already listening? `ss` on Linux, `lsof` on macOS — the two hosts
# this supports. A host with neither answers "no", which is the safe direction:
# the gateway's own bind error is still the authority.
port_busy() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | grep -qE "[:.]$1\b"
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}
next_free_port() {
  local p=$1 tries=0
  while [ "$tries" -lt 50 ]; do
    port_busy "$p" || { printf '%s' "$p"; return 0; }
    p=$((p + 1)); tries=$((tries + 1))
  done
  printf '%s' "$1"
}
is_loopback() { case "$1" in 127.*|localhost|::1) return 0 ;; *) return 1 ;; esac; }

# The ladder the app uses to find `pi` (`LOGIN_PATH_FN` in server/fleet/hc.ts), and
# the reason this is not `command -v pi`: `pi` is a `#!/usr/bin/env node` shim and
# node usually arrives from a version manager in an *interactive* profile, so a
# machine can answer `command -v pi` and fail every session at launch. `-lic`
# **then** `-ic` — a login shell alone misses nvm. doctor.sh asks the same way, so
# the two cannot disagree about a machine. Sets PI_PATH, PI_VERSION, and
# PI_STATE = ok | norun | absent.
detect_pi() {
  PI_PATH=""; PI_VERSION=""; PI_STATE=absent
  if [ -n "${PI_BIN:-}" ]; then
    PI_PATH=$PI_BIN
    PI_VERSION=$("$PI_BIN" --version 2>/dev/null | tail -1)
  else
    local s f p v
    for s in "${SHELL:-}" zsh bash sh; do
      [ -n "$s" ] || continue
      [ -x "$s" ] || continue
      for f in -lic -ic; do
        p=$("$s" $f 'command -v pi' 2>/dev/null | tail -1)
        [ -n "$p" ] || continue
        v=$("$s" $f "$p --version" 2>/dev/null | tail -1)
        PI_PATH=$p; PI_VERSION=$v; break 2
      done
    done
  fi
  if [ -n "$PI_PATH" ] && command -v "$PI_PATH" >/dev/null 2>&1; then
    if [ -n "$PI_VERSION" ]; then PI_STATE=ok; else PI_STATE=norun; fi
  else
    PI_PATH=""; PI_STATE=absent
  fi
  [ "$PI_STATE" = ok ]
}

# ── 1. what this machine has ────────────────────────────────────────────────
# Four answers, and they are not the same kind of answer. bun and hc are the
# gateway's own runtime and its only fleet backend: without either, nothing this
# script installs can do its job, so it stops (and names the one-line fix). pi is
# per machine — a host that only dials other machines is a valid install — so its
# absence is a warning with a consequence, and a confirmation.
step "preflight"
BUN=$(command -v bun || true)
[ -n "$BUN" ] || die "bun is not on PATH — install it: curl -fsSL https://bun.sh/install | bash   (then open a new shell)"
say "bun   $("$BUN" --version)  ($BUN)"

HC_BIN=${HC_BIN:-$(command -v hc || echo "$HOME/.local/bin/hc")}
[ -x "$HC_BIN" ] || die "hc is not at $HC_BIN — install it: curl -fsSL https://releases.herdr.dev/core/install.sh | sh   (or set HC_BIN)"
say "hc    $("$HC_BIN" --version 2>&1 | head -1)  ($HC_BIN)"
# A core that is not running is not a failed install — it is the first thing the
# gateway will complain about, so say it here instead of after the build.
if ! timeout 8 "$HC_BIN" server status 2>/dev/null | grep -q '"pid"'; then
  warn "no core answering — the gateway starts, but every machine read fails until it does: $HC_BIN server start"
fi

# node is *not* a host requirement: `bun check` type-checks and `bun vite` builds,
# so the build runs under bun alone. It is pi's floor, on every machine where a
# session runs — which is why it is reported next to pi, not above it.
PI_WARN=""
if detect_pi; then
  say "pi    $PI_VERSION  ($PI_PATH)"
else
  case "$PI_STATE" in
    norun)
      PI_WARN="pi is there ($PI_PATH) but does not run — its node is not reachable from the shell the gateway uses (nvm's shims live in ~/.nvm/versions/node/*/bin); sessions started on this host fail with spawn_failed"
      ;;
    *)
      PI_WARN="pi is not installed here — no session can run on this host (other machines are unaffected; each one needs its own pi)"
      ;;
  esac
  warn "$PI_WARN"
  say "      install it: npm i -g --ignore-scripts @earendil-works/pi-coding-agent   (node >= 22.19)"
  if command -v node >/dev/null 2>&1; then
    say "      node   $(node --version)  (fine for pi's floor; the build does not need it)"
  else
    warn "node is not on PATH either — pi needs it (>= 22.19) on every machine that runs agents"
  fi
fi

# ── 2. the questions ───────────────────────────────────────────────────────
# Only what changes the result, and only what this machine cannot infer. Every
# answer is also a flag and an environment variable, so the same install can be
# repeated from a script: explicit flag > environment > default.
if [ "$GATEWAY" -eq 1 ]; then
  step "a few questions (Enter takes the bracketed answer)"
  if [ "$INTERACTIVE" -eq 0 ]; then
    say "no terminal — using the flags, then the environment, then the defaults"
  elif [ -n "$PI_WARN" ]; then
    # Not a refusal: a gateway that only dials other machines has no local session
    # to run. But it is the failure a person discovers an hour later as "the
    # session started and nothing happened", so it is worth one question.
    ask_yes STILL_GO "Continue without a working pi on this host?" y
    if [ "$STILL_GO" != y ]; then
      printf '\n  nothing was changed — install pi, then run this again.\n'
      exit 0
    fi
  fi

  if [ "$PREFIX_GIVEN" -eq 0 ]; then
    ask PREFIX "Where should the release live?" "$PREFIX"
  fi

  if [ "$DATA_GIVEN" -eq 0 ]; then
    ask DATA "Where should its state live? (the cache; the store keeps the board)" "$DATA"
  fi

  if [ "$PORT_GIVEN" -eq 0 ]; then
    DEF_PORT=$PORT
    if port_busy "$PORT"; then
      DEF_PORT=$(next_free_port $((PORT + 1)))
      warn "port $PORT is already in use here — suggesting $DEF_PORT"
    fi
    ask PORT "Which port should it listen on?" "$DEF_PORT"
  fi
  case "$PORT" in '' | *[!0-9]*) die "--port must be a number, not '$PORT'" ;; esac
  [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port must be between 1 and 65535"
  port_busy "$PORT" && warn "port $PORT is already in use here — the gateway may not start; is it already running?"

  if [ "$HOST_GIVEN" -eq 0 ] && [ "$AUTH_GIVEN" -eq 0 ]; then
    DEF_WHO=1
    ask_choice WHO "Who may reach it?" \
      "1=this machine only (loopback, no password)|2=this private network (bind an address and require a password)" "$DEF_WHO"
    if [ "$WHO" = 2 ]; then
      AUTH=1
      DEF_BIND=$(command -v tailscale >/dev/null 2>&1 && tailscale ip -4 2>/dev/null | head -1 || true)
      ask HOST "Which address should it bind?" "${DEF_BIND:-0.0.0.0}"
    else
      AUTH=0
      HOST=127.0.0.1
    fi
  else
    # A flag said where or how; the other half follows from the address. Unset
    # means loopback, because that is the one bind that needs no credential.
    [ -n "$HOST" ] || HOST=127.0.0.1
    if [ -z "$AUTH" ]; then is_loopback "$HOST" && AUTH=0 || AUTH=1; fi
  fi

  if ! is_loopback "$HOST" && [ "$AUTH" -eq 0 ] && [ "$DRY" -eq 0 ]; then
    warn "a non-loopback bind without a credential is refused at boot — switching auth on"
    AUTH=1
  fi

  if [ "$SYSTEMD_GIVEN" -eq 0 ]; then
    if command -v systemctl >/dev/null 2>&1; then
      DEF_RUN=1
    else
      DEF_RUN=2
    fi
    ask_choice RUNHOW "How should it run?" \
      "1=a systemd unit (restart on boot; the supported shape)|2=by hand (I will run it myself)" "$DEF_RUN"
    [ "$RUNHOW" = 1 ] && SYSTEMD=1 || SYSTEMD=0
  fi

  # One host, one gateway: the board runs inside it, and nothing else is installed.
  # A store *service* is for a host with several gateways (prod beside stage), where
  # one board has to be shared — that is the only reason it exists.
  STORE_EXISTING=0
  if curl -fsS --max-time 3 http://127.0.0.1:5281/health >/dev/null 2>&1; then
    STORE_EXISTING=1
    say "a store already answers on :5281 — this host shares one board"
  fi
  if [ "$STORE" -eq 1 ] && [ "$STORE_GIVEN" -eq 0 ] && [ "$STORE_EXISTING" -eq 0 ]; then
    if [ "$INTERACTIVE" -eq 1 ]; then
      ask_yes WANT_STORE "Share one board with several gateways on this host? (installs the store as its own service)" n
      [ "$WANT_STORE" = y ] || STORE=0
    fi
  fi
  [ "$STORE_EXISTING" -eq 1 ] && STORE=0

  if [ -z "$FLEET" ]; then
    if [ "$INTERACTIVE" -eq 1 ]; then
      # A single host needs no registry at all: with no `machines.json` the
      # gateway derives this host and nothing else. The example is the *fleet*
      # starting point, and its placeholder rows are machines nothing has dialled
      # yet — copying it for a one-machine install is what makes a fresh doctor
      # report two problems it cannot fix.
      ask_yes ONLY_HOST "Is this the only machine for now? (a fleet starts from the example registry)" y
      [ "$ONLY_HOST" = y ] && FLEET=0 || FLEET=1
    else
      FLEET=1
    fi
  fi

  # ── the plan, before anything is written ─────────────────────────────────
  step "the plan"
  say "release   $PREFIX"
  say "state     $DATA"
  say "listens   $HOST:$PORT$( [ "$AUTH" -eq 1 ] && printf ' — password required' || printf ' — no password, loopback only')"
  if [ "$SYSTEMD" -eq 1 ]; then
    say "runs      systemd unit /etc/systemd/system/$SERVICE.service"
  else
    say "runs      by hand (the line to run it is printed at the end)"
  fi
  [ "$STORE" -eq 1 ] && say "store      install as its own service (127.0.0.1:5281)" || say "store      embedded in the gateway (one process)" || say "store      use the one already on this host"
  [ "$FLEET" -eq 0 ] && say "machines  this host only (the gateway derives it; no registry written)" || say "machines  start from deploy/machines.example.json — edit it before adding machines"
  say "build     bun install (if needed) + bun run build"

  if [ "$INTERACTIVE" -eq 1 ] && [ "$ASKED" -eq 1 ]; then
    ask_yes PROCEED "Do it?" y
    if [ "$PROCEED" != y ]; then
      printf '\n  nothing was changed. `--dry-run` prints this plan without asking.\n'
      exit 0
    fi
  fi
fi

# ── 3. the store: once per host, and never a second one ──────────────────────
if [ "$STORE" -eq 1 ]; then
  step "the store (one per host, shared by every gateway)"
  if curl -fsS --max-time 3 http://127.0.0.1:5281/health >/dev/null 2>&1; then
    say "already answering on :5281 — leaving it alone (a second store is a second writer)"
  elif ! command -v systemctl >/dev/null 2>&1; then
    # No systemd (macOS, a container, a first look): the store installer writes a
    # unit, so it would fail here anyway. Say the line that runs it instead — and
    # say it again at the end, where the gateway's own run line is.
    STORE_BY_HAND=1
    say "no systemd on this host — the store runs by hand: $BUN run serve:store"
  else
    if [ "$DRY" -eq 1 ]; then
      run ./deploy/store/install.sh
    else
      SUDO=$SUDO BUN=$BUN ./deploy/store/install.sh
    fi
  fi
fi

[ "$GATEWAY" -eq 1 ] || { step "done (store only)"; exit 0; }

# ── 4. dependencies, build ──────────────────────────────────────────────────
step "build"
[ -d "$PREFIX" ] || run mkdir -p "$PREFIX"
if [ ! -e node_modules ]; then
  run "$BUN" install --frozen-lockfile
else
  say "node_modules present — not reinstalling (delete it to force)"
fi
run "$BUN" run build

# ── 5. state: a data dir, a registry, a key ─────────────────────────────────
step "state in $DATA"
run mkdir -p "$DATA"
if [ -f "$DATA/machines.json" ]; then
  say "machines.json exists — left alone ($(grep -c '"id"' "$DATA/machines.json" 2>/dev/null || echo '?') machine(s))"
elif [ "$FLEET" -eq 0 ]; then
  say "no registry: this host only — the gateway derives it"
  say "when you add a machine: cp deploy/machines.example.json $DATA/machines.json"
else
  run cp deploy/machines.example.json "$DATA/machines.json"
  if [ "$DRY" -eq 1 ]; then
    say "would write machines.json from the example"
  else
    say "wrote machines.json from the example — edit it before you add machines"
  fi
fi
[ -f "$DATA/auth-secret" ] || say "a session key will be generated at $DATA/auth-secret on first boot"

# ── 6. the credential, once ─────────────────────────────────────────────────
ENVFILE=${ENVFILE:-/etc/$SERVICE.env}
GENERATED_PASSWORD=""
USER_NAME=${BASIC_AUTH_USER:-$(id -un)}
if [ "$SYSTEMD" -eq 1 ]; then
  step "env file $ENVFILE"
  if $SUDO test -f "$ENVFILE" 2>/dev/null; then
    say "exists — left untouched (it holds the credential)"
  else
    if [ "$AUTH" -eq 1 ]; then
      GENERATED_PASSWORD=${BASIC_AUTH_PASS:-$("$BUN" -e 'console.log([...crypto.getRandomValues(new Uint8Array(18))].map((b)=>b.toString(16).padStart(2,"0")).join(""))')}
    fi
    if [ "$DRY" -eq 1 ]; then
      say "would write $ENVFILE (mode 600)$( [ "$AUTH" -eq 1 ] && printf ', with a generated password' )"
    else
      $SUDO install -m 600 /dev/null "$ENVFILE"
      {
        [ "$AUTH" -eq 1 ] && printf 'BASIC_AUTH_USER=%s\nBASIC_AUTH_PASS=%s\n' "$USER_NAME" "$GENERATED_PASSWORD"
        printf 'PORT=%s\n' "$PORT"
        printf 'HOST=%s\n' "${HOST:-127.0.0.1}"
        printf 'WATCHTOWER_DATA=%s\n' "$DATA"
        printf 'WATCHTOWER_MACHINES=%s\n' "$DATA/machines.json"
        if [ "$STORE_EXISTING" -eq 1 ]; then
          # The board is a service that was here before this gateway: keep using it,
          # so the projects already on this host do not look lost.
          printf 'WATCHTOWER_STORE=standalone\nWATCHTOWER_STORE_URL=http://127.0.0.1:5281\n'
        else
          printf '# the board is embedded in this process; WATCHTOWER_STORE_DB overrides %s/store.sqlite\n' "$DATA"
        fi
      } | $SUDO tee "$ENVFILE" >/dev/null
      say "wrote $ENVFILE (mode 600)"
    fi
  fi
fi

# ── 7. the unit ────────────────────────────────────────────────────────────
if [ "$SYSTEMD" -eq 1 ]; then
  step "unit /etc/systemd/system/$SERVICE.service"
  RENDERED=$(mktemp)
  sed -e "s#<user>#$(id -un)#g" -e "s#<dir>#$PWD#g" deploy/systemd/hc-watchtower.service >"$RENDERED"
  if $SUDO cmp -s "$RENDERED" "/etc/systemd/system/$SERVICE.service" 2>/dev/null; then
    say "already installed — unchanged"
  else
    run $SUDO install -m 644 "$RENDERED" "/etc/systemd/system/$SERVICE.service"
    run $SUDO systemctl daemon-reload
  fi
  rm -f "$RENDERED"
  run $SUDO systemctl enable --now "$SERVICE"
else
  step "no systemd: run it yourself"
  if [ "$AUTH" -eq 1 ]; then
    if [ -n "$GENERATED_PASSWORD" ]; then
      say "BASIC_AUTH_USER=$USER_NAME BASIC_AUTH_PASS=$GENERATED_PASSWORD \\"
    else
      say "# set BASIC_AUTH_USER / BASIC_AUTH_PASS yourself — a non-loopback bind is refused without them"
    fi
  fi
  say "HOST=${HOST:-127.0.0.1} PORT=$PORT WATCHTOWER_DATA=$DATA WATCHTOWER_MACHINES=$DATA/machines.json \\"
  say "  $BUN run serve"
fi

# ── 8. verify — in the environment the unit runs in ────────────────────────
# The doctor reads its answers from the environment, so it is given the same
# values the unit's EnvironmentFile carries. Without this it inspects the
# defaults (`~/.local/share/watchtower`, port 5270) and reports a clean bill of
# health for an install that is not the one running.
export PORT HOST="${HOST:-127.0.0.1}"
export WATCHTOWER_DATA="$DATA"
export WATCHTOWER_MACHINES="$DATA/machines.json"

step "verify"
if [ "$DRY" -eq 1 ]; then
  say "would poll http://127.0.0.1:$PORT/api/health, then run ./doctor.sh"
else
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
    sleep 1
  done
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    say "gateway answers on http://127.0.0.1:$PORT"
  else
    warn "the gateway is not answering yet — check its log: journalctl -u $SERVICE -n 50"
  fi
  ./doctor.sh || true
fi

# ── 9. what a person needs next ────────────────────────────────────────────
step "next"
if is_loopback "${HOST:-127.0.0.1}"; then
  say "open   http://127.0.0.1:$PORT"
else
  say "open   http://${HOST}:$PORT   (put TLS and a proxy in front before this reaches the internet)"
fi
[ "${STORE_BY_HAND:-0}" = 1 ] && say "store   $BUN run serve:store   (a second terminal; without it /api/projects answers 502)"
say "add    hc machine add <host> --name <name> --install, then ./doctor.sh --machine <name>"
if [ "$DATA" != "$HOME/.local/share/watchtower" ] || [ "${PORT:-5270}" != 5270 ]; then
  # `doctor.sh` reads its answers from the environment, so a later run must be
  # given this install's, or it inspects the defaults and disagrees with itself.
  say "check  WATCHTOWER_DATA=$DATA PORT=${PORT:-5270} ./doctor.sh"
else
  say "check  ./doctor.sh    (re-run it any time; it names the fault, not the symptom)"
fi

if [ -n "$GENERATED_PASSWORD" ]; then
  printf '\n%s\n' "──────────────────────────────────────────────"
  printf '  user:     %s\n' "${BASIC_AUTH_USER:-$(id -un)}"
  printf '  password: %s\n' "$GENERATED_PASSWORD"
  printf '  stored in %s (mode 600). It is shown once.\n' "$ENVFILE"
  printf '%s\n' "──────────────────────────────────────────────"
fi
