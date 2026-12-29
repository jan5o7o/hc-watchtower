# the store — `packages/store` (`@watchtower/store`)

Durable board over a fleet of machines: **which projects exist, which spaces
they have, which cards are in flight, and what each run cost** — the truth layer
behind the watchtower gateway. It is the module once called *the lens*
(`apps/watchtower-lens`); in 0.1.1 it moved to `packages/store` and became
something the gateway imports.

```
   watchtower gateway  (apps/watchtower, Bun, one process)
        └── store  in this process by default  (createStore → the store's fetch handler)
             └── SQLite: projects · spaces · cards · runs · spend

   or, on a host that shares one board across several gateways:
   watchtower  ──HTTP──►  the store on :5281  (src/main.ts, one service)
```

## Two shapes, one implementation

- **Embedded (default).** `src/api.ts` exports `createStore({ dbPath })` → `{ handler, close, dbPath }`:
  the same `fetch` handler the standalone server passes to `Bun.serve`. No port,
  no token, no second unit. The gateway loads it at boot and calls it in-process.
  The database lives under the gateway's `WATCHTOWER_DATA` (`store.sqlite`, or
  `WATCHTOWER_STORE_DB` when set).
- **Standalone (opt-in).** `src/main.ts` binds `127.0.0.1:5281` (env:
  `WATCHTOWER_STORE_HOST`, `WATCHTOWER_STORE_PORT`, `WATCHTOWER_STORE_DB`,
  `WATCHTOWER_STORE_TOKEN`; a non-loopback host demands a token). Used with
  `WATCHTOWER_STORE=standalone` on the gateway(s) when several instances there
  share one board: `deploy/systemd/hc-watchtower-store.service`,
  `deploy/store/install.sh`.

Old names are read as aliases with a warning so a pre-0.1.1 host is not started
empty: `WATCHTOWER_LENS_DB` for the database and `lens_id` in `machines.json` for
`store_id`.

## Layout

- `contract.ts` — the wire contract the gateway is written against (version 4).
- `schema.sql` — projects, spaces, cards, runs, spend, notes (SQLite schema).
- `src/registry.ts` — the only writer of the database; read views for the gateway.
- `src/placement.ts` — deterministic, explainable machine ranking.
- `src/server.ts` — `createApi()`: the routes, without the listener (pure, testable).
- `src/api.ts` — `createStore()`: the in-process handler the gateway embeds.
- `src/main.ts` — the standalone entry: env, listener, data dir.
- `docs/http-api.md` — the HTTP read surface; `DESIGN.md` — the decisions.

Removed in 0.1.1: the device layer and supervisors (`device.ts`,
`src/adapters/herdr-core.ts`, `tmux.ts`) — imported by nothing, and the reason
the module once read like an orchestrator. It starts no process and calls no `hc`.

## Commands

```sh
bun install
bun run check      # typecheck + tests (server tests + store tests)
bun test           # registry, placement, HTTP, migrations, archive
bun run start      # standalone store on 127.0.0.1:5281 (opt-in shape only)

hc machine ls      # which machines the core can reach; a target needs `hc machine add`
```

## The rules that matter

1. **Truth is not a cache.** The gateway's own `watchtower.sqlite` is a cache of
   herdr-core and says so. Projects, spaces, cards and runs live in the store's
   database only.
2. **One writer per database.** Embedded, the gateway's process is the writer; in
   standalone mode every gateway reads over HTTP and never opens the file.
3. **One board per gateway by default.** Two writers on one SQLite file is two
   archive sweeps and bugs that look like corruption; an embedded gateway refuses
   to boot when something already answers on `:5281` (unless
   `WATCHTOWER_STORE=standalone` or `WATCHTOWER_STORE_OWN=1`).
