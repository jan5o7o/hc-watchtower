# Changelog

Every release, newest first. This project is pre-1.0: the contract number in
`/api/health` is the compatibility promise, not the version.

Tags are `vX.Y.Z` on `main`, cut from a merge commit, with the release asset built
by `scripts/release.sh --build` on a Linux host (the swap uses `renameat2`). `dev`
is where changes land first; `main` is only ever updated by a promote PR.

## 0.1.2

### Proposal claims keyed on the message

The same `CARD:` line could become a second card once a session closed: a turn
lives on a terminal, the terminal is gone at settlement, and the session's last
message was read again under `turn -1` as a fresh claim (measured on prod: every
settled session read twice). Claims are now keyed on `(session, message, idx)` —
pi's own id for the assistant message, with `~` marking ids the parser had to
invent and an FNV-1a text digest as their stable fallback. `migrateProposalKey`
carries old turn-keyed rows over as `turn:<n>`; the first read after the move
matches them by turn (open) or by line index (closed), so no card is doubled by
the deploy.

### Board reads run together, bounded

The board's independent remote reads — settled lookups (`hc get`), transcript
reads, proposal reads and usage mirroring — were sequential, making a cold
all-project board cost the sum of every ssh round trip. They now run 8 in
flight.

### Docs: the store, one service

The READMEs now match 0.1.1's single-process default: the lens is the store
(`@watchtower/store`, embedded in the gateway), and only a host sharing one
board runs the standalone store service on `:5281`.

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

### `/api/health` says which build, and the shell draws it

`version` cannot tell two builds of `0.1.1` apart. Health now carries `build`
(`commit` from `.release-id`, `releasedAt`), `store` (`mode` and `port`), and, on a
direct request only, `db.path` — so "which instance am I looking at" is answerable
from the route rather than from the process list. The header draws the short commit
next to the instance badge, with the full id and release time in the tooltip, and
draws nothing when `build` is null, which is what a plain checkout reports.

### `WATCHTOWER_STORE_OWN=1`, for a deliberate second board

The embedded-board guard refuses to boot when anything already answers on `:5281`,
because two writers on one SQLite file is corruption shaped like a bug. It fired on
hosts that legitimately run a second instance beside the shared store, where the port
cannot tell a mistake from an intention. `WATCHTOWER_STORE_OWN=1` is that
acknowledgement: the accident the guard exists for does not set it.

## 0.1.0

The first release: the gateway (Bun, the API and the SPA), the board (projects,
spaces, cards, runs) in its own process, the fleet view over `herdr-core`, pi
sessions, the installer and the doctor.
