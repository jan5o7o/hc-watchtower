#!/bin/bash
# Entrypoint for the demo's host container — the machine the gateway and the store
# run on. In order:
#
#   1. localhost → 127.0.0.1 (docker's ::1 line breaks the app's own probes);
#   2. the throwaway ssh identity, at the mode ssh insists on;
#   3. `hc machine add machine-a` — the *core's* link, which is separate from the
#      gateway's ssh path and is what makes a terminal exist at all;
#   4. the store in the background, then the gateway (exec'd, so it is pid 1's job).
#
# No machines.json is written here. A fresh volume means "this host and nothing
# else" — the gateway's own rule for a single machine — and machine-a is
# registered afterwards by demo/assets/seed-board.sh through `POST /api/machines`,
# which is the same tap the machines page uses and which writes all three rows
# (the registry, the cache, the board's machine).
set -euo pipefail

# ── localhost ──────────────────────────────────────────────────────────────
if awk '$1 == "::1" && $2 == "localhost" { found = 1 } END { exit !found }' /etc/hosts; then
  awk 'BEGIN{OFS="\t"} $1 == "::1" && $2 == "localhost" { $2 = "ip6-localhost"; print; next } { print }' \
    /etc/hosts >/tmp/hosts.demo
  cat /tmp/hosts.demo >/etc/hosts
  echo "demo host: localhost is 127.0.0.1 (dropped it from the ::1 line)"
fi

mkdir -p /data/watchtower /data/store /root/.ssh
chmod 700 /root/.ssh

if [[ -f /keys/id_ed25519 ]]; then
  install -m 600 /keys/id_ed25519 /root/.ssh/id_ed25519
else
  echo "error: /keys/id_ed25519 is missing — machine-a will not accept this container" >&2
  exit 1
fi

# ── the core's link to machine-a ───────────────────────────────────────────
# `hc machine add` authenticates once and keeps an ssh master for the life of the
# core; it is not the gateway's ssh path (see docs/machine-access.md). Retried
# because "machine-a is healthy" means sshd answered, not that it is ready to be
# provisioned.
if ! hc machine ls 2>/dev/null | grep -q 'machine-a'; then
  for attempt in $(seq 1 30); do
    if hc machine add machine-a --name machine-a --install >/tmp/hc-add.log 2>&1; then
      echo "demo host: hc machine add machine-a — done"
      break
    fi
    if [[ $attempt -eq 30 ]]; then
      echo "warning: could not add machine-a to the core; the board will show it unreachable" >&2
      tail -5 /tmp/hc-add.log >&2 || true
    fi
    sleep 2
  done
fi

# ── the SPA, then the store, then the gateway ───────────────────────────────
# Built here rather than in the image: the build prerenders the shell by starting
# `vite preview` on `localhost` and fetching it, which needs the /etc/hosts fix
# above — and /etc/hosts is read-only during a docker build.
if [[ ! -f /app/apps/watchtower/dist/client/index.html ]]; then
  echo "demo host: building the SPA (first boot only)"
  (cd /app && bun run build) || { echo "error: the build failed" >&2; exit 1; }
fi

# ── the store, then the gateway ─────────────────────────────────────────────
echo "demo host: starting the store on 127.0.0.1:5281 (db /data/store/watchtower.sqlite)"
# The store through the repo's own script (`bun --cwd=packages/store run
# start`), not a hand-built argv: the flag takes `=`, and a wrong spelling here
# prints bun's help and leaves nothing listening.
(cd /app && bun run serve:store) &

for _ in $(seq 1 40); do
  curl -fsS --max-time 2 http://127.0.0.1:5281/health >/dev/null 2>&1 && break
  sleep 1
done

exec "$@"
