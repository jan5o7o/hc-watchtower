# demo — the whole thing in two containers

```bash
./demo/demo.sh up      # build, start, seed a project and a card (~2 min first run)
./demo/demo.sh status  # what is running
./demo/demo.sh logs    # follow the gateway
./demo/demo.sh down    # containers and the demo volume
```

Then open **http://127.0.0.1:15270**.

> **This is a demo, not the install.** A real watchtower is `./install.sh` on a
> machine you own, with your own `hc` core, your own machines and your own board —
> [`docs/getting-started.md`](../docs/getting-started.md). This exists so you can
> click the app without installing bun, node, hc or pi first, and so a reviewer can
> see a card actually run.

## What is real, and what is not

| | |
|---|---|
| **real** | the gateway, with the store embedded, from this repository, built in the image<br>a real `hc` core, installed in the image from herdr's own installer<br>a real machine (`machine-a`) with real `sshd`, `python3`, `git`, node and **real `pi`**<br>a real session: pressing start spawns pi in `/work/demo-repo` and the pill follows it |
| **not real** | the ssh keys — a throwaway pair in `demo/.keys/`, generated on first `up` and gitignored<br>the "fleet" — it is a container on this compose network<br>the repo — `/work/demo-repo` is a local git repo in the image, not a GitHub clone |

The only things it asks of you are **docker** (with the compose plugin) and
**`ssh-keygen`**. `bun`, `herdr-core` (`hc`), node and pi are installed *inside*
the images, so a laptop with none of them can run it — and a macOS `bun`, which is
a Mach-O binary a Linux container cannot execute, is not a problem. Pin the two by
version if you want: `--build-arg BUN_VERSION=1.4.5 --build-arg HC_VERSION=0.1.22`
(or `DEMO_BUN_VERSION` / `DEMO_HC_VERSION` in `demo/.env`).

A card **needs a provider key to think** — pi has no credentials of its own — but
the key is **not required to run the demo**. Every `*_API_KEY` in your shell is
copied into `demo/.env` (mode 600) and handed to both containers, so whichever
provider you already pay for is the one pi uses:

```bash
OPENROUTER_API_KEY=sk-or-...   ./demo/demo.sh up   # pi defaults to openrouter/free
ANTHROPIC_API_KEY=sk-ant-...   ./demo/demo.sh up   # pi defaults to anthropic
```

`demo.sh` infers the provider from the key it finds (OpenRouter → Anthropic →
OpenAI → DeepSeek → Groq → Mistral) and says which it chose. A model is only
defaulted for OpenRouter (`openrouter/free`, free tier, no spend); for anything
else it seeds the provider and lets pi pick its own model, because guessing a
model id is worse than a default you can see. Override both:

```bash
DEMO_PROVIDER=anthropic DEMO_MODEL=claude-haiku-4.5 ./demo/demo.sh reset
```

**It never takes a credential without a yes.** `up` prints the variable *names* it
found and asks; with no terminal it copies nothing unless you pass
`DEMO_USE_ENV_KEYS=1`. If you already have pi configured on this machine it says
so and offers the better option:

```bash
DEMO_PI_CONFIG=1 ./demo/demo.sh up    # copy ~/.pi/agent (auth.json + settings) into the demo
```

That copies — your `~/.pi` is only ever read, and the copy is mounted read-only
into `machine-a`, so the container cannot write back. Everything the demo copied
(`demo/.env`, `demo/.pi`) is mode 600 and is deleted by `demo.sh down`, which says
which files it removed.

**With no key at all** the demo still boots, and everything except the agent's
thinking works: machines, sessions, terminals, transcripts, the board. A started
card runs pi, which sits at its login prompt — the board shows a run that never
finishes. That is the honest result, and it is what a real machine without a
provider login looks like; `up` says so twice rather than leaving you to guess.

## What `up` does

1. **stages** `demo/.context` — the repo source and the demo's assets (no binaries: those are installed in the image);
2. **builds** two images: `host` (gateway, store inside it) and `machine-a` (sshd, python3,
   node, git, pi, and the `/work/demo-repo` checkout);
3. **starts** them — the host entrypoint fixes `localhost`, installs the
   throwaway key, runs `hc machine add machine-a` (the *core's* link), builds the
   SPA, then the gateway — one process, with its own board in `/data/store`;
4. **seeds the board** through the gateway's own API: registers `machine-a`
   (which writes the registry, the cache and the board's row), creates the project
   *Demo*, attaches the space `machine-a:/work/demo-repo`, and puts one ready card
   on it — *"Add the first test to demo-repo"*, done test
   `cd /work/demo-repo && npm test`.

Seeding is idempotent, so `up` on a running demo changes nothing.

## What to look at

- **Board → Demo.** The card is `ready`. Press start: it becomes `doing` with a
  live run pill, and the session's terminal tab is the real pi on machine-a.
  The brief sends it to `/work/demo-repo`; the done test prints
  `demo-repo: ok` once `tests/ok.test.mjs` exists.
- **The card lands in `review`, not `done`.** `HANDOFF: review` is the agent's
  own claim; `done` stays a person's verdict.
- **Machines.** Two rows: the host container and `machine-a` — and `machine-a`
  has both links the app needs (the core's terminal, and the gateway's ssh for the
  file drawer, transcripts, folder picker and model list).
- **`/work/demo-repo` is a real checkout** on machine-a: `compose exec machine-a
  git -C /work/demo-repo log` shows the starting commit, and the card's own commit
  after a run.

## Where its state lives

A named volume, `hc-watchtower-demo_demo-data`, holding the gateway cache
(`/data/watchtower`) and the board (`/data/store`). `demo.sh down` deletes it, and
because `name:` is pinned in `compose.yml` it can only ever delete this demo's.
Nothing is bind-mounted from the repository, so a build inside a container can
never write into your checkout.
