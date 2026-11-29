# Glossary

This project has three vocabularies in one — `hc`'s, the store's, and the UI's —
and some of the words mean different things in each. This page is the dictionary.
Where a word is ambiguous, the entry says so and gives the one to use.

Start with the shape, then read the table for the thing you are looking at.

```
fleet ─┬─ machine ─┬─ terminal ── session ── transcript
       │           └─ (registry row: three names, below)
       └─ core (hc)

project ─┬─ space ──── machine + folder
         ├─ card ───── a unit of work, on a board
         └─ run ────── a card that was started = a session = a terminal
```

---

## The two surfaces

| word | what it is | not |
|---|---|---|
| **the watchtower** | the product: a gateway plus a store, and the SPA the gateway serves | not a process. Nobody says "the watchtower is down" about one unit |
| **the gateway** | one Bun process: the API, the SPA, the websocket, auth, and every session it starts. `server/`, port `5270` | not the thing that stores projects |
| **the store** | projects, spaces, cards, runs, and the only copy of them. `packages/store/`, loaded by the gateway in its own process; one SQLite file under `WATCHTOWER_DATA` (`store.sqlite`) unless `WATCHTOWER_STORE_DB` says otherwise | not a cache. Its database is the truth — back it up. Not a process, and not the board: the board is what you look at, the store is what holds it |
| **the cache** | the gateway's own SQLite (`$WATCHTOWER_DATA/watchtower.sqlite`): sessions, queue, prompts, custodian logs | not the truth about anything `hc` owns. Deleting it loses queue rows and prompt edits, nothing else |
| **the core** (`hc`, herdr-core) | the program that dials machines and owns terminals. One per user, several gateways may share it | not part of this repo. Know the old `herdr` multiplexer instead? See [`coming-from-herdr.md`](./coming-from-herdr.md) |
| **instance** | one gateway *process*, when a host runs several — `WATCHTOWER_INSTANCE=stage`, and the header badge it draws | not a machine |

## The fleet

| word | what it is |
|---|---|
| **fleet** | every machine the core dials. A fact about `hc`, not about the registry — a machine can be in the fleet and not in the registry |
| **machine** | one host. In the registry it has **three names**, and they are not interchangeable — see below |
| **the registry** | `machines.json`: this gateway's rows, read at boot. It is what makes a machine *addressable by this app* (label, ssh target, store id). A discovered machine is in the fleet and not in the registry, which is the `register me` card |
| **terminal** | a program the core keeps alive in a pty, addressed `t7` or `machine-a/t7`. `hc` owns it; it can outlive this app |
| **session** | this app's row about a terminal: title, machine, kind, state, transcript path. One terminal, one session — but a terminal you started yourself has no session here |

### A machine has three names, and this is the trap

| name | where | example | used by |
|---|---|---|---|
| **registry id** | `machines.json` → `id` | `machine-a` | `/api/machines`, sessions (`machineId`) |
| **store id** | `machines.json` → `store_id` (column `watchtower_id`) | `machine-a` | projects, spaces, placement |
| **core name** | `machines.json` → `hc` (`hc_name`) | `machine-a-hc` | `hc --on …`, addresses |
| **ssh target** | `machines.json` → `target` | `deploy@machine-a` | the gateway's own `ssh` |

They *may* be the same string. When they are not, a session and a project can talk
about the same host under two different ids — which is why the app carries both.

## Work: the board

| word | what it is |
|---|---|
| **project** | a body of work with a name, a repo (or an anchoring checkout), and a policy about where it may run. `/projects/$id` |
| **space** | where a project lives: **a machine + a folder**. One is the default and is what a session starts in. DDL name: `workspace` |
| **card** | one unit of work on a project's board. `Task` in the contract, `task` in the store's HTTP and table, **card** in every sentence a person reads |
| **lane** | a card's state: `backlog · ready · doing · review · done`. Not a place — the board draws them as columns |
| **run** | a card that was started: the session it created, and what `hc` says about that terminal now. **Derived on every read, never stored** |
| **queued** | a card that asked to start and is waiting for a free checkout. A **request** in this gateway's own table, never a card state — the card stays `ready` and is *drawn* in `doing` |
| **the line** | the order of one checkout's queued cards, and it is data: `queue.position` inside one `(machine_id, cwd)`, moved only by a person. A new row appends, so an untouched line is FIFO by request time |
| **blocked** | a **flag** on a card (a question for a person), not a lane |
| **archive** | a `done` card that left the board: automatically after 24 h, or by hand. A flag; nothing is deleted |
| **worktree** | a separate checkout of the same repo for one card's run (`git worktree add`). **Not a space**: a space is where the project lives, a worktree is where one run lived |
| **preview** | the address a run's work is served at. The app probes it and says up/down; it never serves it |

### The five words for ending or continuing a session

| word | what it does | leaves behind |
|---|---|---|
| **terminate** | kills the terminal (`hc kill`) | the row, now `closed`; the transcript |
| **close** | marks the row `closed` without killing anything | the transcript |
| **delete** | removes a **failed** row entirely | nothing — and it is refused while the terminal is live |
| **resume** | reopens a closed session's transcript in a new terminal | the same transcript, continued |
| **adopt** | takes over a pi you started yourself, matching it to a session row | a row that now points at your terminal |

## Sessions and their states

| | |
|---|---|
| **kind** | `pi` (an agent, with a model and a transcript) or `terminal` (the machine's own shell: no model, no transcript, no tokens) |
| **state** | `pending` → `created` → `running` → `closed` \| `failed`. `failed` means it could not start or died; only a `failed` row may be deleted |
| **run state** | `none · starting · working · finished · blocked · ended · broken` — what `hc` says about the terminal **now**, joined onto a card on read |
| **terminal state** | `live` or `finished` from `hc`, plus the program's own `status`: `idle · working · done · blocked · error`. `done` means "finished, unseen" and is **not** `idle` |
| **transcript** | the `pi` session JSONL **on the machine that ran it**. Identified by `--session-id <id>`, never by "the newest file" |
| **usage** | model, tokens and cost, summed from that transcript. Recorded when a run settles; never recomputed |

## Words that are prompts, not features

| word | what it is |
|---|---|
| **brief** | the first message a started card sends to `pi`. A template you can edit at `/settings` |
| **session brief** | `--append-system-prompt` given to a session started from a project page |
| **custodian** | a one-off, read-only question about one project, answered by `pi -p` with **no tools and no transcript**. It cannot move a card |
| **nudge** | a deterministic hint ("this project has no repo and 3 cards") — no model involved |
| **prompt** | a row in this gateway's table, editable, overriding a default that lives in code |
| `HANDOFF: review` | the agent's own claim, in its **last** message. The one automatic move; `done` is never reachable this way |
| `CARD: title :: scope :: done test` | an agent proposing a card. It lands in `backlog`, nothing starts |
| **card sentinel** | the two lines above, which every agent-facing brief teaches |

## The words people get wrong

| say this | not this | because |
|---|---|---|
| **card** | task | `task` is the wire and the table; a person moves a card |
| **space** | workspace | `workspace` is the table; the UI has always said space |
| **run** | session, when you mean a card's | a run is derived from a card + session + terminal; a session is the row |
| **the store** | the board, when you mean the process | the board is the tab in the UI that reads it |
| **registry** | fleet | the fleet is what the core dials; the registry is what this app can name |
| **instance** | machine | an instance is a gateway process; a machine is a host |
| **cache** | database, for the gateway's | the gateway's file is disposable; the store's is not |
| **terminate** | close, when you mean kill | close writes a state; terminate ends a process |

## Where each word is defined in code

| word | file |
|---|---|
| `Machine`, `Workspace` (=space), `Task` (=card), `Run` | `packages/contract/src/contract.ts` |
| session states, kinds, `resolvedPi` | `apps/watchtower/server/sessions/lifecycle.ts` |
| run states, `Handoff`, `deriveRun` | `apps/watchtower/server/board.ts` |
| terminal shapes, `statusOf` / `statusReport` | `apps/watchtower/server/fleet/hc.ts` |
| lanes, caps, spaces | `packages/store/src/registry.ts` |
| prompts and sentinels | `apps/watchtower/server/prompts.ts` |
