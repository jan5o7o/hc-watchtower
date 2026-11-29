# hc-watchtower

**A watchtower for your projects — `pi` builds them on whichever machines
`herdr-core` dials.** A project outgrows one machine: the web app on a Linux box, the
iOS app on a Mac. Git knows the code in both places, and nothing knows what is running
where. Watchtower does — one board, one card per piece of work, and a real terminal
behind each card, on whichever machine can take it.

Fleet: [`herdr-core`](https://herdr.dev/core/) — the core, whose CLI is `hc`.
Agents: [`pi`](https://pi.dev). Those two on a machine are the whole prerequisite;
nothing else is supported, probed or detected. One process: a **gateway** (Bun, the
API and the SPA) with a **store** inside it (the board, its own SQLite) — and the
words are in [`docs/glossary.md`](./docs/glossary.md). A host that runs several
gateways can put the store in one service of its own; see
[`docs/architecture.md`](./docs/architecture.md).

```
   browser ──HTTPS──►  the gateway  (apps/watchtower, Bun, one process)
                          ├── hc        herdr-core: every machine and terminal
                          ├── sqlite    a cache of what herdr-core reports
                          └── store     packages/store, in this process
                                        projects · spaces · cards · runs
```

## You already run herdr-core, pi and bun

Then the prerequisites are done and this section is the whole integration.

**herdr-core is the successor to `herdr`**, and the difference is who dials whom:
`herdr` needed an ssh hop and a `--machine` profile per machine; one core dials
every machine itself and owns the terminals, so a terminal is addressed by name
(`mini/t7`) rather than by route, and it outlives the process that started it.
That is why this app stores an *address* and never a pid. **If you know `herdr`
but have never run `hc`, read [`docs/coming-from-herdr.md`](./docs/coming-from-herdr.md)**
— it is the translation table (panes → terminals, profiles → machine names, plugin
events → terminal status), the two links every machine needs, and the one thing
that changed inside pi.

```bash
hc server status                 # JSON with a pid = the core is up; else: hc server start
hc machine ls                    # what the core dials, and which of those are connected
hc machine add <host> --name X --install   # add one; copies hc there and starts it
hc --skill                       # the manual for the version you have — the truth over any doc
```

What this app adds to that is one thing per noun, and nothing else:

| | |
|---|---|
| **project** | the unit of work that outlives a machine: a repo (or a folder), the spaces where it lives, a policy about where its work may run |
| **card** | a scoped change with a done test; its *run* is derived from `hc` on every read, never stored |
| **worktree** | a second checkout of the same repo, so two cards are live at once instead of queueing |

What it needs **beyond** `hc`, and this is the part that surprises people: **its
own ssh path to each machine.** `hc`'s link and the gateway's link are separate —
hc may be in (its master was authenticated once, possibly with a password) while
`ssh <target>` from the gateway's user is `Permission denied`. Without that second
link a session runs, the terminal attaches, and the chat is empty. One key, one
`Host` block per machine: [`docs/machine-access.md`](./docs/machine-access.md).

To look at it before installing anything:

```bash
./demo/demo.sh up     # two containers: gateway + store + a real core + a real machine
```

That one needs docker and `ssh-keygen` only — bun, `hc`, node and pi are installed
inside the images, so it cannot wedge your host toolchain, and it copies no
credential of yours without asking ([`demo/README.md`](./demo/README.md)).

![The board, captured from the two-container demo: one card running on machine-a, one queued behind it](./site/assets/board.png)

<sub>The board, captured from `./demo/demo.sh up` — three cards, one running on
`machine-a`, one queued behind it in the same checkout.</sub>

## Tell an agent to do it

Two one-liners, meant to be pasted into a coding agent (`pi`, Claude Code,
anything that can run bash). They are written to be self-contained: the agent
has not read this README. They assume the audience above — `bun`, `pi` and `hc`
already installed.

**Run the demo** — two containers, a real core, a real machine, a board with a
card on it. Nothing is installed on your machine but docker images.

> Clone `https://github.com/jan5o7o/hc-watchtower` (branch `dev`) into
> `~/hc-watchtower`, then run `./demo/demo.sh up` there and open
> `http://127.0.0.1:15270`. It needs docker with the compose plugin and
> `ssh-keygen` — nothing else; bun, `hc`, node and pi are installed inside the
> images, so nothing of mine is used or changed. No provider key is required, and
> the demo copies no secret without being told to: to let a card think, run it as
> `DEMO_USE_ENV_KEYS=1 ./demo/demo.sh up` (it will take the `*_API_KEY` from my
> environment), or leave that off and it will only look. Show me what the board
> says and stop if anything fails — do not try to fix it.

**Install it for real** — on a machine you own, with your own `hc` core, your own
machines and your own store. `docs/agent-setup.md` is the whole runbook; this is the
short form.

> Clone `https://github.com/jan5o7o/hc-watchtower` (branch `dev`) into
> `~/hc-watchtower`, run `bun install`, then `./install.sh --yes --single` (add
> `--no-systemd` if `sudo` needs a password). Non-interactive on purpose: a prompt
> in a terminal nobody is typing into is a hang. I already have bun, `pi` and `hc`
> with a running core; do **not** add machines, and do not install tooling —
> `docs/agent-setup.md` lists the four things that are mine to do (a provider
> login, an ssh key per machine, a password decision, anything needing sudo).
> When it finishes, run the doctor line it prints, confirm `/api/health` answers,
> and report the doctor output verbatim; stop there.

Both are safe by design: the demo writes only inside `demo/` and its own docker
volume, and the installer never overwrites a registry, a database or an existing
env file. Neither needs `sudo` unless it installs a systemd unit.

The repository is **private**, so the clone above needs your GitHub access
(`gh auth login`, or an ssh key that is already authorised).


## Why this exists

[`herdr-core`](https://herdr.dev/core/) is good at exactly one thing and does it
properly: one core dials every machine, terminals stay alive when you close the
lid, and you can attach from anywhere — from its CLI, `hc`. That is a fleet layer, and a terminal should not be more than a name and
a screen.

`pi` is the other half of the same restraint: a small agent harness with no
framework between you and it, a session file per conversation, tools you can
actually read.

What neither has is **the project** — the thing you are building, as opposed to the
place you are building it.

That gap is where the day goes. An idea hits, so you start a terminal on whichever
machine is closest and `cd` into whatever folder you remembered. A week later
there are fifty terminals across five machines, four of them finished, and no
answer to *what is in flight, on which checkout, and what happens to it when that
laptop closes*. The fleet knows every terminal and none of the intent.

So this app keeps three nouns and binds them to the two tools you already have:

- **Project** — the unit of work, and the only one that outlives a machine. It
  carries its repo (or an anchoring checkout), the **spaces** where it lives (a
  machine *and* a folder, one of them the default a session starts in), and the
  policy about where its work may run. `herdr-core` supplies the machines; the
  project says which of them this work belongs on.
- **Board** — the project's cards, in five lanes. A card's **run** is not stored:
  it is derived from `hc` on every read, so "is this still going" cannot go
  stale.
  The one automatic move is the agent's own claim (`HANDOFF: review`) when its run
  settles; `done` stays a person's verdict. Two cards into one checkout do not
  collide — the second queues, or gets a **worktree** of its own.
- **Details** — what a project accumulates and a terminal forgets: notes, links,
  screenshots. Not a wiki; the facts you would otherwise paste into a chat and lose.

The difference in one sentence: **`hc` gives you every terminal; this gives you
the reason they exist** — so a session is started *for* a card, on *that project's*
folder, on *the machine its policy allows*, and its transcript is still attached to
both afterwards.

| | terminals | work tracked | where work lives | yesterday's run |
|---|---|---|---|---|
| `herdr-core` alone | every machine, live | — | in your head | a list of finished terminals |
| `herdr-core` + a notes file | every machine, live | by hand, by you | in the notes | you hope the notes are current |
| **this** | every machine, live (via `hc`) | cards, with lanes and a queue | a project's spaces | a card, a transcript, and what it cost |

It is not for everybody, and the honest cost is in [`Status`](#status) and
[`docs/prerequisites.md`](./docs/prerequisites.md): two processes to run, one ssh
key per machine, one store database to back up, one operator, no sandbox.

## What it is

| | |
|---|---|
| **See the fleet** | every machine the core dials, its terminals, and each one's state — with an unreachable machine still visible rather than gone |
| **Start a session** | an `hc` terminal with `pi` inside it, on the machine you picked, in the project's folder. You land in the chat |
| **Watch it** | token-level text, thinking, tool calls, a model picker, and a cancel that sends Escape to the agent |
| **Read the session's files** | a lazy tree of the pane's working directory, confined to it by resolved path, with markdown and images rendered |
| **A project's board** | five lanes, a derived run per card, worktrees so two cards can run at once, and one automatic move (`HANDOFF: review`) that never reaches `done` |
| **Know when it can't** | a missing `pi`, a broken one, an unreachable machine and a dead store are four different sentences, not one error |

The pieces, if you are about to read the code:

- **A gateway** (`apps/watchtower/server`) — routing, auth, static serving, the
  websocket fan-out, the ssh forward supervisor, and the session lifecycle. It has
  **zero runtime dependencies**: a release is a flat tarball of
  `server dist store package.json` plus a `tsconfig.json` that names the one path map
  the import needs, with no `node_modules` and no install step.
- **A single-page app** (`apps/watchtower/src`) — React 19, TanStack Start in SPA
  mode, Vite, Tailwind v4.
- **The store it needs** — `packages/store/`: everything about projects,
  spaces, cards and runs. The gateway calls `/api/projects*` and `/api/tasks*` on it
  and stores nothing: by default that call is a function in this process, and with
  `WATCHTOWER_STORE=standalone` it is the same request over HTTP. `GET /api/board`
  is the exception: it is the one read that joins a card to what `hc` says about its
  run.
- **The contract** (`packages/contract`) — the store's shapes, version 4. Types
  only: the gateway imports it with `import type`, so the release stays flat. The
  gateway keeps its own copy of the version number (`CONTRACT_VERSION`) and, when
  the store runs as a service, compares it against that store's `GET /health` at
  boot. Embedded, there is nothing to compare: one process, one build.

## Deployments

Two shapes are supported, and the difference is only how a build reaches a host.

| | code on the host | how it updates | state |
|---|---|---|---|
| **checkout** | a git clone with `bun install` and `bun run build` run in place | `git pull && bun run build`, then restart the unit | its own `WATCHTOWER_DATA` |
| **release** | a flat tarball — `server/`, `dist/`, `store/`, `package.json` and a one-path `tsconfig.json`; no git, no `node_modules`, no install step | extract the next tarball over it | its own `WATCHTOWER_DATA` |

- **One board per gateway, by default.** The store is a function inside the
  gateway, so a second instance on the host is a sandbox: its own cards, its own
  SQLite file. A host that wants one board across several gateways runs the store as
  a service (`WATCHTOWER_STORE=standalone`, `:5281`) and points them all at it — then
  a card created on one is a real card on all of them, and a second instance is *not*
  a sandbox but the same board with a different UI build. An embedded gateway that
  finds `:5281` already taken **refuses to boot**, because two writers on one board
  are two archive sweeps and bugs shaped like corruption; `WATCHTOWER_STORE_OWN=1`
  says the second board is deliberate.
- **One `hc` core per user.** A session started from any gateway on the host is a
  real terminal in the same fleet.
- **The chat reads finished messages.** pi writes a session's JSONL when a
  message completes, so a chat shows a turn once it is finished; the live
  terminal tab is the real-time view of the same turn. There is no extension to
  install and no socket to own.
- **`dist` is read per request**, so a UI-only change needs no restart; a server
  change does.
- **Both shapes are in this repo as templates**: `deploy/` for systemd units and
  an nginx vhost with placeholder values, and `dev/fleet/` for a container
  fixture that proves a clean install end to end.

## Layout

```
hc-watchtower/
  package.json             workspace root: apps/*, packages/*, the fan-out scripts
  apps/watchtower/         the gateway + SPA (server/ src/ public/ tools/ tests/)
  packages/store/    the store — projects, workspaces, cards, runs (git subtree)
  packages/contract/       @watchtower/contract — types only, no runtime imports
  deploy/                  templates: systemd units, an nginx vhost, the store
                           installer, and the shape of machines.json
  demo/                    a two-container demo: gateway + store + a real core +
                           a real machine with pi (README → demo/README.md)
  site/                    the front page at hc-watchtower.so7o.app (GitHub
                           Pages; palettes generated from the app's theme engine)
  docs/                    agent-setup, deployment, tailscale, machine-access,
                           coming-from-herdr, live-terminal, worktrees,
                           session-identity, speech-to-text, themes,
                           agent-proposals
  dev/fleet/               a container fixture that proves a clean install
```

## Where to work

One checkout is the source of truth; a deployment is a copy of a build of it.
Nothing in this repo is a deployment.

`bun install` is pinned to the **hoisted** linker by `bunfig.toml`, so every
command in this repo that names `node_modules/<pkg>/bin/<entry>.js` keeps working
from the root. The default isolated layout would put those under
`apps/watchtower/node_modules/` instead and quietly break them.

## Quick start (from a clean machine)

Requirements: `bun` (1.4+); `herdr-core` (`hc`) at `~/.local/bin/hc` or `HC_BIN`;
`node` and `pi` on the machines you want sessions on; and **the store** —
`packages/store/`, one process on `:5281`, installed once per host by
`deploy/store/`. Without it the gateway still starts and `/api/projects` answers
`502 store_unreachable`; nothing half-starts.

```bash
# 1. one node_modules, at the root (hoisted — see bunfig.toml)
bun install

# 2. build the SPA (the gateway serves dist/client per request)
bun run build

# 3. run the gateway — 5270, loopback, no auth by default
bun run serve
#    ...or against a scratch data dir, which is what a first boot should use:
#    WATCHTOWER_DATA="$HOME/.cache/watchtower-scratch" PORT=5290 bun run serve

# 4. check it
curl -s http://127.0.0.1:5270/api/health | head -c 400

# 5. dev server, if you are changing the UI (proxies /api and /ws to 5270)
bun run dev            # http://127.0.0.1:5271
```

The gateway prints its cache path and its static root at boot, and a loud warning
when auth is off. `/api/health` is the one route that answers without `hc` or the
store being up: it reports the gateway, `hc`, the cache, and whether `pi` is
installed **on this host**.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `5270` / `127.0.0.1` | where the gateway listens |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` | unset (auth off) | the credential pair: login form → session cookie, and HTTP Basic for scripts; boot warns when off |
| `AUTH_SECRET` | generated into `<data>/auth-secret` | key that signs session tokens (≥32 chars) |
| `AUTH_SESSION_HOURS` | `12` | how long a login lasts (clamped 1 h … 30 d) |
| `AUTH_ALLOW_BASIC` | on | set `0` to accept session cookies only, dropping the Basic header path |
| `WATCHTOWER_DATA` | `~/.local/share/watchtower` | runtime state: the `hc` cache (`watchtower.sqlite`) and the generated auth secret |
| `WATCHTOWER_MACHINES` | unset | the fleet registry: the rows as a JSON array, or a path to a file holding them (default `machines.json` in the data dir). A file is what the machines page writes when it registers a discovered machine or edits one's ssh target and board id; a JSON value is read-only |
| `WATCHTOWER_STORE_URL` | `http://127.0.0.1:5281` | where the store is |
| `WATCHTOWER_STORE_DB` | the store's own default | the store's SQLite file (tests point this at a scratch path) |
| `PROJECTS_ROOT` | `~/projects` | where a repo-less project's checkout is created |
| `HC_BIN` | `~/.local/bin/hc` | the `hc` binary |

There are no aliases: these are the only names the code reads.

**Every machine needs the gateway's own ssh path.** `hc machine add` gives the
core its link (one persistent master, authenticated once — possibly with a typed
password); the gateway spawns its own `ssh -o BatchMode=yes <target>` for the file
drawer, session transcripts, the folder picker and the model catalogue. A machine
without that second path is still usable — sessions, terminals, status, attach —
but nothing can be read from it. One authorised key plus one `Host` block per
machine; the recipe, the verify commands and what each failure means are in
[`docs/machine-access.md`](./docs/machine-access.md).

**The registry is the only source of a machine.** With no registry at all the
gateway derives exactly one entry — this host, named from its hostname. A registry
that parses but is empty is a boot failure naming the file, not a fallback to some
built-in fleet; an unreadable one is refused for the same reason. Name every
machine explicitly (`deploy/machines.example.json` is the shape).

## API highlights

The full table is in [`apps/watchtower/README.md`](./apps/watchtower/README.md).
The ones worth knowing from outside:

| | |
|---|---|
| `GET /api/health` | gateway, `hc`, the cache, and `pi` on this host (`ok`, `path`, `version`, `reason`); and which build and which store (`build.commit`, `build.releasedAt`, `store.mode`), which is how two instances of one version are told apart |
| `GET /api/machines/live` | machines → terminals, with core state, forward state and the session each terminal belongs to |
| `GET /api/board?project=` | cards with the **run** each one points at (derived from `hc`, never stored). This read is also where the one automatic move happens: an agent whose *last* message ends `HANDOFF: review` moves its own card to review — never to `done` |
| `POST /api/tasks/:id/start` | create the session, send the brief, move the card to `doing`; refuses a card with no `acceptance`, no `cwd`, or a checkout another run holds |
| `POST /api/tasks/:id/queue` | start this card when that checkout frees; the request is the gateway's own row, never a card state |
| `PATCH /api/tasks/:id/queue` | `{index}` — move this card to that rank in its checkout's line (1 is the head); a person's act, like start and done |
| `DELETE /api/tasks/:id` | remove a card for good; refused while a run holds it (`409 task_active`) |
| `GET /api/pi/audit` | per machine: `pi` path/version and whether the `pi-agents` extension is installed (`present`/`absent`/`missing`/`unreachable`) |
| `POST /api/machines/:id/pi/install` | the only install this gateway will ever run (`npm:pi-agents`), output verbatim |
| `GET`/`POST`/`PATCH` `/api/projects*`, `/api/tasks*` | forwarded verbatim to the store, which owns them |
| `/ws`, `/ws/terminal` | the event stream, and the live terminal attach |

## Verification gates

Every change lands with all four green. Run them from this directory:

```bash
bun run typecheck                 # tsc --noEmit, in apps/watchtower
bun run test                      # the whole suite; tests/preload.ts pins the data dirs
bun run build                     # apps/watchtower/dist
node scripts/check-hc-only.mjs    # no legacy herdr multiplexer references (bun run check:hc)
```

`bun run test:board`, `test:queue`, `test:audit`, `test:chat`, `test:live`,
`test:files`, `test:place`, `test:dirs`, `test:inuse` and `test:forward` run one
suite each and exist at both the root and inside `apps/watchtower`. A UI change is
not verified until it has been looked at: the checked-in CDP probe
(`apps/watchtower/tools/cdp-probe.mjs` against the device's WebView,
`tools/cdp-chrome.mjs` against a real Chrome) measures geometry and DOM state, and
`tools/audit-ui.js` reports every distinct computed variant of each element kind.
A typecheck and a build say nothing about layout, which is why the geometry probe
is checked in.

## What is deliberately not here

- **The store as a service.** Not a separate repo: `packages/store/` is part of this
  tree and the gateway imports it. It is a separate *process* only on a host that
  shares one board across gateways — `WATCHTOWER_STORE=standalone`, the
  `@watchtower/store` unit on `:5281`, `deploy/store/install.sh`. By default the
  gateway embeds it and starts nothing else.
- **A published release.** The code is open source under the Apache License 2.0
  (`Copyright 2026 hc-watchtower contributors`); third-party material is
  attributed in [`NOTICE`](./NOTICE) and [`ATTRIBUTIONS.md`](./ATTRIBUTIONS.md),
  and vendored files keep their own upstream terms (smoothui components: MIT;
  fonts: SIL OFL 1.1, `apps/watchtower/public/fonts/OFL.txt`). Nothing goes to a
  registry — no package, no semver promise — but releases are tagged: `vX.Y.Z` on
  `main`, cut from a merge commit, with notes that are the changelog's own section.
  The compatibility promise is the contract number in `/api/health`, not the
  version, and [`docs/public-release-checklist.md`](./docs/public-release-checklist.md)
  is the release plan.
- **Nothing but `herdr-core` and `pi`.** No other supervisor, harness or fleet
  backend — the CLI is `hc`, and it is the only one this app speaks.
- **No separate stage database for the board.** Stage and prod share the store, so
  a card created on stage is a real card. A second store would fix that; it is not
  what is deployed.

Start with [`docs/deployment.md`](./docs/deployment.md) — requirements, then the
topology that fits. The app's own manual is
[`apps/watchtower/README.md`](./apps/watchtower/README.md); the release plan and
the audits behind it are [`docs/public-release-checklist.md`](./docs/public-release-checklist.md).
