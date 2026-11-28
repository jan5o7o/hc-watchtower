#!/usr/bin/env bash
#
# seed-board.sh — give the demo something to look at: one machine, one project,
# one ready card.
#
# Runs *inside the host container* against the gateway's own loopback
# (127.0.0.1:5270) — the same API a browser talks to through the published port,
# so what this seeds is what the page then shows. Idempotent: a second run finds what the
# first one made and changes nothing, which is what makes `demo.sh up` safe to
# repeat.
#
#   (run by demo.sh, inside the host container)
#
#   ./demo/assets/seed-board.sh                  # $DEMO_URL, default 127.0.0.1:5270
set -euo pipefail

BASE=${DEMO_URL:-http://127.0.0.1:5270}
say() { printf '   %s\n' "$*"; }

api() { curl -sS --max-time 15 -H 'content-type: application/json' "$@"; }

# One JSON field out of a response, or empty — never a thrown error, so a refusal
# reads as "not there yet" instead of killing the seed.
field() { python3 -c 'import json,sys
try: print(json.load(sys.stdin).get(sys.argv[1], ""))
except Exception: print("")' "$1" 2>/dev/null || true; }

# ── the machine ────────────────────────────────────────────────────────────
# Registering it is the gateway's real path: it writes machines.json, the cache
# row, and the board's own machine row (which a project needs before it can name
# a checkout on it). It can only succeed while the core dials the machine, which
# is why the entrypoint runs `hc machine add` first.
if api "$BASE/api/machines" | python3 -c 'import json,sys
print("yes" if any(m.get("id") == "machine-a" for m in json.load(sys.stdin)) else "")' | grep -q yes; then
  say "machine-a is registered"
else
  api -X POST "$BASE/api/machines" -d '{"name":"machine-a","label":"machine-a"}' >/dev/null
  say "registered machine-a"
fi

# ── the project ────────────────────────────────────────────────────────────
# Repo-anchored, with `demo/demo-repo` as its name rather than a clone target:
# the repo field is metadata (the board's word for "this is a code project"), and
# nothing here reaches GitHub. The checkout a card runs in is the *space* added
# below — which is exactly how a real install attaches an existing folder.
PROJECT=$(api "$BASE/api/projects" | python3 -c 'import json,sys
for p in json.load(sys.stdin):
    if p.get("name") == "Demo": print(p.get("id","")); break' 2>/dev/null || true)

if [ -n "$PROJECT" ]; then
  say "project Demo already exists ($PROJECT)"
else
  PROJECT=$(api -X POST "$BASE/api/projects" -d '{
    "name": "Demo",
    "repo": "demo/demo-repo",
    "defaultBranch": "main",
    "notes": "The demo project. Its cards run in /work/demo-repo on machine-a."
  }' | field id)
  if [ -z "$PROJECT" ]; then
    echo "   could not create the demo project — the machines tab still works" >&2
    exit 1
  fi
  say "created project Demo ($PROJECT)"
fi

# The space: a machine *and* a folder, which is where a card actually runs. The
# directory already exists on machine-a (it is in the image, with one commit), so
# this is the "attach a checkout you already have" path, not "create a workspace".
if api "$BASE/api/projects/$PROJECT/workspaces" | grep -q '/work/demo-repo'; then
  say "space machine-a:/work/demo-repo already attached"
else
  api -X POST "$BASE/api/projects/$PROJECT/workspaces" \
    -d '{"machineId":"machine-a","path":"/work/demo-repo","branch":"main"}' >/dev/null
  say "attached machine-a:/work/demo-repo"
fi

# ── the cards ──────────────────────────────────────────────────────────────
# Three, because a board with one card on it teaches nothing: a ready card, a
# second ready card that can queue behind the first, and a proposed one in the
# backlog — the three states a person meets in the first minute.
TITLE='Add the first test to demo-repo'
if api "$BASE/api/tasks?project=$PROJECT" | grep -qF "$TITLE"; then
  say "the demo cards are already on the board"
  exit 0
fi

card() { # card <title> <state> <brief> <acceptance>
  local id
  local response
  response=$(api -X POST "$BASE/api/tasks" -d "{
    \"projectId\": \"$PROJECT\",
    \"state\": \"$2\",
    \"title\": \"$1\",
    \"brief\": \"$3\",
    \"acceptance\": \"$4\"
  }")
  id=$(printf '%s' "$response" | field id)
  # Say *why*: "could not create the card" with the API's answer next to it is the
  # difference between a five-second fix and a debugging session in a container.
  [ -n "$id" ] || { echo "   could not create the card: $1 -> $(printf '%s' "$response" | head -c 200)" >&2; return 1; }
  printf '%s' "$id"
}

CARD=$(card "$TITLE" ready \
  "In /work/demo-repo on machine-a, add tests/ok.test.mjs (node --test: one test asserting 1 + 1 === 2) and a test script in package.json that runs it (node --test). Change nothing else in the repo." \
  "cd /work/demo-repo && npm test")
say "created card $CARD (ready)"

# Where a card *runs* is its own machine and cwd, not its lane.
api -X PATCH "$BASE/api/tasks/$CARD" -d '{"machineId":"machine-a","cwd":"/work/demo-repo"}' >/dev/null
say "card targets machine-a:/work/demo-repo"

# Note the single quotes inside the JSON: a `\"` in a shell double-quoted string
# becomes a bare `"`, which breaks the payload. JSON strings take `'` happily.
SECOND=$(card 'Say what the demo does, in the repo README' ready \
  "In /work/demo-repo on machine-a, add a '## the demo' section to README.md that says what this checkout is for in two sentences. Leave package.json alone." \
  "cd /work/demo-repo && grep -q '## the demo' README.md")
api -X PATCH "$BASE/api/tasks/$SECOND" -d '{"machineId":"machine-a","cwd":"/work/demo-repo"}' >/dev/null
say "created card $SECOND (ready, same checkout — queue it behind the first)"

THIRD=$(card 'Propose the next two cards' backlog \
  "Read /work/demo-repo and propose two cards for it. Do not change anything: your final message carries the CARD: lines." \
  "echo proposed")
say "created card $THIRD (backlog — an agent's proposal lands here, a person triages it)"
