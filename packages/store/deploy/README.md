# The lens's deploy lives at the repo root

The lens is installed **once per host** and shared by every gateway instance
there — not once per copy of the lens tree. Install, verify, upgrade and roll
back from the root of the repository:

- [`deploy/README.md`](../../../deploy/README.md)
- [`deploy/systemd/watchtower-lens.service`](../../../deploy/systemd/watchtower-lens.service)
- [`deploy/lens/install.sh`](../../../deploy/lens/install.sh)

In prose this service is **the lens**; its package, its directory and its unit
are `watchtower-lens`.
