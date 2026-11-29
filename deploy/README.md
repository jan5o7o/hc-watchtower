# deploy/ — templates, not somebody's host

Two shapes, and nothing here installs both:

| what | how many per host | port |
|---|---|---|
| **the gateway** — API + SPA, with the board embedded | one or more (e.g. stage + prod) | 5270 (loopback, behind a proxy) |
| **the store** — the board as a service, only when gateways share one | **exactly one**, if a host shares a board | 5281 (loopback) |

The default is the first row alone: the gateway embeds the store, so it needs no
port and no second unit, and a second gateway on the host is a sandbox with its own
board. Sharing is the opt-in: `WATCHTOWER_STORE=standalone` on every gateway, and the
store unit installed once, first. In that shape a gateway only *talks* to
`127.0.0.1:5281` and never starts a store of its own — a second writer is a second
writer for the same board, and a card that moves in one looks stale in the other. An
embedded gateway that finds `:5281` already answering refuses to boot for the same
reason; `WATCHTOWER_STORE_OWN=1` is how a host says its second board is deliberate.

Everything in this directory is a **template**. Replace `<angle-bracket>` values,
copy the unit somewhere systemd reads, and run it as the user that owns the
checkout. There is deliberately no installer that guesses: a script that decides
your hostname and paths is a script that can publish a socket into the wrong
directory (see the reverse-forward rule in [`../docs/deployment.md`](../docs/deployment.md)).

| file | what it is |
|---|---|
| [`systemd/hc-watchtower.service`](./systemd/hc-watchtower.service) | the gateway unit |
| [`systemd/hc-watchtower-store.service`](./systemd/hc-watchtower-store.service) | the store unit, only for a host that shares one board |
| [`nginx/hc-watchtower.conf`](./nginx/hc-watchtower.conf) | a reverse proxy with the four lines that are load-bearing |
| [`store/install.sh`](./store/install.sh) | rsync + unit + restart, for the store service only |
| [`systemd/hc-watchtower-prune.service`](./systemd/hc-watchtower-prune.service) + [`.timer`](./systemd/hc-watchtower-prune.timer) | the daily prune of old releases and carried-forward chunks |
| [`../scripts/release.sh`](../scripts/release.sh) | atomic release swap (`renameat2`), old-chunk carry-forward, prune |
| [`../scripts/release.check.sh`](../scripts/release.check.sh) | proves the swap has no absent window and the old chunk still answers 200 |
| [`../install.sh`](../install.sh) | the whole thing, and it asks the few questions that matter: build, env file, unit, start, doctor (`--yes` for no questions, `--dry-run` for the plan only) |
| [`machines.example.json`](./machines.example.json) | the shape of the fleet registry |

## The env file

Both units read one file, mode 600, never in the repo:

```bash
sudo install -m 600 /dev/null /etc/hc-watchtower.env
sudo tee /etc/hc-watchtower.env >/dev/null <<'ENV'
BASIC_AUTH_USER=<user>
BASIC_AUTH_PASS=<long random>
PORT=5270
HOST=127.0.0.1
WATCHTOWER_DATA=/home/<user>/.local/share/watchtower
WATCHTOWER_MACHINES=/home/<user>/.local/share/watchtower/machines.json
WATCHTOWER_LENS_URL=http://127.0.0.1:5281
ENV
```

`AUTH_SECRET` is optional: unset, a 32-byte key is generated once at
`<data>/auth-secret` (mode 600). Set it if you want two hosts to accept the same
cookie — you almost certainly do not.

## Before the first boot

- `<data>/machines.json` **must** name every machine explicitly. An empty array is
  a boot failure, not a fallback; with no file at all the gateway derives this host
  and nothing else. `machines.example.json` is the shape.
- The gateway needs its **own** ssh key to each machine as well as `hc`'s link —
  without it, sessions run and nothing can be read. [`../docs/machine-access.md`](../docs/machine-access.md).
