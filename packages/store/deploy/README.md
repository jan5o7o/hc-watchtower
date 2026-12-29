# The store's deploy templates live at the repo root

The store is embedded in the gateway by default — no service of its own. Only a
host that shares one board across several gateways runs it as a standalone
service (`WATCHTOWER_STORE=standalone` on the gateways); it is installed **once
per host**, not once per gateway.

Templates and installer:

- [`deploy/README.md`](../../../deploy/README.md)
- [`deploy/systemd/hc-watchtower-store.service`](../../../deploy/systemd/hc-watchtower-store.service)
- [`deploy/store/install.sh`](../../../deploy/store/install.sh)

In prose this module is **the store**; its package is `@watchtower/store` (and
it was formerly `apps/watchtower-lens`, "the lens").
