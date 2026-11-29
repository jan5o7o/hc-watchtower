# Prerequisites

Everything you need on hand before the first command. One page, because the
failure modes are all "a terminal exists and nothing can be read" — the app cannot
tell you that a machine is missing `python3`.

If you would rather be told what to type, [`getting-started.md`](./getting-started.md)
is the other order. This page is the shopping list; that page is the recipe.

---

## The short version

| you need | where | why |
|---|---|---|
| **Bun ≥ 1.4** | the gateway host | runs both processes |
| **Node ≥ 22.19** | every machine that runs an agent | `pi`'s own floor. **Not** the build: `bun check` type-checks and `bun vite` builds, so the gateway host needs no node at all |
| **`hc`** (herdr-core) | the gateway host, with a running core | the only fleet backend: machines and terminals |
| **`pi`** | every machine you want an agent on | the agents themselves |
| **ssh key access** | from the gateway host to every machine | files, transcripts, folder picker, model list |
| **`python3`** | every remote machine | the web-app path: the gateway's read helpers |
| **`git`** | the machines that hold checkouts | worktrees, repo reads, the custodian |
| **a provider login** | every machine that runs agents | the gateway cannot log in for you |

Nothing else. No Docker, no database server, no message queue, no reverse proxy
(though you will want one if the host is reachable from a network).

---

## The host it runs on

Linux or macOS. It is **two processes** and they are small:

| | gateway | store |
|---|---|---|
| runtime | Bun (1.4.5 in CI) | Bun |
| build | `bun check` + `bun vite` — no node | — |
| memory | ~130 MB measured | ~24 MB measured |
| disk, release | ~5 MB (`server/ dist/ package.json`) | ~17 MB with its checkout |
| disk, datasets | `watchtower.sqlite`, a **cache** — 232 KB here, deletable | its own sqlite, **the truth** — 9 MB here, back it up |
| disk, build | ~285 MB of `node_modules` — needed to build, not to run | none (its own `bun install`) |
| ports | one, `5270` by default | `5281`, loopback only |

Two processes on one host is the normal install. A second gateway (stage + prod)
is fine and common; a second *store* is not — see
[`deployment.md`](./deployment.md).

**No systemd?** Fine — `./install.sh --no-systemd` prints the line that runs it.
You will be restarting it by hand, which is why the supported shape is a unit.

## Every machine you want sessions on

A machine is the thing `hc` dials. For each one you need **two independent links**,
and this is the part that catches everybody:

| link | how it is made | what breaks without it |
|---|---|---|
| `hc`'s own | `hc machine add <host> --name <name> --install` — one persistent ssh master, which may have been authenticated with a typed password | nothing works: no terminals, no sessions |
| the gateway's own | a key you authorise yourself, in `~/.ssh/config` on the gateway host | sessions run and terminals attach, but **the chat is empty** and the file drawer does not load |

Plus, on the machine itself:

```bash
python3 --version      # the gateway's read helpers; its absence is silent
git --version          # worktrees, repo reads, the custodian
node --version         # ≥ 22.19, for pi's shebang
pi --version           # and it must *run*, not merely exist
```

**`pi --version` is not the same question as `command -v pi`.** `pi` is a
`#!/usr/bin/env node` shim, and node usually comes from nvm or pyenv — which add
their `bin` from an *interactive* shell profile. A machine can answer the first
and fail every session at launch. `./doctor.sh` asks the same ladder the gateway
does (`$SHELL`, then zsh, bash, sh, each `-lic` then `-ic`) and reports *there but
does not run* separately for exactly this reason.

If the machine is macOS, that is fine — but say so, because its login shell is zsh
and a bash-dialect answer has no nvm in it.

## Accounts and keys

| | |
|---|---|
| **a provider login per machine** | `pi` authenticates per machine, in that machine's own `~/.pi/agent/`. There is no central credential and the gateway cannot log in for you. A machine without one gives you a session that sits at a login prompt. |
| **`OPENROUTER_API_KEY`** *(optional)* | dictation only. Without it there is **no microphone** anywhere — the control is drawn only when the gateway says it can transcribe. `STT_ENDPOINT` points it at a local whisper server instead. |
| **`pi-agents`** *(optional)* | sub-agents. Install it per machine with `pi install npm:pi-agents`; a card that asks for sub-agents does nothing on a machine without it. This is the one package the gateway will ever install for you. |
| **a password for the gateway** | `./install.sh` generates one and prints it once. Without a credential the gateway refuses to bind anything but loopback — that is the guard, not a fault. |

## Network

| shape | what you need |
|---|---|
| one host, you sit at it | nothing. Loopback only, no TLS, no proxy. |
| phone + laptop + server | **Tailscale** (or WireGuard): the device list is the allow-list. A split-DNS entry per name, if you want a name. The step-by-step is [`tailscale.md`](./tailscale.md). |
| reachable from the internet | TLS + auth, and read [`deployment.md`](./deployment.md) §3 first. The app's feature is remote code execution; a login form is the only thing in front of it. |

Three details that are prerequisites in practice, not just advice:

- **the store stays on loopback.** It has no authentication of its own; it is
  trusted because of where it is. A non-loopback bind refuses to start without
  `WATCHTOWER_STORE_TOKEN`, on both processes.
- **`localhost` must resolve the same way for the build.** A host where `localhost`
  is IPv6-first makes `bun run build` fail in the prerender step. Rare, but it is
  a prerequisite question, not a bug.

## Permissions

- Run both processes as **the user who owns the checkouts** — the gateway reads
  files and starts processes as that user, so a different user is a different
  fleet.
- The ssh key the gateway uses must work **without a passphrase prompt** (an
  unencrypted key, or one loaded in a persistent agent). Under systemd there is no
  session to unlock it in.
- `sudo` is needed for three things: the unit in `/etc/systemd/system`, the env
  file in `/etc`, and (if you use it) nginx.

## Time, and what is not needed

Ten minutes with everything installed, plus however long `hc machine add` takes per
machine and the provider login on each.

You do **not** need: a database server, a message broker, a container runtime, a
Kubernetes cluster, a PaaS account, or a public IP. You do not need root on the
remote machines — a normal user with a key and `python3` is the whole requirement.

---

## The one-screen checklist

```
host:      bun ≥1.4 · hc + a running core · git   (no node — the build runs under bun)
machine:   hc machine add (its own link)
machine:   your key authorised, and a Host block on the gateway host
machine:   python3 · git · node ≥22.19 · pi that *runs*
machine:   a provider login for pi
optional:  pi-agents · OPENROUTER_API_KEY (or STT_ENDPOINT)
host:      a password (install.sh generates one)
host:      TLS + a proxy, if anything but loopback can reach it
```

Then:

```bash
./install.sh --dry-run && ./install.sh
./doctor.sh          # once false, once it says why
```
