#!/usr/bin/env bash
# shellcheck shell=bash
#
# Helpers available *inside* the fixture host container. Copied to
# /opt/fixture/scenario-lib.sh by dev/fleet/Dockerfile.host and sourced by each
# scenario's inner script.
#
# Nothing here knows what is being tested: it counts PASS/FAIL lines, fetches a
# URL and reads one field out of a JSON body. The claims live in the scenarios.

FAILS=0
CHECKS=0

ok()  { CHECKS=$((CHECKS + 1)); printf 'PASS  %s\n' "$*"; }
bad() { CHECKS=$((CHECKS + 1)); FAILS=$((FAILS + 1)); printf 'FAIL  %s\n' "$*"; }

# check_eq <what> <want> <got>
check_eq() {
  if [[ "$2" == "$3" ]]; then ok "$1 ($3)"; else bad "$1 — expected '$2', got '$3'"; fi
}

# check_contains <what> <needle> <haystack...>
check_contains() {
  local what="$1" needle="$2"; shift 2
  if printf '%s' "$*" | grep -qF -- "$needle"; then ok "$what"; else bad "$what — '$needle' not found"; fi
}

# check_absent <what> <needle> <haystack...>
check_absent() {
  local what="$1" needle="$2"; shift 2
  if printf '%s' "$*" | grep -qiF -- "$needle"; then
    bad "$what — '$needle' is present"
  else
    ok "$what"
  fi
}

# fetch <url> — sets HTTP_CODE and HTTP_BODY. Never throws on a non-2xx: the
# whole point of several checks is the status code.
HTTP_CODE=000
HTTP_BODY=''
HTTP_TYPE=''
fetch() {
  local tmp
  tmp="$(mktemp)"
  # -o body and -w code in one call: reading only the code would lose the
  # error the app said, and reading only the body would lose the status.
  HTTP_CODE="$(curl -sS -m 8 -o "$tmp" -w '%{http_code}' -D /tmp/.fixture-headers "$1" 2>/dev/null || true)"
  HTTP_BODY="$(cat "$tmp" 2>/dev/null || true)"
  HTTP_TYPE="$(tr -d '\r' </tmp/.fixture-headers 2>/dev/null | awk 'tolower($1)=="content-type:"{print $2}' | tail -1)"
  rm -f "$tmp" /tmp/.fixture-headers
  [[ -n "$HTTP_CODE" ]] || HTTP_CODE=000
}

# wait_http <url> <want-code> [seconds]
wait_http() {
  local url="$1" want="$2" secs="${3:-60}" start=$SECONDS
  while (( SECONDS - start < secs )); do
    fetch "$url"
    [[ "$HTTP_CODE" == "$want" ]] && return 0
    sleep 0.25
  done
  return 1
}

# json_field <expr-on-'d'> — d is the parsed body of $1... no: keep it explicit.
# json_get <json> <python-expr over `d`>
json_get() {
  python3 -c 'import json,sys
d = json.loads(sys.argv[1])
print(eval(sys.argv[2], {"d": d}))' "$1" "$2" 2>/dev/null || true
}

# summary — one line, then the exit code a CI job or a person can trust.
summary() {
  printf '\n%s  %d checks, %d failed\n' "$([[ $FAILS -eq 0 ]] && echo PASS || echo FAIL)" "$CHECKS" "$FAILS"
  [[ $FAILS -eq 0 ]]
}
