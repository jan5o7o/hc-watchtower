# Architecture

Two processes, one contract, and two SQLite files with completely different jobs.
This file is about the shape and the reasons behind it. What to install is
[`deployment.md`](./deployment.md); the per-machine ssh prerequisite is
[`machine-access.md`](./machine-access.md).

## The shape

```
   browser ──HTTPS──►  gateway        Bun, 127.0.0.1:5270
                          │             browser, auth, sessions, the fleet UI
                          ├── hc        one core owns every machine and terminal
                          ├── ssh       the gateway's own link, for reads
                          ├── sqlite    a cache of hc, plus this process's own rows
                          └── function ► store        packages/store, same process
                                        projects, spaces, cards, runs
```

The store has **no runtime npm dependencies**, and the gateway imports it: by
default there is one process, and the board is a function call away rather than a
port. A host with several gateways (a stage instance beside prod) can still run one
store as its own service, and then everything between them is JSON over HTTP — the
gateway's transport is the only thing that changes, not the routes.

## What each process owns

| | gateway (`apps/watchtower`) | store (`packages/store`) |
|---|---|---|
| serves | the SPA, `/api/*`, `/ws` and `/ws/terminal` | one JSON API on loopback |
| auth | session cookie (HS256 JWT), HTTP Basic for scripts | none on loopback; a bearer token is mandatory off it |
| owns | machines and terminals *as hc reports them*, session lifecycle, transcripts, file reads, dictation, prompt templates | projects, spaces, cards, runs, meta rows (notes, links, images), the placement policy |
| state | `$WATCHTOWER_DATA/watchtower.sqlite` — a **cache** of hc | its own SQLite — **the truth** about the board |
| per host | one or more | exactly one, shared by all of them |
| writes the other's data | never writes project or card state, except where only it can see the fact (below) | serves data only: no route of it starts a process or calls hc |

Those four are the only card writes the gateway originates, and each one is a
fact the store cannot observe:

- **A start** records the card's `doing` lane with the `sessionId`, machine and
  cwd of the run it actually created.
- **A settled run** patches its cost onto the card, summed from pi's transcript on
  the machine that ran it.
- **`GET /api/board`** moves a card from `doing` to `review` when its agent's
  last message ends `HANDOFF: review`. `done` is never reachable that way.
- **`CARD:` proposals** an agent writes in its last message become cards in
  `backlog`, created by the gateway through the store — see
  [`agent-proposals.md`](./agent-proposals.md).

## Why the store exists

The gateway started as a browser of a fleet: machines, terminals, attach. A
project's board is a different kind of fact. It outlives the terminal that worked
a card, it has to be readable while every machine is off, and two gateways on one
host have to agree about it — which is what makes an evaluation instance write
real cards rather than pretend ones.

So the board lives in one writer with its own clock (`startServer` in
`packages/store/src/main.ts`) and its own file. That clock is the archive
sweep: a card in `done` for a day leaves the board, decided by the store every 60 s
and not by whoever happens to have the page open. The `updated_at` cutoff means a
restored card gets its full day again, and a sweep the service missed is not a
card it lost — the cutoff is a timestamp, not a tick count.

The store also refuses to bind a non-loopback address without
`WATCHTOWER_STORE_TOKEN`, because the thing behind that port is every project and
every card's `sessionId`, which is a lever on a live agent.

## Truth and cache

| | the gateway's sqlite | the store's sqlite |
|---|---|---|
| what it holds | `machine`, `session`, `queue`, `proposal`, `custodian_log`, `worktree`, `prompt`, `session_revoked` | projects, spaces, cards, runs, task events, meta rows, the machines a board may place work on |
| who is authoritative | **hc** for existence, this file for meaning | the file itself |
| if you delete it | the fleet view rebuilds from the next `hc ls --all`; you lose what hc does not know — session titles and transcript bindings, queued starts, custodian answers, the worktrees this gateway cut, prompt overrides, revoked logins | the board is gone. There is no second copy anywhere |
| migration | on boot | on open, forward-only (schema 12 today) |

The distinction is the useful one, and it is not "one is disposable". hc owns
whether a machine or terminal exists; no row in the cache is ever treated as
proof that it does, and every read reconciles against a snapshot. What the cache
*does* own is the meaning this process attaches to those things — which is why
deleting it is a recovery step and not a backup strategy, and why the store's file
is the one to copy.

This mattered once for real: a stray script imported the cache
module against a live data directory, ran its migrations, and the deployed build
answered 500 until the dropped tables and columns were restored. Tests point
`WATCHTOWER_DATA` and `WATCHTOWER_STORE_DB` at scratch paths for that reason
(`apps/watchtower/tests/preload.ts`).

## The one read that joins them

`GET /api/board?project=<id>` is not a forward. It is the single place where the
the store and hc are both read for one answer:

```
cards        the store        GET /tasks?project=…
session row  this cache      sessionId → state, kind, created_at
the terminal hc              one `hc ls --all`, joined by (machine_id, pane_id)
                ↓
             deriveRun     starting · working · finished · blocked · ended · broken
```

`deriveRun` (`apps/watchtower/server/board.ts`) is pure and the run is **never
stored**: hc is the only thing that knows whether a program is mid-turn, a person
replying resumes `working`, and a killed terminal goes from `done` to gone. A tag
on the card would keep claiming "finished" through all three. A run started by a
*different* gateway is joined by the terminal's name instead, which is why a
card's terminal name is a function of the card (`agentNameFor`).

## The contract

`packages/contract/src/contract.ts` holds the shapes both processes read and
write, and `CONTRACT_VERSION = 4`.

**The rule is additive-only.** A field may be added — a peer that predates it
reads every shape it knew — but removing or retyping one needs a version bump,
because that is the case an older peer cannot read. Every additive field in the
file says which version it landed on.

The number appears in three places, and the third is the awkward one:

| where | why |
|---|---|
| `packages/contract/src/contract.ts` | the monorepo copy, and where the shapes are edited |
| `packages/store/contract.ts` | the store's vendored copy — the store ships without the workspace |
| `CONTRACT_VERSION` in `apps/watchtower/server/main.ts` | a release is a flat tarball of `server/ dist/ package.json` with no `node_modules`, so the constant cannot be imported at runtime |

The gateway imports the contract as `import type` only, which is erased at build
time and is what keeps a card route from depending on the package. That is also
why the number is copied by hand: it is the one value that has to exist at
runtime.

The two files are identical in types today; they differ in comments (610 vs 607
lines, and every differing line is a comment). A plain `diff` fails, so nothing
in the gate enforces it — adding a field on one side and not the other is the
drift this arrangement invites.

**Checked at boot, once.** `checkStoreContract` asks `GET /health` for the store's
`contract` and logs it, or warns loudly that card reads will answer
`502 contract_mismatch` until the two agree. Boot is not blocked: the routes that
do not read a card work without a store, and refusing to start would turn a
version skew into an outage.

**Checked per request, by shape.** The version is compared once; every request
after that validates what it actually reads. A card missing `id`, `projectId`,
`title` or `state` used to fail later and somewhere else, so `assertCards`
raises `ContractMismatch` and the route answers:

```json
{ "error": "contract_mismatch", "expected": "card.title (string)", "got": "undefined" }
```

with `502`. A store it cannot reach at all is `502 store_unreachable` with a
`detail` clause; the two are kept apart because one is a version problem and the
other is a socket.

## A session's life

One row, one terminal, one transcript. The full rules — including the incident
that produced them — are in [`session-identity.md`](./session-identity.md).

| # | step | who acts | the fact written down |
|---|---|---|---|
| 1 | `POST /api/sessions` | gateway | row inserted `pending` with a uuid, the title, the machine, and the worktree when the cwd is one |
| 2 | `hc run --bg --json --no-parent --name wt-<rowid>-<tag> -- pi --session-id <uuid> …` | hc starts pi in a terminal that outlives the request | row → `running`, `pane_id` = the address (`t7`, `machine-a/t15`) |
| 3 | pi writes `<timestamp>_<uuid>.jsonl` | pi, on the first message | `session_path`, from `discoverSessionPath` |
| 4 | `GET /api/sessions/<id>/transcript` | gateway reads the file over its own ssh | `messages_seen`, and the usage summed over the turns |
| 5 | `reconcileSessions` on `hc ls --all` | gateway, at boot and every 60 s | row → `running` while live, `closed` when it ended, `failed` when it ended with an exit code or a signal |

Three details are load-bearing rather than incidental:

- **The uuid is assigned before any remote call**, so the transcript is
  identified rather than guessed. A path is bound only while `session_path IS
  NULL`, so a wrong one would be permanent — which is exactly what happened once.
- **`hc ls --all`, never plain `hc ls`**: a finished terminal is the case settling
  has to get right, and without `--all` it is absent from the snapshot.
- **`done` is not `idle`.** Both mean the turn ended; neither means the card is
  done.

A terminal session (`kind: 'terminal'`) has no model, no turn and no transcript:
it is a shell on the machine, and its identity is the hc terminal and nothing
else.

## One core, one store, several gateways

- **One hc core per user.** A terminal started from any gateway on the host is a
  real terminal in the same fleet, because it is the same core.
- **One board, in whichever shape the host needs.** Embedded, which is the default,
  it is a function in the gateway: every gateway keeps its own board and its own
  SQLite file. Shared, it is one service on `:5281`, installed once by
  `deploy/store/install.sh`, which is idempotent and never starts a second one —
  the installer verifies `<host>:5281/health` after it lands and fails when the
  service does not answer, because a second writer would be a second source of
  truth.
- **Several gateways per host**, each with its own `WATCHTOWER_DATA`, its own port
  and its own session table. On a shared board that makes an evaluation build a
  third view of the same cards rather than a sandbox: a run started by another
  instance is a terminal here with no row behind it, so the pill works and the
  hand-off does not. Embedded, the same second gateway is a sandbox with its own
  board, which is what `WATCHTOWER_STORE_OWN=1` acknowledges.

## Going deeper

| file | what it is the manual for |
|---|---|
| [`live-terminal.md`](./live-terminal.md) | the attach WebSocket, the frame codec, credit and backpressure |
| [`session-identity.md`](./session-identity.md) | the three identities, the discovery fallback, how to repair a wrong binding |
| [`worktrees.md`](./worktrees.md) | a card's own checkout: cutting, removing, what it is not |
| [`agent-proposals.md`](./agent-proposals.md) | the `CARD:` and `HANDOFF:` channels and why they are prompts, not tools |
| [`../packages/store/docs/http-api.md`](../packages/store/docs/http-api.md) | every store route and its refusals |
| [`../apps/watchtower/README.md`](../apps/watchtower/README.md) | every gateway route, the data model, the invariants |
