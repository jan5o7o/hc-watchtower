#!/bin/bash
# Entrypoint for machine-a: authorise the throwaway key, seed pi's default model,
# then hand pid 1 to sshd.
set -euo pipefail

mkdir -p /root/.ssh /run/sshd
chmod 700 /root/.ssh

# sshd refuses a key file anyone can read, and a bind-mounted file arrives owned
# by the host's user with the host's mode — so it is copied, not referenced.
if [[ -f /run/demo/authorized_keys ]]; then
  install -m 600 /run/demo/authorized_keys /root/.ssh/authorized_keys
else
  echo "error: /run/demo/authorized_keys is missing — nothing will be able to log in" >&2
  exit 1
fi

# pi's config. Two sources, in this order:
#
#   1. /run/demo/pi — a config the person asked the demo to reuse (their own
#      ~/.pi/agent, copied by demo.sh under DEMO_PI_CONFIG=1). Copied here so this
#      container writes nothing back into the host's files.
#   2. otherwise, a minimal default: the provider demo.sh inferred, and a model
#      only when one was named. An empty model leaves pi's own default alone —
#      inventing a model id for a provider nobody named is worse than a default a
#      person can see and change.
#
# Credentials themselves come from the environment (whichever `*_API_KEY` the
# demo was allowed to pass) or from the copied auth.json.
mkdir -p /root/.pi/agent
if compgen -G '/run/demo/pi/*' >/dev/null 2>&1; then
  for f in /run/demo/pi/*; do
    install -m 600 "$f" "/root/.pi/agent/$(basename "$f")"
  done
  echo "machine-a: pi config copied from the host's ~/.pi/agent (provider ${DEMO_PROVIDER:-as configured})"
elif [[ ! -f /root/.pi/agent/settings.json ]]; then
  if [[ -n "${DEMO_MODEL:-}" ]]; then
    printf '{\n  "defaultProvider": "%s",\n  "defaultModel": "%s",\n  "theme": "dark"\n}\n' \
      "${DEMO_PROVIDER:-openrouter}" "$DEMO_MODEL" > /root/.pi/agent/settings.json
  else
    printf '{\n  "defaultProvider": "%s",\n  "theme": "dark"\n}\n' \
      "${DEMO_PROVIDER:-openrouter}" > /root/.pi/agent/settings.json
  fi
fi

# Its own host key, on every start: the image carries none on purpose.
if [[ ! -f /etc/ssh/ssh_host_ed25519_key ]]; then
  ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key
fi

echo "machine-a: pi $(pi --version 2>/dev/null || echo 'does not run') — provider ${DEMO_PROVIDER:-unset}${DEMO_MODEL:+, model $DEMO_MODEL}"
echo "machine-a: checkout /work/demo-repo ($(git -C /work/demo-repo rev-parse --short HEAD 2>/dev/null || echo 'no git'))"

exec /usr/sbin/sshd -D -e
