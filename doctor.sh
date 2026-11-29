#!/usr/bin/env bash
# doctor — is this install able to do its job?
#
#   ./doctor.sh                 # check everything the gateway needs
#   ./doctor.sh --machine NAME  # one machine, with its ssh output
#   ./doctor.sh --verbose       # print what each check ran
#
# Eight checks, in the order that names the fault. Every ✗ carries the command
# that fixes it, because "it does not work" is not a diagnosis.
#
# Why a script: the most common first-run failure in this app is not a bug. The
# gateway needs its OWN ssh link to a machine — separate from hc's — and without
# it a session runs, the terminal attaches, and the chat shows nothing. Another
# process, another key, another symptom. This is the only thing that says so.
#
# It reads the registry and never opens the app's database or imports its code.
set -uo pipefail
cd "$(dirname "$0")"

VERBOSE=0
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    -v | --verbose) VERBOSE=1 ;;
    --machine) ONLY=${2:-}; shift ;;
    -h | --help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'doctor: unknown argument %s\n' "$1" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then
  B=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; YEL=$'\033[33m'; GRN=$'\033[32m'; OFF=$'\033[0m'
else
  B=""; DIM=""; RED=""; YEL=""; GRN=""; OFF=""
fi

FAILS=0
WARNS=0
ok()   { printf '  %s✓%s %s\n' "$GRN" "$OFF" "$*"; }
warn() { printf '  %s!%s %s\n' "$YEL" "$OFF" "$*"; WARNS=$((WARNS + 1)); }
bad()  { printf '  %s✗%s %s\n' "$RED" "$OFF" "$*"; FAILS=$((FAILS + 1)); }
note() { printf '    %s%s%s\n' "$DIM" "$*" "$OFF"; }
section() { printf '\n%s%s%s\n' "$B" "$*" "$OFF"; }
ran()  { [ "$VERBOSE" -eq 1 ] && printf '    %s$ %s%s\n' "$DIM" "$*" "$OFF"; }

# ── 1. the tools ────────────────────────────────────────────────────────────
section "tools"
for bin in bun node git ssh; do
  if path=$(command -v "$bin" 2>/dev/null); then ok "$bin $(printf '%s' "$path")"; else
    case "$bin" in
      node) warn "node missing — needed only where pi runs (its own floor, ≥22.19); the build runs under bun" ;;
      *)    bad "$bin missing — required" ;;
    esac
  fi
done

BUN_V=$(bun --version 2>/dev/null || echo "")
NODE_V=$(node --version 2>/dev/null | sed 's/^v//' || echo "")
if [ -n "$BUN_V" ]; then
  want=1.4.0
  if [ "$(printf '%s\n%s\n' "$want" "$BUN_V" | sort -V | head -1)" = "$want" ]; then ok "bun $BUN_V"; else warn "bun $BUN_V — this repo is built and tested on ≥ $want"; fi
fi
if [ -n "$NODE_V" ]; then
  want=22.19.0
  if [ "$(printf '%s\n%s\n' "$want" "$NODE_V" | sort -V | head -1)" = "$want" ]; then ok "node $NODE_V (pi's floor)"; else warn "node $NODE_V — pi needs ≥ $want on every machine that runs agents"; fi
fi

# ── 2. hc ───────────────────────────────────────────────────────────────────
section "hc (herdr-core)"
HC=${HC_BIN:-$(command -v hc 2>/dev/null || echo "$HOME/.local/bin/hc")}
if [ ! -x "$HC" ]; then
  bad "hc not found at $HC"
  note "install it: curl -fsSL https://releases.herdr.dev/core/install.sh | sh   (or set HC_BIN)"
else
  HC_V=$("$HC" --version 2>&1 | tr -d '\n' | sed 's/^hc //')
  ok "hc $HC_V  ($HC)"
  case "$HC_V" in
    *0.1.1[0-6]*|*0.1.[0-9]\ *) warn "hc older than 0.1.17 — \`status\` changed shape in 0.1.17; run \`hc update\`" ;;
  esac
fi

# ── 3. the registry ─────────────────────────────────────────────────────────
section "machine registry"
DATA=${WATCHTOWER_DATA:-$HOME/.local/share/watchtower}
REG_SRC=${WATCHTOWER_MACHINES:-$DATA/machines.json}
ROWS=""
if ! command -v bun >/dev/null; then
  warn "cannot read the registry without bun"
elif [ "${REG_SRC#\[}" != "$REG_SRC" ] || [ "${REG_SRC#\{}" != "$REG_SRC" ]; then
  ROWS=$(printf '%s' "$REG_SRC" | bun -e 'let s="";for await(const c of Bun.stdin.stream())s+=new TextDecoder().decode(c);try{const r=JSON.parse(s);console.log(Array.isArray(r)?r.map(x=>[x.id,x.target??"",x.hc??""].join("\t")).join("\n"):"")}catch{process.exit(1)}' 2>/dev/null) || bad "WATCHTOWER_MACHINES is JSON but does not parse"
  [ -n "$ROWS" ] && ok "registry from WATCHTOWER_MACHINES (JSON)"
elif [ -f "$REG_SRC" ]; then
  ROWS=$(bun -e 'const r=await Bun.file(process.argv[1]).json();console.log(Array.isArray(r)?r.map(x=>[x.id,x.target??"",x.hc??""].join("\t")).join("\n"):"")' "$REG_SRC" 2>/dev/null)
  if [ -z "$ROWS" ]; then bad "$REG_SRC is empty or not an array — an empty registry is a boot failure, not a fleet"
  else ok "registry $REG_SRC ($(printf '%s\n' "$ROWS" | wc -l | tr -d ' ') machine(s))"; fi
else
  warn "no registry at $REG_SRC — the gateway will derive this host and nothing else"
  note "that is correct for a single-machine install; copy deploy/machines.example.json to start a fleet"
fi

# ── 4. does the core dial them? ────────────────────────────────────────────
section "hc's own link"
CORE=""
if [ -x "$HC" ]; then
  ran "$HC machine ls --json"
  CORE=$("$HC" machine ls --json 2>/dev/null)
  if [ -z "$CORE" ]; then
    bad "hc machine ls did not answer — is the core running?  hc server status"
  else
    SUMMARY=$(printf '%s' "$CORE" | bun -e 'let s="";for await(const c of Bun.stdin.stream())s+=new TextDecoder().decode(c);const m=(JSON.parse(s).machines??[]);console.log(m.map(x=>`${x.name}\t${x.state}`).join("\n"))' 2>/dev/null)
    CONN=$(printf '%s\n' "$SUMMARY" | grep -c "connected" || true)
    ok "$CONN machine(s) connected"
    while IFS=$'\t' read -r name state; do
      [ -n "$name" ] && warn "$name is $state"
    done < <(printf '%s\n' "$SUMMARY" | grep -v "connected")
    if [ -n "$ROWS" ]; then
      while IFS=$'\t' read -r id target hcname; do
        [ -z "$hcname" ] && continue
        if ! printf '%s\n' "$SUMMARY" | cut -f1 | grep -qxF "$hcname"; then
          bad "$id: the core does not dial \"$hcname\"  → hc machine add ${target:-<host>} --name $hcname --install"
        fi
      done < <(printf '%s\n' "$ROWS")
    fi
  fi
fi

# ── 5. the gateway's own link — the one nobody expects ─────────────────────
section "the gateway's own ssh link (files, transcripts, folders, models)"
if [ -z "$ROWS" ]; then
  note "no registry: only this host is in the fleet, and it needs no ssh"
else
  while IFS=$'\t' read -r id target hcname; do
    [ -z "$id" ] && continue
    [ -n "$ONLY" ] && [ "$ONLY" != "$id" ] && continue
    if [ -z "$target" ]; then ok "$id: the core's own host (no ssh target)"; continue; fi
    ran "ssh -o BatchMode=yes $target '…'"
    # `-n` matters: without it ssh reads the loop's stdin and eats the machines
    # that come after it. (It did: the third machine never appeared.)
    if out=$(ssh -n -o BatchMode=yes -o ConnectTimeout=8 "$target" 'echo ok; python3 -V 2>&1 | head -1' 2>&1); then
      case "$out" in
        *python3*|*Python*) ok "$id ($target): ssh ok, $(printf '%s' "$out" | tail -1)" ;;
        *) bad "$id ($target): ssh ok but python3 is missing — the file drawer, transcripts and folder picker all need it" ;;
      esac
      # Three answers, kept apart, because they are three different afternoons:
      # not installed, installed-but-does-not-run, and running. `pi --version`
      # is a `#!/usr/bin/env node` shim, and node usually arrives from a version
      # manager in an *interactive* profile — so "there" and "works" are not the
      # same fact, and a machine can be broken this way for weeks.
      # The ladder is the app's own (`LOGIN_PATH_FN` in server/fleet/hc.ts), and
      # it is `-lic` **then** `-ic`, not `-lc`. A login shell is not enough: nvm
      # and pyenv add their `bin` from an *interactive* profile, so
      # `bash -lc 'command -v node'` is empty on a machine where a terminal
      # obviously has node — which made this script report two perfectly working
      # machines as broken. If the app's ladder changes, change this file too.
      #
      # Sent as a file on stdin rather than a quoted one-liner: ssh quoting ate
      # the quoting twice, and `sh -s` has no opinion about nested quotes.
      PISCRIPT=$(mktemp)
      cat >"$PISCRIPT" <<'REMOTE'
for s in "${SHELL:-}" zsh bash sh; do
  [ -n "$s" ] || continue
  [ -x "$s" ] || continue
  for f in -lic -ic; do
    p=$("$s" $f 'command -v pi' 2>/dev/null | tail -1)
    [ -n "$p" ] || continue
    v=$("$s" $f "$p --version" 2>/dev/null | tail -1)
    printf 'PIPATH %s\nPIVER %s\n' "$p" "$v"
    exit 0
  done
done
printf 'PIPATH \nPIVER \n'
REMOTE
      PIOUT=$(ssh -T -o BatchMode=yes -o ConnectTimeout=10 "$target" sh -s <"$PISCRIPT" 2>/dev/null)
      rm -f "$PISCRIPT"
      PIPATH=$(printf '%s\n' "$PIOUT" | sed -n 's/^PIPATH //p' | tail -1)
      PIVER=$(printf '%s\n' "$PIOUT" | sed -n 's/^PIVER //p' | tail -1)
      if [ -z "$PIPATH" ]; then
        bad "$id: pi is not installed — sessions fail \`spawn_failed\`"
        note "npm i -g --ignore-scripts @earendil-works/pi-coding-agent   (node ≥22.19 on that machine)"
      elif [ -z "$PIVER" ]; then
        bad "$id: pi is there ($PIPATH) but does not run"
        note "its node is not reachable from the shell the gateway uses; put node on the login or"
        note "interactive PATH (nvm's shims live in ~/.nvm/versions/node/*/bin), or reinstall pi"
      else
        ok "$id: pi $PIVER  ($PIPATH)"
      fi
    else
      bad "$id ($target): ssh refused — sessions still run (hc), but nothing can be read"
      note "$(printf '%s' "$out" | head -1)"
      note "one authorised key + a Host block: docs/machine-access.md"
    fi
  done <<<"$ROWS"
fi

# ── 6. this process ────────────────────────────────────────────────────────
section "this gateway"
HOST=${HOST:-127.0.0.1}
PORT=${PORT:-5270}

# Linux has `ss`; macOS has `lsof`. A host with neither answers "not listening",
# which is the safe direction — the gateway's own bind error is the authority.
port_busy() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | grep -qE "[:.]$1\b"
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}
AUTH_ON=0
[ -n "${BASIC_AUTH_USER:-}" ] && [ -n "${BASIC_AUTH_PASS:-}" ] && AUTH_ON=1
case "$HOST" in
  127.0.0.1 | ::1 | localhost | "[::1]")
    if [ "$AUTH_ON" -eq 1 ]; then ok "bind $HOST, auth on"; else ok "bind $HOST, no auth (only this machine can reach it)"; fi ;;
  *)
    if [ "$AUTH_ON" -eq 1 ]; then ok "bind $HOST, auth on"
    elif [ "${WATCHTOWER_ALLOW_INSECURE_BIND:-}" = 1 ]; then warn "bind $HOST with NO auth — allowed only by WATCHTOWER_ALLOW_INSECURE_BIND=1"
    else bad "bind $HOST with no credentials — the gateway will refuse to start (that is the guard, not a fault)"; fi ;;
esac
if mkdir -p "$DATA" 2>/dev/null && [ -w "$DATA" ]; then ok "data dir writable ($DATA)"; else bad "data dir not writable ($DATA)"; fi
if [ ! -e "$DATA/auth-secret" ] && [ -z "${AUTH_SECRET:-}" ] && [ "$AUTH_ON" -eq 1 ]; then
  ok "session key will be generated at $DATA/auth-secret on first boot"
fi

# ── 7. the store ────────────────────────────────────────────────────────────
section "the store (the board)"
STORE=${WATCHTOWER_STORE_URL:-http://127.0.0.1:5281}
AUTH_HDR=()
[ -n "${WATCHTOWER_STORE_TOKEN:-}" ] && AUTH_HDR=(-H "authorization: Bearer $WATCHTOWER_STORE_TOKEN")
ran "curl ${STORE}/health"
if body=$(curl -fsS --max-time 4 "${AUTH_HDR[@]}" "$STORE/health" 2>/dev/null); then
  case "$body" in
    *'"contract":4'*) ok "store $STORE (contract 4, $(printf '%s' "$body" | sed -E 's/.*"projects":([0-9]+).*/\1/') projects)" ;;
    *) warn "store $STORE answered an unexpected contract: $(printf '%s' "$body" | head -c 160)" ;;
  esac
else
  warn "store not answering at $STORE — the gateway starts anyway; /api/projects answers 502 store_unreachable"
  note "install it once per host: ./deploy/store/install.sh"
fi
case "$STORE" in
  http://127.0.0.1*|http://localhost*) : ;;
  *) [ -n "${WATCHTOWER_STORE_TOKEN:-}" ] && ok "store is not on loopback, and a token is set" \
       || bad "store is not on loopback and no WATCHTOWER_STORE_TOKEN — the store will refuse to bind" ;;
esac

# ── 8. port ────────────────────────────────────────────────────────────────
section "port $PORT"
if command -v ss >/dev/null; then
  if port_busy "$PORT"; then
    warn "something is already listening on $PORT — is this gateway already running?  systemctl status hc-watchtower"
  else ok "free"; fi
fi

# ── summary ────────────────────────────────────────────────────────────────
printf '\n'
if [ "$FAILS" -eq 0 ] && [ "$WARNS" -eq 0 ]; then
  printf '%sdoctor: everything checks out%s\n' "$GRN" "$OFF"; exit 0
fi
if [ "$FAILS" -eq 0 ]; then
  printf '%sdoctor: %d warning(s), nothing broken%s\n' "$YEL" "$WARNS" "$OFF"; exit 0
fi
printf '%sdoctor: %d problem(s), %d warning(s)%s\n' "$RED" "$FAILS" "$WARNS" "$OFF"
exit 1
