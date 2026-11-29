#!/bin/bash
# Entrypoint for the fixture's host container — the machine the gateway and the
# store run on. It does three things and then hands off to the command:
#
#   1. makes the throwaway data volume writable (`/data`, a docker volume);
#   2. installs the ssh identity for machine-a / machine-b, with the mode ssh
#      insists on (a bind-mounted key arrives owned by the host's user, and
#      `ssh` refuses a key that anyone else can read);
#   3. starts nothing. Scenarios start the gateway themselves — "start the host
#      with no machines.json" has to be a decision a scenario makes, not
#      something the image did on its way up.
set -euo pipefail

# ── localhost has to mean 127.0.0.1, the way it does on the machine this
# fixture imitates ──
#
# Docker writes `::1 localhost` into /etc/hosts, and glibc's resolver prefers
# the IPv6 address. `bun run build` prerenders the shell by starting `vite
# preview` on `localhost` and then fetching it: node listens on ::1, undici's
# fetch connects to 127.0.0.1, and the build dies with
#   TypeError: fetch failed … connect ECONNREFUSED 127.0.0.1:<port>
# after printing `Prerendered 0 pages`. A real Debian host (this project's own
# deployment host, measured) has no `localhost` on its ::1 line, so "localhost"
# is unambiguously IPv4 — that is the shape restored here. /etc/hosts is a bind
# mount, so it is written in place: `sed -i` cannot rename a file over it.
if awk '$1 == "::1" && $2 == "localhost" { found = 1 } END { exit !found }' /etc/hosts; then
  awk 'BEGIN { OFS = "\t" }
       $1 == "::1" && $2 == "localhost" { $2 = "ip6-localhost"; print; next }
       { print }' /etc/hosts >/tmp/hosts.fixture
  cat /tmp/hosts.fixture >/etc/hosts
  echo "fixture host: localhost is 127.0.0.1 (dropped it from the ::1 line)"
fi

mkdir -p /data /root/.ssh
chmod 700 /root/.ssh

if [[ -f /keys/id_ed25519 ]]; then
  install -m 600 /keys/id_ed25519 /root/.ssh/id_ed25519
else
  echo "warning: /keys/id_ed25519 is missing — machine-a / machine-b will not accept this container" >&2
fi

# A fresh volume means a fresh cache: say so rather than letting a later reader
# wonder whether the data they see is left over from a previous run.
if [[ ! -f /data/watchtower/watchtower.sqlite ]]; then
  echo "fixture host: /data is empty (fresh volume, no gateway cache yet)"
fi

exec "$@"
