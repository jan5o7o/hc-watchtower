# Agent setup — the non-interactive path

You are an agent. This page is the whole job: one command, a definition of done, and
the four places where you must **stop and ask a person** instead of improvising.

Everything here is checked against this repository's own scripts. If a command
disagrees with this page, the script is right — say so and stop.

## The one command

```bash
git clone <repo> ~/hc-watchtower && cd ~/hc-watchtower
bun install
./install.sh --yes --single
```

`--yes --single` is the combination that never asks anything and never invents a
fleet:

| flag | what it does | why you need it |
|---|---|---|
| `--yes` | no prompts, ever | without it the script waits on a terminal, and inside an interactive session that is a **hang**, not an error |
| `--single` | writes no `machines.json` | the default registry is `deploy/machines.example.json`, whose placeholder machines make the doctor report problems that cannot be fixed. `--single` is implied by `--yes`; be explicit anyway |
| `--no-systemd` | no unit, no `/etc`, **no sudo** | use it when `sudo -n true` fails. You get the run line instead of a service |
| `--no-orchestrator` | skip the store | only when `curl -s localhost:5281/health` already answers |
| `--port N` | the port | default 5270, or the next free one it finds |

Useful variants:

```bash
./install.sh --dry-run --yes --single      # the plan, writes nothing — do this first if you like
./install.sh --yes --single --no-systemd   # no sudo available
./install.sh --yes --fleet                 # the person asked for a fleet; the registry is theirs to edit
```

Hold the URL it prints. It is at the end of the `next` block.

## Definition of done

Stop when **all four** hold, and paste the evidence into your answer:

```bash
# 1. the gateway answers
curl -fsS http://127.0.0.1:<port>/api/health        # {"ok":true,...}
# 2. the store is there, with a contract version
curl -fsS http://127.0.0.1:5281/health              # {"ok":true,"contract":4}
# 3. the doctor has no problems
WATCHTOWER_DATA=<data dir> PORT=<port> ./doctor.sh  # "doctor: … nothing broken"
# 4. the app is the thing you think it is
cd ~/hc-watchtower && git log --oneline -1
```

**A doctor warning is not a failure.** The expected one on a single-host install is

```
! no registry at <data>/machines.json — the gateway will derive this host and nothing else
  that is correct for a single-machine install; copy deploy/machines.example.json to start a fleet
```

That text is the answer, not an instruction. `doctor: N problem(s)` with **N > 0** is
a failure — read the line under each `✗`, it names the fix.

Note the environment prefix on step 3. `doctor.sh` reads `WATCHTOWER_DATA` and
`PORT` from the environment, so a run without them inspects the *defaults* and
disagrees with the install you just made. `install.sh` prints the exact line to use.

## Where you must stop and ask

Four things cannot be done from here. Do not invent a workaround, do not
`curl | sh` a toolchain "to get past it", and do not edit a registry to make a
warning disappear.

| stop | ask the person for | why it is theirs |
|---|---|---|
| **bun, `hc` or `pi` is missing** | "install them, or may I?" — then `curl -fsSL https://bun.sh/install \| bash`, `curl -fsSL https://releases.herdr.dev/core/install.sh \| sh`, `npm i -g --ignore-scripts @earendil-works/pi-coding-agent` | running installers as their user is a decision, and this repo's own rule is *no `curl \| sh` without a yes* |
| **`pi` needs a provider login** | "log in to a model provider" — `pi auth login <provider>` opens a browser; `--no-browser` prints a device code a human must complete | a credential the gateway is explicitly not allowed to create for you |
| **each machine needs its own ssh key** | "authorise this key on <machine>" — [`machine-access.md`](./machine-access.md) | the file drawer, transcripts and folder picker read over *this* link, and it is separate from `hc`'s. Without it: a live terminal with an empty chat |
| **a password for a non-loopback bind** | "who should reach this, and what password?" | `HOST` off loopback requires `BASIC_AUTH_PASS`; the app refuses to boot without it, and the choice is a security decision |

Two more that look like blockers and are not:

- **`hc server status` with no pid** — the core is not running. `hc server start` is
  safe to run and is not a decision. Terminals survive it.
- **`node` "missing"** — the build runs under bun. `node` is `pi`'s floor on machines
  that run agents; `install.sh` says so and continues.

## After a successful install

Say this, in these words, so the person knows what happens next:

> Installed and answering on `http://<host>:<port>` (user `<you>`, password printed
> once and stored in `/etc/<service>.env`, mode 600). One thing is left and it is
> yours: each machine you want to use needs `hc machine add <host> --name <name>
> --install` **and** your ssh key authorised on it — `docs/machine-access.md`.
> Until then the fleet list is empty, which is correct.

Then stop. Do not add machines, do not start sessions on somebody's machines, and
do not "verify" by running a card: a session is a process on their host.

## If it is a look, not an install

```bash
./demo/demo.sh up      # two containers; needs docker and ssh-keygen only
```

That is a demo: it installs nothing on the host, copies no credential unless told to
(`DEMO_USE_ENV_KEYS=1`, or `DEMO_PI_CONFIG=1` for their existing pi config), and
`./demo/demo.sh down` removes everything it wrote. Details:
[`../demo/README.md`](../demo/README.md).

## The rules this page exists to enforce

- **Non-interactive always.** A prompt in a terminal nobody is typing into is a hang,
  and a hang looks like a bug in the app.
- **Never make a warning green by editing data.** An agent that rewrites a registry to
  silence the doctor has made the app lie.
- **No privilege you were not given.** `--no-systemd` when `sudo` needs a password;
  never `sudo` a command that does not need it.
- **Report, don't repair.** The first failure is the interesting one; a second attempt
  that hides it costs the person an hour.
