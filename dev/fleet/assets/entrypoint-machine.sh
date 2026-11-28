#!/bin/bash
# Entrypoint for a fixture machine (machine-a / machine-b): install the
# authorised key, generate host keys, run sshd in the foreground.
#
# The public key arrives as a read-only bind mount rather than being baked into
# the image, so the image is the same for every checkout and no private key ever
# passes through a Dockerfile.
set -euo pipefail

mkdir -p /root/.ssh /run/sshd
chmod 700 /root/.ssh

if [[ -f /run/fixture/authorized_keys ]]; then
  install -m 600 /run/fixture/authorized_keys /root/.ssh/authorized_keys
else
  echo "warning: no /run/fixture/authorized_keys — sshd will refuse every login" >&2
  : >/root/.ssh/authorized_keys
  chmod 600 /root/.ssh/authorized_keys
fi

# Every container is a new machine: ssh-keygen -A is idempotent and makes the
# host keys sshd needs without them being part of the image.
ssh-keygen -A >/dev/null

# What this machine is, printed once so `docker compose logs machine-b` answers
# the question the fixture is asked most often ("which one is missing python3?").
if command -v python3 >/dev/null 2>&1; then
  echo "fixture machine $(hostname): python3 present ($(python3 -V 2>&1))"
else
  echo "fixture machine $(hostname): python3 ABSENT on purpose — file/transcript reads will fail"
fi
echo "fixture machine $(hostname): pi is the fixture stub at $(command -v pi || echo '(missing)')"

exec /usr/sbin/sshd -D -e
