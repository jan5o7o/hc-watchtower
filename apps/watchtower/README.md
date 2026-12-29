# the watchtower — `apps/watchtower`

**A browser for a fleet of coding agents.** It shows every machine the
[herdr-core](https://herdr.dev) (`hc`) core dials, with its terminals, lets you
start a pi session on any of them, and then talks to it — from a phone, without a
terminal.

This is the app half of the `hc-watchtower` monorepo: the Bun gateway in
`server/` and the TanStack Start SPA in `src/`. It is built for **`hc` and `pi`
only** and detects nothing else. Its board is **the store** (`packages/store`,
`@watchtower/store`), which owns projects, spaces, cards and runs — embedded in
this process by default, with no port and no second service. A host that shares
one board across several gateways can run the store as its own service on
`:5281` (`WATCHTOWER_STORE=standalone`). See the [root README](../../README.md)
for the one-process shape, the layout and the quick start; this file is the
app's own manual.

**Self-hosted:** nothing here is a hosted service — `deploy/` has the templates
and [`dev/fleet/`](../../dev/fleet) runs a clean install in containers ·
**Deploy:** [`../../deploy`](../../deploy) ·
**Live terminal protocol:** [`../../docs/live-terminal.md`](../../docs/live-terminal.md)

---

## What it does

| | |
|---|---|
| **See the fleet** | Machines → terminals, with agent status, live. An unreachable machine stays visible as stale rather than vanishing; a machine the core dials but the registry cannot label is shown and named as such. |
| **Start a session** | Creates a named hc terminal and starts pi inside it, on the machine you pick. You land in the chat immediately. |
| **Chat with the finished turn** | Markdown replies, tool calls and reasoning read from the transcript, a model picker, and a cancel button that sends Escape to the agent. The live terminal shows the turn as it is written. |
| **Adopt a session you didn't start** | Any live pi session is readable: the transcript path is discovered in pi's own session directory. Adopting takes over the handle without touching the terminal. |
| **Resume a closed one** | `pi --session <path>` reopens the same transcript, so the conversation continues rather than restarting. Verified: the resumed agent still remembered an earlier instruction. |
| **Read the session's own files** | A panel beside the chat: `details` — machine, workspace, pane, model, activity — and a `files` tab with a lazy tree of the pane's working directory, text syntax-highlighted, markdown rendered, images inline, and every file the session touched marked. Reads are confined to the pane's workspace by *resolved* path, so a symlink cannot walk out of it. |
| **A project's board** | `/projects/$projectId` carries the card lanes (`backlog · ready · doing · review · done`), the run each card's agent is in, and the one automatic move: an agent that ends its final message with `HANDOFF: review` moves its own card to review. `done` stays a person's verdict. |
| **Know when it can't** | A rotated or deleted log, a machine with no pi integration, or a missing path each produce a specific alert instead of an empty panel. |

## What it deliberately does not do

- **No token stream.** pi writes a session's JSONL when a message is finished, so
  the chat updates per finished message. The live terminal tab attaches to the
  real pty and paints the turn as it happens; there is no extension to install and
  no socket to forward.
- **No browsing of arbitrary history.** Sessions are known if the app tracked them
  or they are live *right now*. A session started by hand, never adopted, and
  since stopped is on disk but not listed.
- **No write access to agent UIs.** Cancel is Escape and prompt is text; the app
  never answers an approval dialog for you.
- **No fleet backend other than `hc`.** The old herdr multiplexer is not
  supported; `bun run check:hc` fails a build that brings it back.

---

## Quick start

From the **monorepo root** (the root scripts fan out to this package):

```bash
bun run build                 # -> apps/watchtower/dist/client + dist/server
bun run serve                 # gateway on 5270
bun run dev                   # SPA dev server on 5271, proxies /api + /ws -> 5270
bun run typecheck             # tsc --noEmit
```

From **this directory** the same commands are the package's own scripts, which
call `node ../../node_modules/<pkg>/bin/<entry>.js` (`node_modules` is at the
root, never here):

```bash
node ../../node_modules/vite/bin/vite.js build
bun server/main.ts
node ../../node_modules/typescript/bin/tsc --noEmit
```

The gateway needs `hc` (default `~/.local/bin/hc`, override `HC_BIN`) and prints
its cache path, its static root and a loud warning when auth is off. `PI` is
probed per host: `/api/health` carries `pi: {ok, path, version, reason}` and the
shell turns `ok === false` into a banner on every route. Point it at a scratch
data dir for a first run: `WATCHTOWER_DATA="$HOME/.cache/watchtower-scratch"
PORT=5290 bun run serve`.

---

## How it works

```
src/                     SPA — React 19, TanStack Start, Vite, Tailwind v4, smoothui
server/main.ts           routes, auth, static, websocket fan-out
server/fleet/hc.ts       the hc source: runHc · pi resolution · the events stream
server/fleet/            snapshot (cache + reconcile) · live (machines → terminals)
server/sessions/         lifecycle (create/adopt/resume/close/discover) · transcript · models
server/board.ts  queue.ts  the card-run derivation and the checkout queue (pure)
../../packages/contract/ the store's shapes (types only — `import type` from the gateway)
../../packages/store/    the board itself — embedded by default, standalone on :5281 when asked
```

### One core owns the fleet — no per-machine sockets

The only backend is herdr-core (`hc`). One core dials every machine itself and
answers `hc ls --all --json` with **every terminal on every machine in one call**,
so a fleet read is one round trip rather than one socket per machine. `hc events
--json` streams every change; those events are invalidation signals, and the
response to one is that single re-read — never a merge.

### The contract is code now

`packages/contract/src/contract.ts` is the store's own contract, version 4, in one
place. The gateway imports it with `import type` **only**, so the release tarball
stays flat and has no workspace dependency at runtime. Embedded, there is nothing
to compare: one process, one build. With `WATCHTOWER_STORE=standalone`, boot makes
one `GET ${WATCHTOWER_STORE_URL}/health`, logs `store contract <n>` and warns
loudly when the number disagrees with the copy in `server/main.ts`. A card read
that gets a shape this gateway cannot understand answers
`502 {error:'contract_mismatch', expected, got}` rather than parsing junk.

### The transcript is the stream

hc's API has no token stream for agent output, and this gateway does not add one.
pi streams tokens inside its process, but it writes the session's JSONL when a
message is complete — so the chat reads finished turns, and a turn in flight is a
placeholder with a cancel button. What the agent is *doing* right now is the truth
the live terminal shows: `/ws/terminal` attaches to the real pty, unchanged.

The transcript's location is not guessed. Every pi this gateway starts is given
`--session-id <session id>`, so pi names the file after the session and the file's
own header carries that id; `server/sessions/discovery.ts` matches on it. That is
the whole of the read path, local or over ssh.

---

## API

All under Basic auth when it is on. Everything is JSON.

| Method | Path | |
|---|---|---|
| `GET` | `/api/health` | gateway, hc, cache size, **pi on this host** (`ok`, `path`, `version`, `reason`) |
| `GET` | `/api/fleet` | machines with counts and live agents — the legacy shape; its `workspaces`/`tabs` are always empty (use `/api/machines/live`) |
| `GET` | `/api/machines/live` | machines → **terminals**, with core state and the session each terminal belongs to |
| `GET` | `/api/machines/core` | `hc machine ls` verbatim, plus the core machines that have no registry row |
| `GET` | `/api/pi/audit` | per machine: pi path/version and whether the `pi-agents` extension is installed (`present`/`absent`/`missing`/`unreachable`), cached 5 min |
| `POST` | `/api/machines/:id/pi/install` | `{source?}` — installs `npm:pi-agents` only (allowlist), output verbatim, then re-audits |
| `GET` | `/api/sessions` | tracked session rows |
| `POST` | `/api/sessions` | `{machineId, name, cwd?}` → create workspace + start pi |
| `POST` | `/api/sessions/adopt` | `{machineId, sessionPath, paneId?, title?}` → track a live session |
| `POST` | `/api/sessions/:id/resume` | reopen a closed session with `pi --session` |
| `POST` | `/api/sessions/:id/prompt` | `{text}` — returns on **delivery**, not completion |
| `POST` | `/api/sessions/:id/cancel` | Escape into the TUI |
| `POST` | `/api/sessions/:id/close` | close the workspace |
| `GET` | `/api/sessions/:id/transcript` | `?limit=` (default 200) lines → turns, reasoning, tool calls; the file is discovered in pi's session directory on that machine |
| `GET` | `/api/sessions/:id/status` | live model, thinking level, context, cost |
| `GET` | `/api/models?machine=` | the machine's model catalogue |
| `POST` | `/api/sessions/:id/model` | `{model}` — switches and verifies |
| `GET` | `/api/dirs?machine=&path=` | one directory, for the new-session folder field |
| `POST` | `/api/dirs/check` | `{machineId, path, create?}` → resolve a folder, optionally create it |
| `GET` | `/api/files/tree?sessionId=&path=&hidden=1` | one directory of a session's workspace; `root` comes back with the first response |
| `GET` | `/api/files/read?sessionId=&path=` | a file, as text / markdown / data-URL image, or a refusal naming its size |
| `GET` | `/api/machines` | the registry as configured, without reading the fleet |
| `GET` | `/api/board?project=` | cards with the **run** each one points at (derived from hc) and its place in a checkout's queue (`queued 2/3`), the slot naming that queue **row's** `{machineId, cwd}` rather than the card's run's, so the board renumbers one line at a time; this read also applies the `HANDOFF: review` move and starts the head of each queue whose checkout is free |
| `POST` | `/api/tasks/:id/start` | `{machineId, cwd}` — create the session, send the brief, move the card to `doing`; refuses `checkout_busy`, missing `acceptance`, or a missing `gh` |
| `POST` | `/api/tasks/:id/queue` | `{machineId, cwd}` — start this card when that checkout is free; the new row appends to that checkout's line |
| `PATCH` | `/api/tasks/:id/queue` | `{index}` — move this card to that rank in its own checkout's line (1 is the head) and answer `{index, order}`; `404` when the card has no queue row. A person's act, like `start` and `done` |
| `DELETE` | `/api/tasks/:id/queue` | take the request back |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/tasks*`, `/api/projects*` | the store's routes — called in-process when embedded, forwarded verbatim to `WATCHTOWER_STORE_URL` in standalone mode; the store owns cards and projects. `DELETE /api/tasks/:id` removes a card; it refuses one in `doing` with `409 task_active` |
| `POST` | `/api/sessions/reconcile` | re-read the machines and settle sessions whose panes are gone |
| `WS` | `/ws` | fleet invalidation (`fleet-changed`); `ping` → `pong` |

### Transcript codes

The UI branches on these rather than showing an empty panel:

| code | meaning |
|---|---|
| `not_written_yet` | new session; pi writes the log on the first message |
| `log_gone` | it had a log and the file is no longer there |
| `log_unavailable` | the machine or file could not be read |
| `no_path` | no transcript was found in pi's session directory for this pane |
| `contract_mismatch` | the store answered a card shape this gateway does not know (`expected`/`got`) |

---

## Behaviour worth knowing before you file a bug

- **Reads are subprocesses; two things are long-lived.** Every `hc` read is a
  spawned command (`runHc`, async), so a fleet snapshot blocks for milliseconds,
  not seconds, and there is no per-machine socket to babysit. The long-lived
  connections are `hc events` (the fleet stream, reconnecting with backoff) and
  `hc connect` (one live terminal per viewer).
- **SQLite is a cache.** Never treat a row as proof that something exists in hc;
  reconcile from one `hc ls --all --json`. Addresses are per-machine, so always
  key by `(machine_id, address)` — `t7` exists on every machine.
- **`done` ≠ `idle`.** `done` means "completed, unseen". Waiting on `idle` alone
  once took 60 s.
- **A card's run is derived, never stored** (`server/board.ts`), and a queued
  start is a request, never a card state (`server/queue.ts`). Both are pure and
  tested; the caller is `boardFor` in `server/main.ts`.
- **A queue's order is data, not the clock.** The visible line *is* the priority
  order: `queue.position` inside one `(machine_id, cwd)` decides who goes next,
  `nextToStart` takes the first row whose holder is null, and a new row appends
  (`max + 1`) so a line nobody reordered behaves exactly like the FIFO it was.
  Only one checkout's line moves at a time — cards waiting on another machine or
  another directory are a different queue — and moving one is a person's act
  (`PATCH /api/tasks/:id/queue`), never an agent's and never a card field.
- **`/model` does not write a `model_change` entry** — the live model is read from
  the pane footer, and a switch is verified by re-reading it.
- **A session's only durable identity is its transcript path.** A terminal that
  dies takes its address with it; the transcript outlives it.
- **Events are lossy.** Bounded history, `events_lost` closes the connection, and
  there is no ordering boundary against snapshots. Events are invalidation
  signals; state is re-read.
- **`/tmp` is not writable on Android**, and `bun`/`herdr` are not on the
  non-interactive PATH. Runtime paths live under `$HOME`; binaries are absolute.

## Testing

From the monorepo root, `bun run test` is the whole gate: the `bun:test` suites
(`test:unit`), then the two standalone harnesses `test:files` and `test:place`.
Those two are `*.check.ts`, not `*.test.ts`, because a module-scope
`process.exit()` in a discovered file ends the whole run: it made `bun run test`
green after one file. Individual scripts: `test:board`, `test:queue`, `test:audit`,
`test:chat`, `test:live`, `test:files`, `test:place` and `test:dirs` are the
individual ones. Every script loads
`tests/preload.ts`, which points `WATCHTOWER_DATA` **and** `WATCHTOWER_STORE_DB`
(the board database) at `~/.cache/watchtower-tests` — so a test run can never write
the live cache or the real board. Do the same for an ad-hoc `bun -e`: importing
`server/db.ts` opens the real path otherwise, and that accident has happened.

For UI work there is a checked-in probe — a real browser over CDP,
reading geometry and DOM state instead of screenshots — in `tools/`; see
`tools/cdp-probe.mjs` and `tools/cdp-chrome.mjs`. The
patterns that actually caught bugs here: **measure the containing block, not just
the element**, dump the DOM before clicking anything, and **re-run the check after
each attempt**.

Hover needs one thing said out loud: `hover:` utilities live inside
`@media (hover: hover)`, a headless Chromium has no pointer and answers
`(hover: none)`, and no CDP call changes that — so a hover check would silently
measure nothing. An expression file whose first lines say `// probe: hover=<css
selector>` makes `tools/cdp-probe.mjs` start its own pointer-capable browser (the
attached one is left alone) and put a real mouse on that element; the printed
object then carries `hoverSupported`, plus the resting and hovered computed styles.
`tools/probe-hover.js` is the worked example — a running card's
`hover:border-success/70`:

```
node tools/cdp-probe.mjs http://127.0.0.1:8076/projects/13/board tools/probe-hover.js 1280 900
```

A hover is not always one element, so three more directives sit next to it:
`hover=<point> => <measure>` points the mouse at one element and compares another
(the only way to see a `group-hover:` rule: the class is on the child, the pointer
is on the group); `focus=<selector>` focuses before the resting sample with
`focus({focusVisible: true})`, so focus+hover is one pair of readings rather than
two page loads; `setup=<js>` runs one awaited expression first — how a check opens
the surface it measures (a tab, a disclosure) with the page's own handler — and
`settle=<ms>` waits out the mount. `hover=` is repeatable, one measurement per
line, and each block reports `wasVisible` and `scrolled` (which scrollable
ancestors moved, how far), because a hover inside a scrolled lane is a different
claim from a hover on something already on screen.

Six checks use those, and each says what it measured rather than that it passed:

| file | what it exercises | where |
|---|---|---|
| `probe-hover.js` | a card's own edge, `hover:border-success/70` | `/projects/:id/board` 1280×900 |
| `probe-hover-bg.js` | a fill, `hover:bg-accent` on the board's view toggle | `/projects/:id/board` 1280×900 |
| `probe-hover-focus.js` | focus+hover together: the sidebar fold header's fill under its focus ring | `/projects/:id/board` 1280×900 |
| `probe-hover-lane.js` | a hover inside a scrolled surface: the lane strip sideways, a long lane down | `/projects/:id/board` 390×844 |
| `probe-hover-group.js` | `group-hover:` — pointer on the drawer seam, paint read on its line | `/sessions/:id?tab=files` 1280×900 |
| `probe-hover-tree.js` | `group-hover:` — pointer on a tree row, the byte count's `opacity-0 → 100` read on its span | `/sessions/:id` 1280×900 |

The lane check wants a phone width on purpose: at 1280 the five-lane strip fits and
has nothing to scroll, so it returns `pass: false` with that reason rather than
passing on a measurement of nothing. The group check is the one that needs
something from you — any session URL will do, because the drawer's seam is the
`group` it hovers. The drawer is the session's `files` tab, and that tab is part
of the address, so `?tab=files` opens it as the page loads — no click, and a
reload lands in the same drawer. The
tree check needs a session with a **live** workspace to read (the tree is a real
listing, not a fixture): `setup` opens that tab, expands directories until one
reveals a file, marks that row and measures its size span, so a session whose
machine is gone fails at `setup` rather than on the `group-hover:` rule.

## Deploy and ops

The app keeps its flat release shape: the gateway has **zero runtime
dependencies**, so a release is a tarball of `server dist store package.json` plus a
one-path `tsconfig.json`, with no `node_modules` and no install step. `dist` is read per request, so a UI release
needs no restart; a `server/**` change does.

| Piece | Where |
|---|---|
| Deploy templates | [`../../deploy`](../../deploy) — systemd units, an nginx vhost, the lens installer, `machines.example.json` |
| Checkout shape | a clone with `bun install` + `bun run build` in place |
| Release shape | a flat tarball: `server/ dist/ store/ package.json` plus a one-path `tsconfig.json`, no git, no `node_modules` |
| Reverse proxy | nginx per instance; websockets need `proxy_buffering off` and a long `proxy_read_timeout` or the event stream clumps and dies at 60 s |

Two instances on one host means two separate `WATCHTOWER_DATA` dirs. They share
the `hc` core. Each embeds its own board by default; a host that wants one board
across them runs the store as one service on `:5281`
(`deploy/systemd/hc-watchtower-store.service`) and sets `WATCHTOWER_STORE=standalone`
on every gateway — then a card written in one is a real card the others see,
which is why a second instance on the shared store is not a sandbox. Name them so
the header says which one you are looking at: `WATCHTOWER_INSTANCE=stage` / `prod`
/ `worktree:<branch>`.
