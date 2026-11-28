# AGENTS.md — the lens (watchtower-lens)

Orientation for agents working on the lens. It lives at `apps/watchtower-lens/`
in the watchtower monorepo — this file is the package's own, and the monorepo's
the monorepo's gates and the two-process rule still apply.
Read `DESIGN.md` before changing a shape; every decision there has a "what would
change it" line, and that line is the honest test for your change.

## What the lens is

The **truth layer** for a fleet of machines: projects, placements, runs. It runs
on the gateway's host and pairs with the watchtower (`apps/watchtower`: the Bun gateway and
fleet UI), which holds only a **cache** of herdr-core.

Do not add UI here. Do not add hc-specific logic above `src/adapters/`.

## Layering (keep it this way)

```
contract.ts     wire shapes shared with the watchtower; JSON only, epoch ms, no Dates
schema.sql      truth tables; one writer
src/registry.ts the only code that touches the database
src/placement.ts pure functions; no I/O; the tests are the spec
src/device.ts   Device = exec (SSH or local) + supervisor; classify transport failures here
src/adapters/   one file per supervisor (herdr-core, tmux); the only hc-aware code
```

Rules:

- **Nothing outside `src/adapters/` may branch on an hc or tmux identifier.**
  A run's identity is `Run.id`; `RunCoordinate` is a resovable hint.
- **One writer.** `Registry` owns the SQLite file. The watchtower reads over
  `WatchtowerReadApi`. Adding a second writer is the one mistake that is silent
  and expensive.
- **Truth is not a cache.** Never write a `project` row from a snapshot, a
  scrape, or a reconciliation pass.
- **A project's id is assigned, and its name is a label** (D10). `id` is
  auto-increment and never derived from `name`; `name` is editable and nothing
  resolves a project by it. `legacy_id`/`Project.legacyId` exists only so the
  gateway can move the references it wrote down before the ids changed — do not
  key on it, and do not add another consumer.
- **Every project has `repo`.** Code that provisions must be safe to replay
  because of it (D6).
- **Replay is not idempotence.** A phase that starts something long-lived stores
  a handle and a later phase verifies it. Never fire-and-forget inside a task.

## Conventions

- Bun + TypeScript, `strict` with `noUncheckedIndexedAccess`.
- Bun's test runner: `bun test`. A change to `placement.ts` or `registry.ts`
  without a test is unfinished.
- Time is `number` (epoch ms). No `Date` in `contract.ts`.
- Comments explain *why*, and cite `DESIGN.md` decisions as `D<n>`.
- `bun run check` before calling anything done.

## hc facts (verified, do not re-derive)

Recorded in `DESIGN.md` → "Recon results" against hc 0.1.14. The short version,
because these break naive code:

- **One core dials the fleet.** The orchestrator drives its *local* `hc`; another
  machine is `--on <name>`, and its addresses are `mini/t7`. There is no SSH hop
  to the machine that runs the program, and no per-machine supervisor.
- **Exit codes are real.** `hc get --json` returns `state` (`live`/`finished`),
  `reason`, and `exit_code`. The old `$?`-in-a-marker-file trick is gone; do not
  bring it back.
- **argv is argv.** Arguments are passed through exactly, as separate argv
  entries. One string *is* a shell line. (The old adapter had to pre-quote a
  joined string; that problem does not exist here.)
- **`--no-parent` is required** for durable runs: without it a terminal started
  from inside another hc terminal dies with its parent.
- **`not_found` does not prove loss.** Check `hc machine list --json` first: a
  terminal on an `unreachable` machine is retryable, not `lost`
  (`HerdrCoreError.kind === "machine_not_connected"`, `retryable === true`).
- Errors are `{error:{kind,message,hint}}` on **stderr** with a varying exit
  code, so classify on `kind`, never on the code. `machine_unknown` and
  `needs_update` are **terminal**, not something to retry.
- `run` has **no `--env`**; `StartSpec.env` is applied as `env K=V …` (POSIX).
  The JSON-RPC `terminal.run` does take env, if a Windows target ever appears.
- The CLI works outside an hc terminal, so a systemd service can drive it. Pass
  `{ local: true }` to `createDevice()` when the target is the orchestrator's own
  machine: `exec` then runs locally and the supervisor starts terminals on its
  own core (no `--on`).

If you touch the adapter, the fake-transport tests in
`src/adapters/herdr-core.test.ts` are the spec; add a case for any new hc error
kind you classify, and for any new `reason` value that decides `exited` vs
`lost`.

## Do not

- Rename `contract.ts` fields without bumping `CONTRACT_VERSION`.
- Open the watchtower SQLite file from another process, even read-only, while
  the service is running — use the API.
- Add a dependency on hc in `src/registry.ts`, `src/placement.ts`, or any
  future task code.
- `hc rm` a terminal to "clean up" a stopped run: the screen is the evidence for
  why it ended. Kill, and leave it finished.
