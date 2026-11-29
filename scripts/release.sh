#!/usr/bin/env bash
# release — put a built gateway on this host without a missing `dist/`.
#
#   ./scripts/release.sh --build                     # build, then swap into ~/apps/hc-watchtower
#   ./scripts/release.sh --from DIR                  # swap a flat release (server/ dist/ package.json)
#   ./scripts/release.sh --prune                     # prune old releases and old hashed assets
#   ./scripts/release.sh --dry-run                   # say what would change, touch nothing
#
#   --prefix DIR        the live tree (default ~/apps/hc-watchtower)
#   --from DIR          a flat release instead of building from this checkout
#   --build             run `bun run build` first
#   --keep N            releases to retain after a swap (default 3, including the live one)
#   --asset-ttl DAYS    age at which unreferenced hashed assets may be pruned (default 7)
#   --no-prune          swap only; leave retention to the timer
#   --restart           `systemctl restart` the gateway after the swap
#   --service NAME      unit to restart (default hc-watchtower)
#   --dry-run           print every change and touch nothing
#
# The swap is a single `renameat2(RENAME_EXCHANGE)` per top-level entry
# (`dist`, `server`, `package.json`). There is no moment when the live path is
# absent: requests either see the old tree or the new one. Before the exchange,
# every hashed asset from the live tree (and from the retained releases) is
# hard-linked into the new `dist` — a tab that outlived the release still asks
# for its own chunk by content hash, and that request must keep answering 200
# until the retention window closes.
#
# `rm -rf dist` followed by an extract is the shape this script exists to
# replace: for the length of the copy every request for the shell, and every
# lazy route a stale tab opens, answers "dist has not been built".
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
SRC=${SRC:-$ROOT/apps/watchtower}
PREFIX=${PREFIX:-$HOME/apps/hc-watchtower}
FROM=""
BUILD=0
KEEP=${KEEP:-3}
ASSET_TTL_DAYS=${ASSET_TTL_DAYS:-7}
PRUNE_AFTER=1
RESTART=0
SERVICE=${SERVICE:-hc-watchtower}
DRY=0
MODE=release

say() { printf '  %s\n' "$*"; }
step() { printf '\n%s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY" -eq 1 ]; then printf '    would: %s\n' "$*"; else "$@"; fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --build) BUILD=1 ;;
    --from) FROM=${2:?--from needs a directory}; shift ;;
    --prefix) PREFIX=${2:?--prefix needs a path}; shift ;;
    --keep) KEEP=${2:?--keep needs a number}; shift ;;
    --asset-ttl) ASSET_TTL_DAYS=${2:?--asset-ttl needs days}; shift ;;
    --no-prune) PRUNE_AFTER=0 ;;
    --prune) MODE=prune ;;
    --restart) RESTART=1 ;;
    --service) SERVICE=${2:?--service needs a name}; shift ;;
    --dry-run) DRY=1 ;;
    -h | --help) sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

case "$KEEP" in '' | *[!0-9]*) die "--keep must be a number" ;; esac
[ "$KEEP" -ge 2 ] || die "--keep must be at least 2 (the live release and one to fall back to)"
case "$ASSET_TTL_DAYS" in '' | *[!0-9]*) die "--asset-ttl must be a number of days" ;; esac

# `store/` and `tsconfig.json` are here because the gateway imports the board in its
# own process: `@watchtower/store` resolves through the paths in the tsconfig beside
# it, so the release carries the module and the one line that points at it. Without
# them the gateway boots and dies on its first import.
ENTRIES=(dist server store tsconfig.json package.json)
RELEASES="$PREFIX/.releases"
MARKER="$PREFIX/.release-id"
LOCK="$PREFIX/.release.lock"

# ── the atomic primitive ───────────────────────────────────────────────────
# renameat2(RENAME_EXCHANGE) swaps two paths in one syscall. `mv` cannot do
# this: `mv dist.new dist` needs the destination gone first, which is exactly
# the window this script removes. Python is already a documented host
# prerequisite; the fallback below is loud rather than silent.
exchange() {
  python3 - "$1" "$2" <<'PY'
import ctypes, os, platform, sys
a, b = (os.fsencode(p) for p in sys.argv[1:3])
libc = ctypes.CDLL("libc.so.6", use_errno=True)
AT_FDCWD, RENAME_EXCHANGE = -100, 2
fn = getattr(libc, "renameat2", None)
if fn is not None:
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    rc = fn(AT_FDCWD, a, AT_FDCWD, b, RENAME_EXCHANGE)
else:
    number = {"x86_64": 316, "aarch64": 276}.get(platform.machine())
    if number is None:
        sys.exit("no renameat2 on this architecture")
    libc.syscall.restype = ctypes.c_long
    rc = libc.syscall(
        ctypes.c_long(number),
        ctypes.c_int(AT_FDCWD), ctypes.c_char_p(a),
        ctypes.c_int(AT_FDCWD), ctypes.c_char_p(b),
        ctypes.c_uint(RENAME_EXCHANGE),
    )
if rc != 0:
    print(os.strerror(ctypes.get_errno()), file=sys.stderr)
    sys.exit(1)
PY
}

# One top-level entry, swapped with no absent window. A first install has no
# destination to exchange with, so a plain rename is already atomic.
swap_entry() {
  local name=$1 live="$PREFIX/$1" staged="$PREFIX/$1.new"
  if [ ! -e "$live" ]; then
    run mv -T "$staged" "$live"
    return 0
  fi
  if ! run exchange "$live" "$staged"; then
    warn "renameat2 exchange failed for $name"
    return 1
  fi
}

# A crash between two exchanges leaves `<entry>.new` holding the previous
# entry. Put it back in the release it came from instead of deleting the only
# copy of the previous build.
recover_leftovers() {
  local prev="" entry
  [ -f "$MARKER" ] && prev=$(cat "$MARKER")
  for entry in "${ENTRIES[@]}"; do
    [ -e "$PREFIX/$entry.new" ] || continue
    if [ -n "$prev" ] && [ -d "$PREFIX" ]; then
      mkdir -p "$RELEASES/$prev"
      if [ -e "$RELEASES/$prev/$entry" ]; then
        rm -rf "$PREFIX/$entry.new"
      else
        mv -T "$PREFIX/$entry.new" "$RELEASES/$prev/$entry"
      fi
    else
      rm -rf "$PREFIX/$entry.new"
    fi
  done
}

# The build emits `dist/client/` (TanStack Start) or `dist/` (plain Vite).
dist_root() { if [ -d "$1/client" ]; then printf '%s/client' "$1"; else printf '%s' "$1"; fi; }

# Hard-link every old asset into the new tree. A link costs nothing and keeps
# the inode (and its mtime) the old release has; `cp -a` is the fallback for a
# filesystem that refuses links.
carry_assets() {
  local new_dist=$1 new_root old_root source f rel target carried=0
  new_root=$(dist_root "$new_dist")
  if [ "$DRY" -eq 1 ]; then
    say "would carry every asset from the live tree and the retained releases forward"
    return 0
  fi
  [ -d "$new_root/assets" ] || mkdir -p "$new_root/assets"
  local -a olds=()
  [ -d "$PREFIX" ] && olds+=("$(dist_root "$PREFIX/dist")")
  if [ -d "$RELEASES" ]; then
    while IFS= read -r d; do olds+=("$(dist_root "$d")"); done \
      < <(find "$RELEASES" -mindepth 2 -maxdepth 2 -type d -name dist 2>/dev/null)
  fi
  for old_root in "${olds[@]}"; do
    [ -d "$old_root/assets" ] || continue
    while IFS= read -r -d '' f; do
      rel=${f#"$old_root"/}
      target="$new_root/$rel"
      [ -e "$target" ] && continue
      mkdir -p "$(dirname "$target")"
      if ! ln "$f" "$target" 2>/dev/null; then
        cp -a "$f" "$target"
      fi
      carried=$((carried + 1))
    done < <(find "$old_root/assets" -type f -print0 2>/dev/null)
  done
  say "carried $carried asset(s) forward"
}

# ── prune ──────────────────────────────────────────────────────────────────
# Two independent things grow forever: the retained release trees, and the
# hashed assets inside the live tree that were carried forward to keep stale
# tabs working. Both are pruned here, and the timer is what makes it a
# schedule rather than a thing somebody remembers.
prune_releases() {
  local keep_old=$((KEEP - 1)) current="" d
  [ -f "$MARKER" ] && current=$(cat "$MARKER")
  [ -d "$RELEASES" ] || return 0
  # ISO-8601 ids sort in time order (newest first after `sort -r`).
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    [ "$(basename "$d")" = "$current" ] && continue
    if [ "$keep_old" -gt 0 ]; then
      keep_old=$((keep_old - 1))
      continue
    fi
    say "pruning release $d"
    run rm -rf "$d"
  done < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | sort -r)
}

prune_assets() {
  local live_dist="$PREFIX/dist" root assets refs f base
  [ -d "$live_dist" ] || return 0
  root=$(dist_root "$live_dist")
  assets="$root/assets"
  [ -d "$assets" ] || return 0
  # A filename is "referenced" if it appears anywhere outside the assets
  # directory: index.html names the entry chunks, and the server manifests name
  # the rest. Anything else is an old release's chunk.
  refs=$(mktemp)
  find "$root" -type f ! -path "$assets/*" -print0 2>/dev/null \
    | xargs -0 -r grep -hoE '[[:alnum:]_.-]+\.(js|mjs|css|json|svg|woff2?|png|webp)' 2>/dev/null \
    | sed 's#.*/##' | sort -u >"$refs" || true
  while IFS= read -r -d '' f; do
    base=$(basename "$f")
    grep -qxF -- "$base" "$refs" && continue
    say "pruning asset $base"
    run rm -f "$f"
  done < <(find "$assets" -type f -mtime +"$ASSET_TTL_DAYS" -print0 2>/dev/null)
  rm -f "$refs"
}

prune_all() {
  if [ "$DRY" -eq 1 ]; then step "prune (dry run)"; else step "prune"; fi
  prune_releases
  prune_assets
}

# ── main ───────────────────────────────────────────────────────────────────
if [ "$MODE" = prune ]; then
  [ -d "$PREFIX" ] || die "no live tree at $PREFIX"
  if [ "$DRY" -eq 0 ]; then
    exec 9>"$LOCK"
    flock -n 9 || die "another release/prune holds $LOCK"
  fi
  prune_all
  exit 0
fi

[ -d "$PREFIX" ] || die "no live tree at $PREFIX (install it first: ./install.sh --prefix $PREFIX)"
if [ -n "$FROM" ]; then
  [ -d "$FROM/dist" ] || die "--from $FROM has no dist/"
  [ -d "$FROM/server" ] || die "--from $FROM has no server/"
  [ -f "$FROM/package.json" ] || die "--from $FROM has no package.json"
  SRC=$FROM
fi

if [ "$BUILD" -eq 1 ]; then
  step "build"
  run bun run build
fi
[ -d "$SRC/dist" ] || die "no build at $SRC/dist — run with --build, or point --from at a flat release"
[ -d "$SRC/server" ] || die "no server/ at $SRC"
[ -f "$SRC/package.json" ] || die "no package.json at $SRC"

if [ "$DRY" -eq 1 ]; then
  exec 9>/dev/null
else
  exec 9>"$LOCK"
  flock -n 9 || die "another release/prune holds $LOCK"
  mkdir -p "$RELEASES"
  recover_leftovers
fi

step "release $PREFIX"
if [ -n "$FROM" ]; then say "from   $FROM (flat release)"; else say "from   $SRC"; fi
say "keep   $KEEP release(s), assets for $ASSET_TTL_DAYS day(s) after they stop being referenced"

SRC_REV=$(git -C "$ROOT" rev-parse --short=7 HEAD 2>/dev/null || true)
[ -n "$FROM" ] && SRC_REV=flat
ID=${RELEASE_ID:-$(date -u +%Y%m%dT%H%M%S%9NZ)-${SRC_REV:-nogit}}
PREV=""
[ -f "$MARKER" ] && PREV=$(cat "$MARKER")

# Prove the exchange works before the first live path is touched. A filesystem
# without renameat2 must fail here, not halfway through the swap.
if [ "$DRY" -eq 0 ]; then
  rm -rf "$PREFIX/.exchange-probe-a" "$PREFIX/.exchange-probe-b"
  mkdir -p "$PREFIX/.exchange-probe-a" "$PREFIX/.exchange-probe-b"
  if ! exchange "$PREFIX/.exchange-probe-a" "$PREFIX/.exchange-probe-b"; then
    rm -rf "$PREFIX/.exchange-probe-a" "$PREFIX/.exchange-probe-b"
    die "this filesystem cannot renameat2(RENAME_EXCHANGE); refusing a non-atomic swap"
  fi
  rm -rf "$PREFIX/.exchange-probe-a" "$PREFIX/.exchange-probe-b"
fi

step "stage"
# The gateway's build output is `dist/` and `server/`; the store and its path map
# are the monorepo's, so they are staged from the repo root when SRC is the app.
STAGE="$SRC"
if [ ! -d "$SRC/store" ]; then
  STAGE=$(mktemp -d)
  cp -a "$SRC/." "$STAGE/"
  cp -a "$ROOT/packages/store" "$STAGE/store"
  cat > "$STAGE/tsconfig.json" <<'TSCONFIG'
{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": { "@watchtower/store": ["store/src/api.ts"] }
  }
}
TSCONFIG
fi

for entry in "${ENTRIES[@]}"; do
  run rm -rf "$PREFIX/$entry.new"
  run cp -a "$STAGE/$entry" "$PREFIX/$entry.new"
done

step "keep the previous release's chunks"
carry_assets "$PREFIX/dist.new"

# Never exchange a tree whose shell a browser cannot load.
NEW_ROOT=$(dist_root "$PREFIX/dist.new")
[ "$DRY" -eq 1 ] && NEW_ROOT=$(dist_root "$SRC/dist")
if [ ! -f "$NEW_ROOT/index.html" ]; then
  if [ "$DRY" -eq 0 ]; then for entry in "${ENTRIES[@]}"; do rm -rf "$PREFIX/$entry.new"; done; fi
  die "the staged dist has no index.html — live tree untouched"
fi

step "swap (renameat2 EXCHANGE, no absent window)"
for entry in "${ENTRIES[@]}"; do
  swap_entry "$entry" || die "swap of $entry failed — live tree may be partially swapped; recover with the retained release"
done

# After the exchange, `<entry>.new` is the previous entry. Keep it whole; a
# first install exchanged nothing, so it creates no release directory.
OLD_ID=${PREV:-$(date -u +%Y%m%dT%H%M%S%9NZ)-previous}
old_kept=0
for entry in "${ENTRIES[@]}"; do
  if [ -e "$PREFIX/$entry.new" ]; then
    run mkdir -p "$RELEASES/$OLD_ID"
    old_kept=1
    if [ -e "$RELEASES/$OLD_ID/$entry" ]; then
      run rm -rf "$PREFIX/$entry.new"
    else
      run mv -T "$PREFIX/$entry.new" "$RELEASES/$OLD_ID/$entry"
    fi
  fi
done
if [ "$DRY" -eq 0 ]; then
  printf '%s\n' "$ID" >"$MARKER.tmp"
  mv -T "$MARKER.tmp" "$MARKER"
fi

[ "$old_kept" -eq 1 ] && say "previous release kept in $RELEASES/$OLD_ID"
say "release id $ID"

if [ "$RESTART" -eq 1 ]; then
  step "restart $SERVICE"
  if [ "$DRY" -eq 1 ]; then say "would: systemctl restart $SERVICE"
  else sudo systemctl restart "$SERVICE"; fi
elif [ -d "$RELEASES/$OLD_ID/server" ] && ! diff -qr "$RELEASES/$OLD_ID/server" "$PREFIX/server" >/dev/null 2>&1; then
  warn "server/ changed: restart the gateway when convenient (systemctl restart $SERVICE)"
fi

[ "$PRUNE_AFTER" -eq 1 ] && prune_all

step "done"
say "dist/index.html: $( [ -f "$(dist_root "$PREFIX/dist")/index.html" ] && echo present || echo MISSING )"
