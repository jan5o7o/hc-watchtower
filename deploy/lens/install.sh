#!/usr/bin/env bash
# Install or update the lens — the board service — on this host.
#
#   ./deploy/lens/install.sh                      # from a checkout (apps/watchtower-lens)
#   SOURCE=/path/to/apps/watchtower-lens ./deploy/lens/install.sh
#   PREFIX=~/.local/share/hc-watchtower-lens ./deploy/lens/install.sh
#
# Once per host, shared by every gateway there. Idempotent: the tree is rsynced
# without touching data/, the unit is rewritten only when its bytes change, and
# the service restarts only when the unit or the tree did.
#
# What it never does: delete or move the database (it is the only copy of the
# board), start a second lens, or invent a credential (the lens has no auth — it
# is trusted because it is on loopback).
set -euo pipefail

SUDO=${SUDO:-sudo}
SERVICE=${SERVICE:-watchtower-lens}
HOST=${HOST:-127.0.0.1}
PORT=${PORT:-5281}
PREFIX=${PREFIX:-$HOME/.local/share/hc-watchtower-lens}
DATA=$PREFIX/data
DB=$DATA/watchtower.sqlite
UNIT=/etc/systemd/system/$SERVICE.service
BUN=${BUN:-$(command -v bun || true)}
HERE=$(cd "$(dirname "$0")" && pwd)
SOURCE=${SOURCE:-$HERE/../../apps/watchtower-lens}

say() { printf '  %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ -f "$SOURCE/src/main.ts" ] || die "no lens source at $SOURCE — run from the repo, or set SOURCE="
[ -n "$BUN" ] && [ -x "$BUN" ] || die "bun not found — set BUN=/path/to/bun (a unit cannot see your shell's PATH)"

say "source $SOURCE -> $PREFIX"
mkdir -p "$PREFIX" "$DATA"
CHANGED=$(rsync -a --delete --itemize-changes \
  --exclude=data/ --exclude=node_modules/ --exclude=.git/ \
  --exclude='*.sqlite' --exclude='*.sqlite-wal' --exclude='*.sqlite-shm' \
  "$SOURCE/" "$PREFIX/")
say "${CHANGED:+synced}${CHANGED:-already up to date} (data/ untouched — db $DB)"

say "unit $UNIT"
RENDERED=$(mktemp)
sed -e "s#<user>#$(id -un)#g" -e "s#<checkout>#$PREFIX/..#" -e "s#<data>#$DATA#g" \
  "$HERE/../systemd/watchtower-lens.service" > "$RENDERED"
RESTART=0
if $SUDO cmp -s "$RENDERED" "$UNIT" 2>/dev/null; then
  say "already installed — unchanged"
else
  $SUDO install -m 644 "$RENDERED" "$UNIT"
  $SUDO systemctl daemon-reload
  say "installed"; RESTART=1
fi
rm -f "$RENDERED"
[ -n "$CHANGED" ] && RESTART=1

say "service $SERVICE"
if $SUDO systemctl is-active --quiet "$SERVICE"; then
  if [ "$RESTART" -eq 1 ]; then $SUDO systemctl restart "$SERVICE"; say "restarted"; else say "running, nothing changed"; fi
else
  $SUDO systemctl enable --now "$SERVICE"; say "enabled and started"
fi

say "verify http://$HOST:$PORT/health"
for _ in $(seq 1 10); do
  if BODY=$(curl -fsS --max-time 3 "http://$HOST:$PORT/health" 2>/dev/null); then
    case "$(printf '%s' "$BODY" | tr -d ' \n')" in
      *'"ok":true'*) say "$BODY"; say "done"; exit 0 ;;
    esac
  fi
  sleep 1
done
$SUDO journalctl -u "$SERVICE" -n 30 --no-pager || true
die "the lens is not answering http://$HOST:$PORT/health — see the journal above"
