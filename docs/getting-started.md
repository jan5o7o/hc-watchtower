# Getting started

This is the ten-minute path from a bare Linux or macOS box to one chat session
with a `pi` agent, on one host, with no fleet and no exposure: four binaries, a
checkout, the store, the gateway, the doctor, a login decision, a provider login,
and a session. Every command here is checked against this repo's scripts, the
code's own defaults and `doctor.sh`, and every version is one they check.
Placeholders are on purpose —
`machine-a`, `/home/you`, `example.com`, `100.64.0.1`. When this file says "the
machine", on this page it is the host you are sitting at.

If a word here is new — *machine*, *terminal*, *session*, *space*, *card*, *run* —
[`glossary.md`](./glossary.md) defines all of them, including the four that mean
different things in different places. If you are coming from the old `herdr`
multiplexer and have never run `hc`, start with
[`coming-from-herdr.md`](./coming-from-herdr.md) instead: same nouns, mapped.

## What you are installing

Two processes and two programs, and they are not interchangeable:

| | what it is | where it runs |
|---|---|---|
| **the gateway** | Bun process on `127.0.0.1:5270`: API, the single-page app, the websocket, the session lifecycle | this host |
| **the store** | projects, spaces, cards, runs, its own SQLite (**the truth — back it up**). Loaded by the gateway in its own process; `$WATCHTOWER_DATA/store.sqlite` | nothing to run. A host with several gateways can run it as one service instead |
| **`hc`** (herdr-core) | the only fleet backend: machines and terminals | this host, with a core running |
| **`pi`** | the coding agent each session runs | every machine you want a session on |

The gateway's own SQLite (`$WATCHTOWER_DATA/watchtower.sqlite`) is a **cache** and
can be deleted. The store's cannot: it is where the board lives.

---

## 0. The shortcut

If you have `bun`, `node` and `hc`, the whole of §2–§5 is one command:

```bash
git clone <this repository> ~/hc-watchtower && cd ~/hc-watchtower && bun install
./install.sh
```

It asks six questions — where the release lives, where its state lives, the port,
who may reach it, whether it runs as a unit, and whether this host is alone — with
the right answer already typed in, so Enter is the usual reply. Nothing is written
until you confirm the plan, and the plan is printable with nothing else:

```bash
./install.sh --dry-run     # the questions, the plan, and nothing else
./install.sh --yes         # no questions: flags, environment, then the defaults
                            #   (--yes also means --single: no registry is written)
```

No terminal means no questions: a container, CI or `bash -s` gets the flags →
environment → defaults path, which is what the script did before it asked. **An
agent should always pass `--yes --single`** — a prompt in a terminal nobody is
typing into is a hang — and [`agent-setup.md`](./agent-setup.md) is that runbook:
the one command, the definition of done, and the four things that are a person's
to do.

Before it asks anything it looks at the machine, because three of the four
answers decide whether the questions are worth asking:

- **`bun`** and **`hc`** are required — it stops and prints the one-line install,
  rather than failing five minutes into a build;
- **a core answering** — if `hc server status` has no pid, it says so and names
  `hc server start` (the gateway starts either way, and every machine read fails
  until the core does);
- **`pi`** on *this* host, in the three answers `doctor.sh` keeps apart —
  not installed, there but does not run, and running. Only the third is quiet; the
  other two warn, name the consequence (`spawn_failed`), and ask before carrying on,
  because a gateway that only dials other machines is a valid install.

**`node` is not a host requirement.** `bun check` type-checks and `bun vite`
builds, so the build runs under bun alone; node is `pi`'s floor on every machine
where a session runs, which is why it is reported next to `pi`.

The escape hatches are the same answers as flags — `--prefix`, `--data`,
`--port`, `--bind`, `--auth` / `--no-auth`, `--no-systemd`, `--no-orchestrator`,
`--store-only`, `--gateway-only` — so the same install can be repeated from a
script without a single prompt.

When it is done it prints the URL, the one-line summary of what to do next, and
the generated password once (stored in `/etc/hc-watchtower.env`, mode 600). Read
§1–§5 if you want to know what it did, or if you are installing somewhere it
cannot reach — a container, a host with no systemd, a machine where somebody else
owns the process.

Before §1, if you want the whole list in one place —
[`prerequisites.md`](./prerequisites.md). This page assumes it and walks it.

## 1. The tools

```bash
# bun ≥ 1.4 — runs both processes (CI builds on 1.4.5)
curl -fsSL https://bun.sh/install | bash

# node ≥ 22.19 — the build (tsc, vite), and pi's own floor on any machine
# that runs agents. Use your platform's package manager or a version manager.

# hc, the core CLI, at ~/.local/bin/hc
curl -fsSL https://releases.herdr.dev/core/install.sh | sh

# pi, on every machine that should run an agent
npm i -g --ignore-scripts @earendil-works/pi-coding-agent
```

Then confirm all four answer, and that the core is up:

```bash
bun --version                 # ≥ 1.4
node --version                # ≥ 22.19
hc --version
hc server status              # a JSON answer means the core is running
pi --version
```

`hc server status` printing nothing useful means the core is not running;
`hc server start` starts it. Do not stop the core casually — every terminal on
this machine belongs to it.

`hc --skill` prints the manual for the version you installed. It is the truth
about `hc`; anything in this repository's docs about flags is a snapshot.

## 2. The checkout

```bash
git clone <this repository> ~/hc-watchtower
cd ~/hc-watchtower
bun install
```

One `node_modules`, at the repo root. `bunfig.toml` pins the **hoisted** linker
so that the commands in this repo which name `node_modules/<pkg>/bin/<entry>.js`
keep working; the default isolated layout would break them.

## 3. The store — install it once, start it

Two ways, and the choice is only whether you have systemd.

**On a host with systemd** (the supported shape for a service):

```bash
./deploy/store/install.sh      # rsync + unit + restart; idempotent
```

It writes `/etc/systemd/system/@watchtower/store.service`, keeps
`<prefix>/data/watchtower.sqlite` untouched on every rerun, and starts the unit.
`PREFIX` defaults to `~/.local/share/hc-@watchtower/store`.

**By hand** (macOS, a container, or a first look):

```bash
bun run serve:store            # the board on its own, 127.0.0.1:5281 (several gateways)
```

Run by hand, the database is `./data/watchtower.sqlite` relative to
`packages/store` unless `WATCHTOWER_STORE_DB` says otherwise. Either way the
boot line names the file it opened:

```
  store    embedded at …/data/store.sqlite
```

Check it, because a gateway without a store still starts and every project route
answers `502 store_unreachable`:

```bash
curl -s http://127.0.0.1:5281/health
```

The answer carries `"contract":4`. That number is the gateway↔store contract, and
the gateway compares it at boot.

## 4. Build and serve the gateway

```bash
bun run build                 # apps/watchtower/dist
bun run serve                 # http://127.0.0.1:5270
```

`dist` is read per request, so a UI change is a rebuild and a reload — no
restart — while a `server/**` change is a restart.

Then read the health route, which is the one route that answers without `hc` or
the store being reachable:

```bash
curl -s http://127.0.0.1:5270/api/health
```

| field | what it tells you |
|---|---|
| `hc.ok` | the core answered. `false` here means no machines and no terminals anywhere in the app |
| `pi` | `{ok, path, version, reason}` for `pi` **on this host** |
| `db` | the cache path and how many machines are seeded |
| `instance` | `null` unless you set `WATCHTOWER_INSTANCE` |
| `uptimeSec` | since this process started |

`pi.reason` is the one field worth learning early, because it keeps three
different facts apart: `missing` (nothing installed), `broken` (the file is there
and does not run — usually node absent from the login PATH), and `unreachable`
(the check itself could not run, which is not the same as "no pi").

The boot log repeats the useful half:

```
hc-watchtower gateway listening on http://127.0.0.1:5270
  hc      /home/you/.local/bin/hc
  cache   /home/you/.local/share/watchtower/watchtower.sqlite
  static  …/apps/watchtower/dist/client
  auth    DISABLED — set BASIC_AUTH_USER/BASIC_AUTH_PASS before exposing this
  pi      /home/you/.local/bin/pi
  store    contract 4
```

## 5. Run the doctor

```bash
./doctor.sh                   # or: bun run doctor
```

Eight checks in the order that names the fault: the tools and their versions,
`hc` and its own machine list, **the gateway's separate ssh link per machine**,
`python3`, `pi` in the machine's login shell, this process (bind, data dir), the
store, and the port. Every `✗` carries the command that fixes it.

```bash
./doctor.sh --verbose                   # print what each check ran
./doctor.sh --machine machine-a         # one machine, with its ssh output
```

It reads the registry and never opens a database, so it is safe to run against a
live host. On this page — one host — the registry section is expected to say
`no registry … the gateway will derive this host and nothing else`, and the ssh
section is expected to say the host needs no ssh. Both are correct here.

## 6. Log in, or find that you do not have to

Auth is a single credential pair, and it is **off** until both halves are set.

| what you did | what you see |
|---|---|
| nothing (the default) | the app opens on `/projects`. No login form. Loopback only, and the boot line says `auth DISABLED` |
| `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` exported, gateway restarted | a sign-in form at `/login`, then a session cookie valid for `AUTH_SESSION_HOURS` (12 h by default) |

The gateway **refuses to start** on a non-loopback `HOST` with auth off; that is
the guard, not a fault, and `WATCHTOWER_ALLOW_INSECURE_BIND=1` is the one
nameable exception (a container publishing `0.0.0.0` on a private network).

With auth on, the same pair also works as HTTP Basic for scripts — `curl -u`.
`AUTH_ALLOW_BASIC=0` drops that path and leaves the cookie as the only door.

## 7. The provider login, on the machine

`pi` needs a model provider credential, and the gateway cannot log in for you. Do
it on the machine that will run the agent, in your own shell, so the credential
lands in that user's `~/.pi/agent/auth.json`:

```bash
pi auth login <provider>              # opens a browser, or saves an API key
pi auth check --provider <provider>   # ready / not_ready / invalid, exit 0/1/2
```

A session started on a machine with no provider credential runs `pi` and sits at
its own prompt; the transcript stays empty and nothing in the app can explain it.
That is the check this step exists to make.

## 8. The first session

Open <http://127.0.0.1:5270/sessions>. The page's actions live behind one ⋯; the
first is **new session**, which is also what `?compose=1` opens directly:

<http://127.0.0.1:5270/sessions?compose=1>

Three fields:

| field | what to put there |
|---|---|
| machine | this host. With no machine registry the gateway derives exactly one entry — this host, id `local` |
| name | a phrase a person would say: `fix the login redirect`. The *terminal*'s name is assigned (`wt-<rowid>-<tag>`) because two sessions may be called the same thing |
| working directory | a folder that exists on that machine (`~/projects/app`), or tick `create the folder if it does not exist` |

Submitting is a real remote action: the gateway writes a session row, runs
`hc run --bg` with `pi --session-id <id>`, and returns once the terminal exists.
The button says `creating a workspace and starting pi` while it does.

## 9. What you should see

The create lands in the session's own page, `/sessions/<id>`, with four tabs:

| tab | what it is |
|---|---|
| **Chat** | pi's messages, read from the session's JSONL on the machine |
| **Terminal** | the live TUI over `hc attach`, with the modifier/key row a soft keyboard needs. Only while the pty is open |
| **Files** | the checkout, read over the gateway's own ssh |
| **Details** | model, tokens and cost for the run, plus when it was measured |

- **The transcript arrives per finished message.** pi writes its JSONL when a
  message completes; the live terminal tab is the real-time view of the same turn.
- **A session row is `running` while its terminal lives**, and `closed` or
  `failed` after. A failed row is removable from the list; anything live is
  terminated first.
- **An empty Chat with a live Terminal has two causes, and they are different.**
  On this host the reads are local, so it is `pi` — no provider credential, or a
  `pi` that starts and dies; on a remote machine it is the gateway's own ssh link,
  which `hc` does not provide ([`machine-access.md`](./machine-access.md)).
- **A shell session has two tabs, not four**: it has no conversation and no model,
  so it gets the pty and its files.

## What can go wrong

| symptom | cause |
|---|---|
| `bun run serve` exits immediately | a non-loopback `HOST` with no credential. Set both, or bind `127.0.0.1` |
| the page says `dist/` has not been built | nothing was built: `bun run build` |
| every project route answers `502 store_unreachable` | `WATCHTOWER_STORE=standalone`, and the store service is not up |
| `/api/health` `hc.ok: false` | the core is not running, or `HC_BIN` points somewhere else |
| session create fails `spawn_failed` | `pi` is absent on that machine, or the cwd does not exist there |
| `pi.reason: "broken"` | pi is there and its node is not on the login PATH |
| a session runs, the chat is empty, and the machine is remote | the gateway's ssh link to that machine — a live terminal with nothing readable |
| the doctor says an empty registry is a boot failure | it is: name the machines, or delete the file so the gateway derives this host |

Symptom by symptom, with the cause and the fix: [`troubleshooting.md`](./troubleshooting.md).

## What next

- **[`deployment.md`](./deployment.md)** — the requirements table, the three
  independent links a machine has, and the four exposure topologies. Read this
  before the gateway leaves loopback.
- **[`configuration.md`](./configuration.md)** — every environment variable both
  processes read, the machine registry file, and the prompts table.
- **[`machine-access.md`](./machine-access.md)** — the per-machine ssh recipe, the
  one prerequisite that produces a live terminal with an empty transcript.
