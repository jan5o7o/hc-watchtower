# the lens (watchtower-lens)

Durable orchestration for a fleet of machines: **where does this project run,
what is running right now, and what happens to that work when I close the
laptop?**

Runs on the gateway's host as the board service, installed once per host by
[`deploy/lens/`](../../deploy/lens). It pairs with the watchtower
([`apps/watchtower`](../watchtower) — the Bun gateway and fleet UI), which stays
the browser of machines and live pi sessions, while this app is the layer that
knows about *projects*.

```
        foldable / laptop
               │  HTTPS
               ▼
        the watchtower  (gateway + UI, Bun, your own host)
               │  read API: projects → workspaces → runs
               ▼
      the lens  (watchtower-lens, same host, :5281)
        ├── registry        truth: project, workspace, run, spend   (SQLite, one writer)
        ├── device layer    exec over SSH + a pluggable supervisor
        └── orchestrator    pi-durable tasks: plan → drain → push → provision → start → verify → cutover
               │  hc run --on …   /   ssh
               ▼
     host ── machine-a ── machine-b ── machine-c
```

## Status

Scaffold plus a working herdr-core adapter. Shapes, rules, and the supervisor
round-trip; **no orchestrator tasks** (the HTTP read surface is in).

- `contract.ts` — the wire seam with the watchtower. Vendored on both sides.
- `schema.sql` — projects, placements, runs, sessions, spend, task events.
- `src/registry.ts` — the only writer; read views for the gateway.
- `src/placement.ts` — deterministic, explainable policy ranking.
- `src/device.ts` — exec (SSH, or local on this machine) + the supervisor
  contract; transport failures are classified so a sleeping laptop is not
  mistaken for a broken move.
- `src/adapters/tmux.ts` — working fallback supervisor.
- `src/adapters/herdr-core.ts` — preferred supervisor, verified against a live
  `hc` 0.1.14 core: `run --bg --no-parent` → `get` (real `exit_code` and
  `reason`) → `read` → `kill`. One core dials the fleet (`--on mini`, address
  `mini/t7`), so a run is not an SSH hop. See `DESIGN.md` → "Recon results" for
  the twelve facts it depends on, and D9 for why `not_found` is not proof of
  loss.

Read [`DESIGN.md`](./DESIGN.md) for the decisions (D1–D9), the degraded-mode
table, and the open questions.

## Commands

```sh
bun install
bun run check      # typecheck + tests
bun test           # placement, registry, adapters, HTTP

hc machine ls      # which machines the core can reach; a target needs `hc machine add`
hc ls              # live terminals, ours carry a `watchtower-lens=<run>` label
```

## The rules that matter

1. **Truth is not a cache.** The watchtower's DB is a cache of herdr-core and
   says so. A project cannot live there.
2. **One writer per database.** The gateway reads over the API, never by opening
   the file.
3. **No hc dependency in the logic.** `Device` has `exec` and a pluggable
   `supervisor`; durability never branches on an hc address.
4. **Every project has a repo**, so a move is a rebuild, and devices are cattle.
5. **A move is durable phases**, and replay is not idempotence: check-then-act,
   and store handles, not pids.

## Next

1. The write surface: `POST /runs` and `POST /workspaces` behind `contract.ts`.
   The read surface (`/health`, `/projects`, `/runs`) has shipped; starting work
   is still the durable move task's job, not a route handler's.
2. Land pi-durable: registry becomes the state a task reads and writes, and the
   move becomes the first real task.
3. Subscribe to `hc events.subscribe` per machine instead of polling `get` per
   run, once the fleet view wants live run state.
