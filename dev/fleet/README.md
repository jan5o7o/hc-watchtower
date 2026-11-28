# dev/fleet — a docker test fixture for a fleet of machines

Three containers and two scripts that answer questions about this app that
nothing else can answer cheaply: *what does a **clean install** look like*, and
*what happens when a fleet machine is not everything it should be*.

> ## This is a test fixture, not a distribution
>
> **Nothing here is a supported image.** It is not built in CI, it is not
> published anywhere, it is not versioned with the app, and the app's `README.md`
> does not mention it — deliberately. The supported way to run watchtower is
> [`deploy/`](../../deploy) on a machine you own, with a real
> `hc` core, real machines, a real lens and a proxy in front; this directory
> exists so a developer can reproduce a *first boot* or a *half-broken machine*
> in about a minute, and that is all it is for. The pi here is a stub, the ssh
> keys are throwaway, the machines are containers on one docker network, and
> nothing in it has ever been exposed to the internet. Do not add it to a
> release, do not point a user at it, and do not treat a green run here as
> evidence that a release is good: **Phase 8 of the release checklist (a real
> clean machine, a real core, a real host) still applies**, in full. This
> fixture narrows what can go wrong between you and that machine; it does not
> replace it.

## The three containers

| service | what it is | what is real about it |
|---|---|---|
| `host` | the machine the **gateway** (SPA + `/api` + `/ws`, port 5270) and the **lens** (board service, port 5281) run on | debian-slim + the host's own `bun` and `hc` binaries + node 22 + `openssh-client` + `python3` + `git`. A fresh data volume, no `machines.json`, no built SPA, no `node_modules` |
| `machine-a` | a fleet machine, healthy | `sshd` (key auth only), `python3` (so the file drawer, the folder picker and the transcript reader work), node 22, the pi stub |
| `machine-b` | a fleet machine that is *almost* fine | the same, **without `python3`** — so `ssh machine-b 'python3 -c …'` fails while an `hc` terminal on it is live and attachable. That is the "live terminal, empty transcript" state |

Two things are fake, on purpose:

- **`pi` is a stub** (`assets/fake-pi`). It answers `--version` the way
  `probePi` asks, and otherwise stays alive so a terminal is live. It has no
  model, tools or transcript — it is a `#!/usr/bin/env node` script so it keeps
  the real pi's shape (and the real pi's footgun: no node on `PATH` means
  `/usr/bin/env: 'node': No such file or directory`).
- **the ssh keys are throwaway.** `lib.sh` generates one ed25519 pair into
  `.keys/` (gitignored) the first time a scenario runs; the public half is
  mounted into the machines and the private half into the host. Nothing is
  baked into an image and nothing is committed.

## Requirements

- docker + `docker compose` (built and run against Docker 29.9.2 / compose v5.6.1)
- `rsync` and `ssh-keygen` on the docker host (the fixture stages a context and
  generates its key there). `curl` is used only *inside* the containers
- `bun` and `herdr-core` **on the docker host**: `lib.sh` copies those two
  binaries into the build context instead of downloading them, so the containers
  run the same `hc` the developer is testing against (override with `BUN_BIN` /
  `HERDR_CORE_BIN`). `herdr-core` is expected at `~/.local/bin/herdr-core`.
- network: `apt-get` for the images (one build, then cached), and `bun install`
  inside scenario 02 **on every run** — the container is new each time, so there
  is no module cache to inherit. That install is the one part of the fixture
  that cannot be made offline; it takes ~2 s here and is the honest cost of
  testing a clean install.

## Run a scenario

```bash
dev/fleet/scenarios/01-fresh-boot.sh        # what a clean install knows about machines
dev/fleet/scenarios/02-clean-install.sh     # install, build, lens, gateway, lens-down
```

Each script is self-contained: it stages the build context, generates the keys
if needed, builds the images (a cache hit after the first time), starts a fresh
container on a throwaway volume, runs its checks *inside* the container, prints
`PASS`/`FAIL` per check, and tears everything down again (`docker compose down
-v`, which deletes the `fleet-data` volume too). Exit status is 0 only if every
check passed.

```bash
KEEP=1 dev/fleet/scenarios/02-clean-install.sh   # leave the containers running
```

With `KEEP=1` the containers stay up, scenario 02 leaves its lens and gateway
running, and **`http://127.0.0.1:15270/` is the build it made** — a real app in a
real browser (`node apps/watchtower/tools/shot.mjs http://127.0.0.1:15270/machines
out.png 1280 800`) showing one machine called `host`, its own, and nothing else.
The port is loopback-only on the docker host, so it does not open this app to
anything but you. Clean up by hand afterwards — nothing else on this host will:

```bash
docker compose -f dev/fleet/compose.yml down -v
```

The three **images** stay behind (they are the expensive part, and the next run reuses
them): `docker image rm hc-watchtower-fleet/host:dev hc-watchtower-fleet/machine-healthy:dev
hc-watchtower-fleet/machine-no-python3:dev` removes those too, and the next scenario
rebuilds them from scratch.

That is the *only* way this fixture is removed, and it can only touch the
`hc-watchtower-fleet` compose project: its containers, its network and its one
volume. It never mounts `~/.local/share/watchtower`, the repo's `data/`, or a
shared lens database, and it never runs `hc server stop` on anything but the
core it started in its own container.

The whole fleet (both machines) is `docker compose -f dev/fleet/compose.yml up
-d`; the scenarios use `up -d --no-deps host` because neither of them needs a
machine — that is what makes them a minute, not five.

## What each scenario claims

### 01 — fresh boot

A gateway on a machine that has never seen this app: empty data volume, no
`machines.json`, no `WATCHTOWER_MACHINES`. It asserts

- **(a)** the machines it reports are exactly one, this host, with no target;
- **(b)** the boot spawned no reverse ssh forward (`ssh -N -R …`), which is the
  other thing a hardcoded remote machine does — it publishes this machine's
  stream socket into somebody else's home directory.

Both are measured two ways. `/api/machines` is the gateway's own registry, and
the ssh spy records every ssh argv before the real binary runs. The gateway's ssh
reads are the only thing that should appear there; a 12-second `ps` sample runs
alongside it, because a spy proves a *spawn* and only `ps` proves a *surviving*
process.

Against the commit that still carried the built-in fleet it fails 5 of 10 checks:
three machines it was never told about, and two reverse forwards published into
`/home/deploy/…` and `/Users/you/…` — users that do not exist on the container.
That is the fixture working, not the fixture broken — see "Reading a failure"
below.

### 02 — clean install

On a container with no `node_modules` and no `dist`:

1. `bun install --frozen-lockfile` (the lockfile alone is enough);
2. `bun run build` produces `dist/client/index.html`;
3. the lens answers `:5281/health` with `ok: true` and writes its database onto
   the throwaway volume;
4. the gateway answers `GET /api/health` 200, with its cache on that same
   volume;
5. `GET /` serves the shell that is on disk — the same chunk hash, and that
   chunk fetches as javascript;
6. **with the lens stopped**, `GET /api/projects` answers **502
   `lens_unreachable`** — the gateway's own refusal, not an empty list and not a
   500.

That last check is why, with `KEEP=1`, the page you find at `:15270` opens on a
red "the lens is not running on this host": the scenario killed it on purpose and
left it dead. Start it again in the container
(`docker compose -f dev/fleet/compose.yml exec -d host bash -c
'WATCHTOWER_LENS_PORT=5281 WATCHTOWER_LENS_DB=/data/lens/watchtower.sqlite bun
apps/watchtower-lens/src/main.ts'`) if you want to click around.

## Reading a failure

A `FAIL` line is an answer, not a broken fixture. The two claims in scenario 01
are exactly the kind of thing a regression reintroduces quietly (a seed list that
reappears in `server/config.ts`, a forward published at a path nobody declared),
and a fixture that could only ever print `PASS` would be worthless. Before
changing either scenario, check which of these you are looking at:

- the tree genuinely does that (the check is right, the app is wrong), or
- the check's *premise* moved (a route was renamed, `/api/machines` changed
  shape) — the output says which, because it prints the response and the argv it
  read rather than only a verdict.

## Wiring the machines in (what the fixture is for, beyond the two scripts)

`machine-a` and `machine-b` are connected by `hostname` on the compose network,
so both links the app has can reach them from inside `host`:

```bash
docker compose -f dev/fleet/compose.yml up -d
docker compose -f dev/fleet/compose.yml exec host bash
```

Inside that shell:

```bash
# 1. hc's own link: this copies hc onto the machine and its terminal list
hc machine add machine-a --name machine-a --install
hc run --on machine-a -- pi            # a live stub terminal on machine-a
hc ls --all --json

# 2. the gateway's own link (ssh + python3), which is a separate key and a
#    separate config entry — see docs/machine-access.md
ssh machine-a 'python3 -c "print(1+1)"'   # -> 2
ssh machine-b 'python3 -c "print(1+1)"'   # -> bash: python3: command not found
```

Registering a machine with the *gateway* is a third thing again
(`machines.json` + the cache row + the lens's machine row, `POST /api/machines`) —
`machine-b` exists so that the middle of that chain can be watched failing: the
terminal works (`hc` link), the reads do not (no `python3`).

## Limits (what this cannot tell you)

- **A stub pi means no agent.** A session started here has a live terminal and
  no conversation. Nothing about models, tokens, cost, transcripts or the
  custodian can be observed.
- **No auth.** The host container runs with `BASIC_AUTH_USER`/`PASS` unset, so
  the gateway is ungated (it prints the loud warning at boot). The published port
  is loopback-only on purpose; do not change that.
- **No proxy, no TLS, no tailnet.** nginx, the certificates and the tailnet
  allow-list are deployment concerns and are not modelled.
- **No token stream.** Chats read finished messages from pi's transcript, as on a
  real install; the live terminal shows the turn while it happens.
- **Container `localhost` is IPv6-first**, unlike a real Debian host: docker
  writes `::1 localhost` into `/etc/hosts`, and the resolver prefers it, which
  makes `bun run build` fail in its prerender step (`vite preview` binds `::1`,
  undici fetches `127.0.0.1`, `ECONNREFUSED`). The host entrypoint removes
  `localhost` from that line — the shape the deployment host's own `/etc/hosts`
  has — and says so in the container log. If you build this app on a machine
  with IPv6-first `localhost`, expect the same failure; it is not the app's.
- **One docker host.** Machines are reached by container name, so nothing about
  ssh availability, DNS, roaming or a machine that sleeps is reproduced.

## Files

```
dev/fleet/
├── compose.yml            three services, one network, one throwaway volume
├── Dockerfile.host        debian-slim + bun + node 22 + hc + the repo source
├── Dockerfile.machine     debian-slim + sshd + node 22 + pi stub (python3: optional)
├── lib.sh                 host-side plumbing: stage context, keys, images, teardown
├── assets/
│   ├── entrypoint-host.sh     volume perms, ssh key, the localhost fix
│   ├── entrypoint-machine.sh  authorized_keys, host keys, sshd -D
│   ├── scenario-lib.sh        in-container PASS/FAIL/fetch/wait helpers
│   ├── ssh-shim               the ssh spy (/usr/bin/ssh)
│   ├── ssh_config             the gateway's own link to machine-a / machine-b
│   ├── sshd_fixture.conf      keys only, no PAM, StrictModes on
│   └── fake-pi                the pi stub
├── scenarios/
│   ├── 01-fresh-boot.sh
│   └── 02-clean-install.sh
└── .gitignore             .context/ .keys/ .bin/ .run/ — generated, never committed
```

`.context/` is the build context: the repo source (minus `node_modules`, `dist`,
`.git`, `dev/`) plus `bun` and `herdr-core` copied from the docker host. It is
staged by `lib.sh` on every run, so an image build always reflects the working
tree — including uncommitted changes, which is the point of running it.
