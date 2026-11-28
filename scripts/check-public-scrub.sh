#!/usr/bin/env bash
# Fails when one deployment's private details are still in the public tree.
#
#   ./scripts/check-public-scrub.sh            # gate: exit 1 on a real leak
#   ./scripts/check-public-scrub.sh --verbose  # print every tolerated hit too
#
# "Did we scrub the domains" has a mechanical answer, and it has to be
# re-checkable after every commit rather than remembered from a Tuesday. Wire it
# into CI and into `bun run check:public`.
#
# What FAILS
#   deployment domains      *.example.invalid-style real hostnames belonging to
#                           one operator's instances
#   tailnet/private IPs     a specific host's overlay addresses
#   the operator's identity a personal username or home directory — machine names
#                           are one thing, a person is another
#
# The deployment-specific patterns themselves are NOT in this file: a public
# repository that lists the hostname it is hiding has published it. See the
# SECRETS block below for where they come from.
#
# What is TOLERATED, deliberately
#   attribution lines       an icon's author site and the theme engine the
#                           palettes came from are facts about the work
#   test fixtures           `*.test.ts`, `*.check.ts`, `tests/`: machine names and
#                           `/home/<user>` in fixtures are data, not deployment,
#                           and renaming 40 files would buy nothing (see
#                           docs/public-release-checklist.md)
#   names to be relocated   host runbooks and the one-tenant deploy tree, listed
#                           in MOVING below: reported as a warning, and that
#                           count is the "not ready to publish" signal
set -uo pipefail
cd "$(dirname "$0")/.."

VERBOSE=0
[ "${1:-}" = "--verbose" ] && VERBOSE=1

# 1. Secrets that must never ship, whatever the deployment.
#
# This set is *generic* on purpose: the moment a public repository lists a
# private deployment's hostname, tailnet address or operator name as a pattern to
# match, the pattern is the leak. So the deployment-specific half comes from
# somewhere the tree does not carry:
#
#   scripts/.scrub-leak        (gitignored) one extended regex per line
#   $WATCHTOWER_SCRUB_LEAK     the same, as a single pattern, for CI or a shell
#
# A public clone has neither, and the gate still catches the thing that matters
# anywhere: a token, a private key, a provider key pasted into source.
SECRETS='sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{12,}|xox[bap]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----'

LEAK="$SECRETS"
if [ -n "${WATCHTOWER_SCRUB_LEAK:-}" ]; then
  LEAK="$LEAK|${WATCHTOWER_SCRUB_LEAK}"
fi
if [ -f scripts/.scrub-leak ]; then
  while IFS= read -r pattern; do
    case "$pattern" in ''|'#'*) continue ;; esac
    LEAK="$LEAK|$pattern"
  done < scripts/.scrub-leak
fi

# 2. Machine names and home directories: worth cleaning out of prose, harmless in
#    a fixture. Also deployment-specific, so also from the local file — the
#    generic default is the placeholder convention the docs use.
SOFT=''
if [ -f scripts/.scrub-soft ]; then
  while IFS= read -r pattern; do
    case "$pattern" in ''|'#'*) continue ;; esac
    SOFT="$SOFT${SOFT:+|}$pattern"
  done < scripts/.scrub-soft
fi

ATTRIB='^(ATTRIBUTIONS\.md|NOTICE|docs/themes\.md|apps/watchtower/src/lib/themes\.ts|scripts/check-public-scrub\.sh):'
FIXTURE='(\.test\.ts|\.check\.ts|^tests/|^dev/fleet/):'
MOVING='^$'   # nothing left to relocate: every private file has moved

status=0

# ---- hard failures -------------------------------------------------------
hard=$(git grep -nE "$LEAK" -- . ':!bun.lock' 2>/dev/null | grep -vE "$ATTRIB" || true)
if [ -n "$hard" ]; then
  public=$(printf '%s\n' "$hard" | grep -vE "$MOVING" || true)
  moving=$(printf '%s\n' "$hard" | grep -E "$MOVING" || true)
  if [ -n "$public" ]; then
    printf 'public-scrub: FAILED — %s deployment detail(s) in a file that ships:\n' \
      "$(printf '%s\n' "$public" | wc -l | tr -d ' ')"
    printf '%s\n' "$public" | sed 's/^/    /'
    status=1
  fi
  if [ -n "$moving" ]; then
    printf 'public-scrub: %s detail(s) in %s file(s) that must MOVE before publication:\n' \
      "$(printf '%s\n' "$moving" | wc -l | tr -d ' ')" \
      "$(printf '%s\n' "$moving" | cut -d: -f1 | sort -u | wc -l | tr -d ' ')"
    printf '%s\n' "$moving" | cut -d: -f1 | sort | uniq -c | sort -rn | sed 's/^/    /'
    [ "$VERBOSE" -eq 1 ] && printf '%s\n' "$moving" | sed 's/^/    /'
    status=1
  fi
fi

# ---- tolerated, but counted ---------------------------------------------
# Only when a private pattern list exists: an empty pattern would match every
# line, and a gate that reports 5916 "hits" is a gate people disable.
if [ -n "$SOFT" ]; then
  soft=$(git grep -nE "$SOFT" -- . ':!bun.lock' 2>/dev/null | grep -vE "$ATTRIB" | grep -vE "$FIXTURE" | grep -vE "$MOVING" || true)
  if [ -n "$soft" ]; then
    printf 'public-scrub: %s machine name(s)/path(s) in prose or source (tolerated; fixtures excluded):\n' \
      "$(printf '%s\n' "$soft" | wc -l | tr -d ' ')"
    printf '%s\n' "$soft" | cut -d: -f1 | sort | uniq -c | sort -rn | sed 's/^/    /'
    [ "$VERBOSE" -eq 1 ] && printf '%s\n' "$soft" | sed 's/^/    /'
  fi
fi

if [ "$status" -eq 0 ]; then
  printf 'public-scrub: clean — no deployment domain, address or identity in a shipping file\n'
fi
exit "$status"
