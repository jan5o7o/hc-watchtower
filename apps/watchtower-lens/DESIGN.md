# the lens (watchtower-lens) — design

A durable orchestrator for a fleet of machines. It answers three questions the
terminal cannot: **where does this project run, what is running right now, and
what happens to that work when I close the laptop?**

The name is a statement about state: a watchtower *watches and acts* across
machines, and it keeps watching after the phone goes to sleep.

## The problem

The fleet is a foldable phone, a Mac mini (always on), a MacBook Air, a Linux
laptop (always on), and a server — all reachable over one private network, all
driven through herdr-core.
Projects default to the server, but an iOS project belongs on an Apple machine, and
that answer changes as the project changes. Each project has a GitHub repo.

Today the operator decides placement by hand, in their head, per session. The
knowledge — *this project needs Xcode*, *that one must not run on the mini* —
lives nowhere, so it is re-derived every time and forgotten every time.

## Three kinds of state, three owners

| State | Owner | Why |
|---|---|---|
| Project identity, placement policy, runs | **this repo** (SQLite on the host) | Truth. Must not vanish when a device does. |
| Conversation, task graph, spend | **pi-durable** (SQLite on the host) | Commits before display; resumes at a checkpoint. |
| Machine, workspace, pane, live agent | **herdr-core** (one core, dials the fleet) | It already owns processes there. |

The line that decides everything: the watchtower's database describes itself as
"a cache of something hc is authoritative for… never treated as truth". A
project is not something the terminal runtime knows about, so it cannot live
there.

---

## D1 — Truth lives in a separate database from the cache

**Decision.** The lens owns `project`, `workspace`, `run`, `session`, `spend`,
`task_event`. The watchtower keeps its `machine`/`terminal`/`session` cache and
never opens our file.

**Consequence.** No snapshot, restart, or unreachable device can delete a
project. Reconciliation only ever *updates* fields the supervisor is
 authoritative for
(`label`, `last_seen`), never existence.

**What would change it.** Nothing. This is the reason the service exists.

## D2 — Placement is a policy, not a home

**Decision.** `PlacementPolicy { prefer, require, forbid }` constrains *where a
workspace may be created*. A project may have several live workspaces at once —
dev on the server, an iOS build on the Mac.

**Consequence.** `rankPlacement()` is deterministic and explains itself:
every rejected machine carries a reason (`forbidden`, `missing-tag: xcode`).
Silence is a bug. The model may break ties among equally ranked candidates, but
is never asked "where should this go".

**What would change it.** If the fleet grows past ~6 machines, or policies start
needing union/intersection composition, the policy becomes a small expression
tree. Not yet.

## D3 — Devices are tool backends; herdr-core is preferred, not required

**Decision.** `Device` has exactly two capabilities: `exec` (SSH, universal) and
`supervisor` (pluggable). `HerdrCoreSupervisor` is the preferred adapter;
`TmuxSupervisor` is the fallback and is what actually runs on machines that have
no `hc` yet.

The two halves deliberately use different transports: `exec` goes to *the
machine* (SSH), while the supervisor goes to *the core* (local `hc`), because
herdr-core dials the fleet itself. A remote run is therefore `--on mini`, not an
SSH hop, and an unreachable machine is a `machine_not_connected` from the core
rather than an SSH exit 255.

**Consequence.** Durability logic never reaches past this interface, so an hc
update cannot break the task graph, and a machine without hc still runs
services. **Durability logic must never branch on an hc address or id.** The
run's own id is its identity; `RunCoordinate` is a resovable hint.

**What would change it.** If hc's socket API becomes stable and universal
enough that tmux is dead weight, the fallback stays anyway — it costs ~80 lines
and is the reason the system works when the primary path is broken.

## D4 — One writer per database

**Decision.** The lens is the only writer of its SQLite file. The watchtower
reads projects over `WatchtowerReadApi` (`contract.ts`). pi-durable's harness,
when it lands, is its own process holding its own storage.

**Consequence.** The watchtower gains one upstream dependency that degrades
safely: if the lens is down, the machines view renders without project labels —
the same behaviour it has today. Two writers would mean silent corruption, which is
undetectable until it is expensive.

**What would change it.** Nothing. pi-durable itself requires one owner per
storage; matching that rule everywhere is cheaper than two exceptions.

## D5 — Tailscale partitions are normal

**Decision.** Every device failure is classified at the transport edge
(`isTransportFailure`): SSH exit 255 means *retryable*, a command's own exit
code means *the command's problem*. A retryable failure makes the task sleep and
wake; a terminal one parks it and reports.

**Consequence.** "The air is asleep" must never look like "the move failed".
Parking is visible (`task_event`, `run.state = lost`) so the operator can act.

**What would change it.** Nothing, but the classification must be *tested*:
every adapter needs a test that a dead machine yields retryable, and a failing
command yields terminal.

## D6 — Every project has a repo; therefore every device is disposable

**Decision.** `project.repo` is mandatory, and a move refuses to start unless the
source checkout is clean and pushed.

**Consequence.** A placement move is a **rebuild, not a migration**. Provisioning
phases can always delete and re-clone, which makes them idempotent, which is what
makes them safe to replay. Nothing that matters exists only on one device.

**What would change it.** A project with genuinely irreplaceable local state (a
signing identity, a database dump) declares it in `needs` and the provision phase
takes a backup. The invariant stays.

## D7 — A move is a durable state machine

```
plan → drain → push → provision → start → verify → cutover
```

Each arrow is a committed phase in a pi-durable task. Kill the orchestrator mid-
move and it resumes at the phase, not from the top.

**Replay is not idempotence.** Every phase must be check-then-act, and every
phase that starts something long-lived stores a *handle* (`RunCoordinate`) that a
later phase verifies rather than re-running a fire-and-forget command. Where a
step cannot be made idempotent, it gets its own phase so it is never blindly
replayed.

**What would change it.** Nothing. This is the reason to use pi-durable at all —
everything else here could be a shell script.

## D8 — Model calls are a dependency, not a foundation

**Decision.** Placement, draining, provisioning, and verification are code. The
model is used for the parts that need judgment (which files matter, what a test
failure means, how to phrase a follow-up) and for conversation.

**Consequence.** The system stays debuggable when a provider is down, and cheap
when nothing needs thinking. Spend is tracked per conversation (`spend` table,
fed from pi-durable's `pi.usage`) so a cap can be enforced *before* a run starts.

**What would change it.** Nothing.

## D9 — herdr-core replaces herdr, and one core owns the fleet

**Decision.** The supervisor is `herdr-core` (`hc`), driven via `createDevice`.
The orchestrator talks to the core on its own machine; other machines are names
(`Machine.hcMachine`) passed as `--on`, and their terminals are addressed as
`mini/t7`. `SupervisorKind` is `"herdr-core" | "tmux"`, and the registry rewrites
the older `"herdr"` value on migration rather than leaving rows that select a
nonexistent adapter.

**Consequence.** Three simplifications, each removing code rather than adding it:

- **No exit-code marker files.** hc reports `exit_code` and `reason`, so the
  `~/.cache/watchtower-lens/*.exit` mechanism (and the SSH read to check it) is
  gone.
- **No argv quoting.** hc takes argv as argv; the old adapter's "join, then quote,
  then hope the pane's shell agrees" step has no equivalent.
- **No SSH hop to run something.** The core owns the connection to the machine.

And one new obligation: **`not_found` is not proof of loss.** hc answers
`not_found` for a terminal that is gone *and* for one it cannot reach, so the
adapter asks `machine list` before deciding. `unreachable`/`connecting` becomes
a retryable `machine_not_connected`; `connected` means the terminal is genuinely
gone (`lost`); a machine that is not in the list is terminal (`machine_unknown`,
"add it"). That check is the whole reason D5 still holds under hc.

**What would change it.** If two cores ever need to own the same machine (for
example one per operator), `Machine.hcMachine` becomes a `core + name` pair and
addressing follows. Not yet: one core, one truth.

## D10 — A project's id is assigned, and its name is only a label

**Decision.** `project.id` is `INTEGER PRIMARY KEY AUTOINCREMENT`, serialised on
the wire as a string (`"7"`). It is never derived from `name`, and `name` is an
editable column (`PATCH /projects/<id> {name}`) whose only rule is uniqueness and
a printable 64-character bound.

**Consequence.** A rename is one column. The URL, the cards' `projectId`, every
`workspace.project_id` and every session that points at the project keep pointing
at it, which is what makes "the name can be changed" a feature rather than a
migration. It also settles which of the two is allowed to be load-bearing: nothing
may resolve a project *by* name, and the gateway reads a project only by id.

Renumbering the rows that existed before this decision needed the one bridge in
the shape: `Project.legacyId` (the old `p_etch`-style id, null for everything
created since) exists so a consumer that had written the old id down — the
gateway's `session.project_id` and `custodian_log.project_id` — can move its own
references once, instead of quietly emptying every project's sessions tab. It is
a migration crumb, not an address, and nothing keys on it.

**What would change it.** If projects ever need to be referenced from outside the
two processes that already hold ids (a git remote, a card URL in a PR body), the
id gains a prefix or a durable alias table. Not yet: a number is enough for one
fleet.

---

## D11 — A project's spaces: one default, the rest related

**Decision.** A `workspace` row is a *space*: a machine and the folder the project
lives in on it. Exactly one space per project carries `is_default` — the one a
session starts in, which the gateway's compose form and a card's start both read —
and the rest are related, each with an optional `note` saying what it is for. Both
columns are additive on contract 4 (`Workspace.note` / `.isDefault`, optional), so
an older peer keeps reading every shape it knew.

**Consequence.** The single-default rule is enforced in one place and cannot drift:
the registry clears the old flag before setting the new one, and the partial unique
index `workspace_one_default` refuses a second flagged row outright. A project with
spaces always has somewhere work begins; removing the default promotes the oldest
remaining space rather than leaving the question unanswered. A workspace-anchored
project has exactly one space (`anchor_project`, `anchor_workspace`), because that
checkout is the only copy of its work — the same fact that forbids every other
machine in its policy.

**What would change it.** If a space ever gains its own lifecycle (a provisioning
state the gateway drives, a per-space policy), the default stops being a column and
becomes a pointer on the project, because "where work starts" would then be a
choice about a project rather than a row of it. Not yet: the rows are addresses.

---

## Degraded modes

| Situation | Behaviour |
|---|---|
| hc core down, SSH up | `exec` fine; the supervisor is unavailable → tmux or wait |
| machine not added to the core | `machine_unknown` → park with "hc machine add" (terminal) |
| device offline | retryable failure → task sleeps → wakes when the device returns |
| workspace/pane vanished | `run.state = lost` → rebuild from git, cheap by D6 |
| orchestrator restarted mid-phase | resumes at the phase (D7) |
| the lens down | machines view unaffected; project labels absent |
| the watchtower down | the lens is still readable over its API, as today |

## What is deliberately not here yet

- No HTTP surface for starts/stops. `contract.ts` is the shape; recon settled
  `RunCoordinate`, so the endpoints are now unblocked.
- No pi-durable dependency yet. The registry must be provably correct on its own
  before a durable task engine writes to it.
- No UI. The watchtower is the UI.
- No `events.subscribe` stream. `status()` polls one terminal per call; when the
  fleet view wants live run state, the stream is the answer (recon finding 12),
  not a faster poll.

## Recon results — herdr-core 0.1.14 (`hc`), live core

Verified against a running core, then encoded in `src/adapters/herdr-core.ts`
and its fake-transport tests. Every line below was executed, not read from a
doc.

1. **`run --bg --json` returns an address once the program is started**:
   `{ address: "t1", agent: "sh", cwd: "/tmp", name: "pw-probe", state: "live" }`.
   On an added machine the address is `mini/t7` — the same string `get`, `read`,
   `kill` and `attach` take. That address is what `RunCoordinate.terminal` stores.
2. **Exit status is real.** `get --json` on a finished terminal returns
   `state: "finished"`, `reason: "exited"`, `exit_code: 7`. So the old adapter's
   marker file (`printf '%s' "$?" > ~/.cache/watchtower-lens/<name>.exit`), and the
   SSH round-trip to read it, are gone. `reason` is the second half of the answer:
   `killed`, `signaled`, `host_shutdown`, `holder_lost`, `stopped_by_restart` are
   *not* a clean exit and are not reported as one.
3. **argv is argv.** `hc run -- sh -c 'printf "<%s>" "$@"' _ "a b" --cwd` preserved
   `["sh","-c",...,"a b","--cwd"]` exactly. No joining, no quoting, and `--` keeps
   a leading `-` from being read as an hc option. (A *single* string is a shell
   line — that is the mechanism used for `env` injection.)
4. **Names are narrower than ours**: 1-32 of `a-z 0-9 - _`, starting with a letter
   or digit, and "not shaped like an id (`t7`)". `terminalName()` maps our run ids
   in, and `name_taken` is what a collision becomes — visible, and terminal.
5. **`--no-parent` gives `parent: null` even with `HC_TERMINAL_ID` set** to another
   live terminal (checked by exporting one). Without it, a run started under an
   agent's terminal ends when that terminal's program does — the opposite of D7.
   A started terminal also survives the caller process exiting: the terminal
   belongs to the core, not to the process that asked for it.
6. **The CLI works outside a terminal**, so a systemd service drives it. It does
   *not* forward its own environment to the run (`FOO=1 hc run …` arrived empty),
   and `run` has no `--env`; `StartSpec.env` is therefore applied as `env K=V …`.
7. **Errors are `{error:{kind,message,hint}}` on stderr**, exit codes vary by kind
   (`not_found` → 3, `spawn_failed` → 1, `machine_unknown` → 4). Classification
   reads `kind`. `unavailable` is retryable; `machine_unknown`, `needs_update`,
   `name_taken`, `spawn_failed` and `invalid_params` are terminal.
8. **`not_found` conflates "gone" with "unreachable."** `get mini/t3` against an
   unreachable machine is not distinguishable from a removed terminal by the
   error alone, so the adapter consults `machine list --json`
   (`state: connecting | connected | needs_login | unreachable`) before answering
   `lost`. `machine_unknown` comes from the core with the hint
   `hc machine add <ssh-target>`, and is how "this machine was never added" is
   told apart from "this run is dead".
9. **A machine is a name, not a route.** `--on` takes the name the operator chose
   in `hc machine add`; `machine list` shows it with `host`, `target`, `version`
   and `state`. `Machine.hcMachine` carries that name; `Machine.target` stays the
   SSH host and `Machine.id` stays ours.
10. **Status is the program's own word** (OSC 7501): `live` terminals carry
    `status.state` of `idle | working | done | blocked | error`. `blocked` means a
    person is needed, and is surfaced in `RunStatus.detail` rather than invented
    as a new state — the contract has no `blocked`.
11. **A connection failure does not prove a mutation was not applied** (true of any
    remote call, and hc's own guidance). Every mutating phase must inspect state
    before retrying — the sharpest concrete argument for D7's check-then-act rule.
12. **The JSON-RPC surface is bigger than the CLI**: `events.subscribe` streams
    per-terminal fact changes, and `terminal.run` accepts `env`. Both are the
    obvious next step if polling `get` per run becomes the expensive part, or if a
    Windows machine joins the fleet.

## Open questions

1. **Harness placement:** one pi-durable `Session` per project, or one per
   conversation with the project as a document? Leaning per-conversation, because
   a project's agent history reads better as many threads than one endless one.
2. **Which machines run hc:** a herdr-core machine must be added to the core
   (`hc machine add <ssh-target>`) and be `connected` in `machine list`, or it
   needs the tmux adapter. That listing is the preflight to gate on; the seed
   still declares `mini`, `machine-a` and `zflip` as tmux because they are not in
   the core's list yet.
3. **Scheduled checks:** health polling of live workspaces belongs in a pi-durable
   sleeping task, not in a cron + webhook. Confirm the `onWake`/alarm pattern fit
   on a plain process on one host (the README's example is a Durable Object).
4. **Naming:** settled — the app is the watchtower (`apps/watchtower`, package
   `watchtower`), this service is the lens (`apps/watchtower-lens`, package
   `watchtower-lens`), and the wire shapes are `@watchtower/contract`. Both ship
   from one repository; neither is published.
5. **Auth:** the orchestrator can SSH to every machine, and the local hc core can
   start a program on every machine it has added. That is a root-equivalent
   credential. Tailscale-only bind, and no public listener without a front door.
