# Agent-proposed cards — how a session asks for work

An agent working in a watchtower session can file a card on its project's board.
It cannot move one, start one, or call one done. This document is the channel: the
line, the parser, the claim table, and the limits that are deliberate.

Written 2026-11-17, at the owner's request: *"I want to be able to tell an agent
in a session like 'add these proposals as tasks to our watchtower project…'"*.

## Why not a tool

Three transports were considered, and each was worse than the one already in the
codebase:

| candidate | why not |
|---|---|
| **MCP server** | pi runs on every device, so the server runs there too and must reach the board — the tailnet API plus the fleet's Basic credential in every machine's pi config, a process and a version to keep in sync per host. It is the `pi-agents` problem again (present here, absent there, `agent_spawn` failing silently). It buys typed tools; the payload is three short fields. |
| **`hc`** | `--on` takes a machine *the core dials*. The hc inside a session on `machine-b` knows only `machine-b`, and `hc send` delivers to a terminal, not to a board. There is no primitive back toward the core host, and adding one would be a second fleet topology. |
| **`curl` from the agent** | the same credential on every machine, and every agent becomes a second writer of the board. |

What already exists is the channel the board reads from an agent: **its last
message**. `HANDOFF: review` travels that way (`handoffOf` in `server/board.ts`),
and it is the only place an agent can say something the gateway acts on. A card
proposal is one more line in the same message, read by the same code path
(`applyProposals` in `server/main.ts`, on the board read and the 60 s tick).

## The line

```
CARD: <title> :: <what the work is> :: <the command that proves it is done>
```

- One per line, at most **five** per message (`PROPOSAL_CAP`).
- `::` is the only separator; a title may hold any other punctuation.
- The scope and the done test are optional (`CARD: a title` is a valid card).
- Only the **last assistant message** counts, and a line inside a code fence is
  ignored — an agent explaining the format writes it in a fence, and that is not
  a proposal.
- Markdown emphasis at the ends of a field is stripped (`**CARD: retitle**`,
  `` CARD: `fix it` ``), because an agent bolds whole lines and a card titled
  `retitle**` is a typo a person has to fix.

## Where the agent learns it

Two prompts, both editable on `/settings` → **agents**:

- **`session brief`** — sent as `pi --append-system-prompt` when a session is
  started from a project page. It is context, not a message: a session a person
  opened is waiting *for that person*, and a first user message would make pi
  answer "understood", spending a turn and a model call and putting a fake
  exchange at the top of the transcript.
- **`card brief`** — a card's run already gets a brief (its first message), and
  the same paragraph is part of it, so a run can file follow-up work.

Both defaults carry the format, pinned by `server/prompts.test.ts`: an edit that
removes `CARD:` silently disables proposals, which is the one thing that test
exists to make visible.

## What happens when an agent proposes

1. The board read (or the tick) reads the session's transcript — the same 20-message
   read the hand-off uses — and parses the last assistant message.
2. Each proposal is **claimed** in the gateway's own `proposal` table, keyed
   `(session, turn, index)`. The insert is the lock: two board reads, or a read and
   the tick, cannot both create the same card.
3. The card is posted to the store (`POST /tasks`) with `state: backlog` and
   `proposedBy: <session id>`. A refusal from the store releases the claim, so the
   next read retries instead of losing the request.
4. The card appears in **backlog** with a `proposed` mark that opens the session
   that asked. Nothing runs.

The gateway is the writer, always. The store stays the single writer of the board
and the only thing that decides what a card is; the agent's contribution is a
sentence and its session id.

## The rules this keeps

- **A proposal never starts anything.** It lands in `backlog`, where a person
  triages it. `ready` is where a card waits for a *person's* start or queue.
- **The agent never moves, starts or finished a card.** The prompt says so, and
  there is no sentinel that could: only `HANDOFF: review|blocked` moves a card
  (and never to `done`).
- **The order of a queue is not an agent's to change either.** A person's line is
  reordered by a person (`PATCH /api/tasks/:id/queue`, the arrows and the drag on
  the card); nothing an agent writes reaches it, and there is no `AHEAD:` line.
- **Provenance is a separate field.** `proposedBy` is not `sessionId`: `sessionId`
  is the run, and a proposal has none. Setting it would make `deriveRun` report a
  card nobody started as "starting".
- **A session with no project cannot propose.** There is no board to file into, and
  picking one would be the app choosing a project for a person.
- **One card per claim, one claim per line.** A retried board read is not a second
  card; a store outage is a retry, not a loss.

## Limits, deliberately

- **Live sessions are read; a closed one is read once while it is fresh** (ten
  minutes). A session closed the instant it replied could lose its last proposal
  before a read saw it — ask again, or keep it open for one poll.
- **Only this gateway's sessions.** A run started by another instance is a terminal
  here without a session row, so it has no `project_id` and proposes nothing. The
  instance that owns the session is the one that writes the cards.
- **No editing, no queueing.** `QUEUE:` was designed and is not built: a card an
  agent asks to *start* spends a checkout and a model's time, and that is a
  person's tap. If it is wanted, it should call the same `enqueueTask` the button
  does, so the refusals cannot drift.
- **No per-project switch.** There is no "this project does not take proposals";
  until one is asked for, the prompt's own wording is the switch.

## Verifying it

The parser is pure (`proposalsOf`, `server/board.test.ts`); the claim table is
tested against the scratch cache (`server/proposalStore.test.ts`). End to end, a
scratch gateway is enough — it needs no registration, because the card is written
through the store:

```bash
# a session in a project, then a turn that answers with a CARD line
curl -s -X POST localhost:PORT/api/sessions -H 'content-type: application/json' \
  -d '{"machineId":"local","name":"proposal check","projectId":"17","projectName":"The Brut"}'
curl -s -X POST localhost:PORT/api/sessions/<id>/prompt -H 'content-type: application/json' \
  -d '{"text":"Reply with exactly: CARD: a test card :: nothing :: echo ok"}'
# the board read is what files it
curl -s "localhost:PORT/api/board?project=17" | grep -o 'proposedBy[^,]*'
```

`hc get <address> --json` after the create is how you check that the brief
reached pi: its argv ends with `--append-system-prompt <the session brief>`.
