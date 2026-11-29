# Changelog

Every release, newest first. This project is pre-1.0: the contract number in
`/api/health` is the compatibility promise, not the version.

Tags are `vX.Y.Z` on `main`, cut from a merge commit, with the release asset built
by `scripts/release.sh --build` on a Linux host (the swap uses `renameat2`). `dev`
is where changes land first; `main` is only ever updated by a promote PR.

## 0.1.1

### The board runs in the gateway's process

One process by default. The gateway loads the store's `fetch` handler at boot and
calls it, so the board costs no port and no second unit. Same routes, same JSON,
same errors — it is one implementation with the socket taken out, not a second one.

- `WATCHTOWER_STORE=standalone` puts the split back, for a host where several
  gateways (prod, stage, an evaluation build) share one board. Any existing install
  that runs the store service keeps working, and `install.sh` writes
  `WATCHTOWER_STORE=standalone` when it finds one, so a host never comes up on an
  empty board.
- An embedded gateway **refuses to boot** if something already answers on `:5281`:
  two writers on one SQLite file is two archive sweeps and bugs that look like
  corruption.
- The release carries `store/` and a `tsconfig.json` with the one path map the
  import needs.

### The lens is the store

`apps/watchtower-lens` → `packages/store`, package `@watchtower/store`,
`lens.sqlite` → `store.sqlite`, and every variable keeps the `WATCHTOWER_` prefix:
`WATCHTOWER_STORE_DB`, `_URL`, `_TOKEN`, `_HOST`, `_PORT`. A metaphor was the only
non-literal name in the tree, and the module is a thing the gateway imports now, so
it moved from `apps/` to `packages/`.

- Reads `lens_id` in `machines.json` and `WATCHTOWER_LENS_DB` as aliases, with a
  warning, so an existing host is not silently unplaced or started empty.
- **Deleted 1078 lines of dead code**: `device.ts` and `src/adapters/{herdr-core,tmux}`
  were imported by nothing. That residue is why the module looked like an
  orchestrator; it starts no process and calls no `hc`.

### `/api/health` reads its version

It was a literal, making five places to bump and one to forget. It now reads the
`package.json` beside `server/`, which exists in both the repo and a release.

## 0.1.0

The first release: the gateway (Bun, the API and the SPA), the board (projects,
spaces, cards, runs) in its own process, the fleet view over `herdr-core`, pi
sessions, the installer and the doctor.
