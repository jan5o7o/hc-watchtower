#!/usr/bin/env bash
#
# export-to-public.sh — turn a private branch into a patch the public repo can apply.
#
#   ./scripts/export-to-public.sh <branch> [base]
#
#   <branch>  the private branch to export (default: the current branch)
#   [base]    what to diff against (default: upstream/dev)
#
# Why a script: the one check that matters before an export is `check:public` *with
# the operator's own scrub lists*, and those are gitignored — they exist in a private
# clone and nowhere else. Running it here, and refusing to write a patch if it fails,
# is the whole point. A public clone can only run the generic half of that check and
# will pass trivially.
#
# It writes one file and changes nothing: no commits, no branches, no pushes.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE=${2:-upstream/dev}
BRANCH=${1:-$(git rev-parse --abbrev-ref HEAD)}
OUT=${OUT:-/tmp/hc-watchtower-export.patch}

say() { printf '  %s\n' "$*"; }
die() { printf 'export: %s\n' "$*" >&2; exit 1; }

# `bun` is not always on PATH — on the host this runs on it lives in ~/.bun/bin.
# Resolve it once, and say which one, so "gates" cannot silently be the wrong bun.
BUN=${BUN:-$(command -v bun 2>/dev/null || true)}
[ -n "$BUN" ] || BUN=$HOME/.bun/bin/bun
[ -x "$BUN" ] || die "bun not found — set BUN=/path/to/bun"
say "bun       $BUN"

git rev-parse --verify "$BRANCH" >/dev/null 2>&1 || die "no such branch: $BRANCH"
git rev-parse --verify "$BASE" >/dev/null 2>&1 || die "no such base: $BASE (is the public repo a remote named 'upstream'?)"

# A private clone must have the real scrub patterns, or the check below is theatre.
if [ ! -f scripts/.scrub-leak ]; then
  say 'warning: scripts/.scrub-leak is missing — check:public will only run its generic half'
  say '         (expected in a public clone; in a private one it means the file is gone)'
fi

step() { printf '\n== %s\n' "$*"; }

step "commits to export"
say "$(git rev-list --count "$BASE..$BRANCH") commit(s), $BRANCH against $BASE"
git --no-pager log --oneline "$BASE..$BRANCH" | sed 's/^/  /'
git rev-list --count "$BASE..$BRANCH" | grep -qv '^0$' || die "nothing to export: $BRANCH is $BASE"

# The working tree must be clean: a patch made from a dirty tree silently drops edits.
[ -z "$(git status --porcelain)" ] || die "the working tree has changes — commit or stash them first"

step "gates (with this clone's scrub lists)"
"$BUN" run typecheck
"$BUN" run typecheck:tsc
"$BUN" run test
"$BUN" run check:hc
"$BUN" run check:public || die "check:public failed — this branch is not safe to export"

step "patch"
git format-patch "$BASE..$BRANCH" --stdout >"$OUT"
say "$(grep -c '^From ' "$OUT") patch(es) in $OUT ($(wc -c <"$OUT" | tr -d ' ') bytes)"

cat <<EOF

Next, on a clone of the public repository:

  git fetch origin && git checkout -b <name> origin/dev
  git am $OUT
  # rewrite the messages for a public reader, then:
  git push -u origin <name>
  gh pr create --base dev

Rewrite each message: a private SHA means nothing publicly, and the message is what
a future reader has. Export again any time — this script changes nothing here.
EOF
