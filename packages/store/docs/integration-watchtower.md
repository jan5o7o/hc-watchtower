# Integration: the watchtower → the lens

The watchtower stays the UI and the cache of hc. It gains exactly one upstream
and one section. Nothing about the Machines view changes.

## Server (apps/watchtower/server/main.ts)

Add one route, next to `/api/fleet` and `/api/machines`:

```
GET /api/projects  →  proxy to  ${WATCHTOWER_LENS_URL ?? "http://127.0.0.1:5281"}/projects
```

- 3 s timeout (`AbortSignal.timeout`).
- Success: pass the JSON body through unchanged, status 200.
- Failure/timeout: `502 {"error":"lens_unreachable","detail":"<reason>"}`.
- Never cache. Never write. Never import the lens's source.

The proxy runs inside the existing auth check, so a loopback call from the
gateway needs no password and a browser call needs the password it already uses.

## Client (apps/watchtower/src)

- `src/views/ProjectsView.tsx` — new lazy-loaded view.
- `src/App.tsx` — add `{ id: 'projects', label: 'Projects', icon: … }` to
  `SECTIONS`, a `lazy(() => import('./views/ProjectsView'))`, and the render
  branch next to Fleet/Sessions/Gateway.
- Data via `@tanstack/react-query` with `queryKey: ['projects']`, matching
  `useFleet`. `retry: false` so an unreachable watchtower shows the error card
  immediately instead of after three attempts.

### What it shows (jev: list + detail, mirroring the Sessions rows)

Rows, one per project, mirroring the session row rhythm: name, repo chip,
placement machine chips, and a status dot.

Clicking a row expands it in place (no navigation) to:

- **Workspaces**: machine, branch, `state`, and the run's state/argv/exit code
  when there is one. When there are none, say so plainly — "no workspace yet" is
  the normal state until the move task exists.
- **Placement**: ranked machines, and each rejected machine with its reason
  sentence from the API. Rejections are the interesting half: they explain why
  an iOS project cannot go to a Linux server.

### When the lens is down

One error card inside the Projects section: "the lens is not running on this
host", the `detail` from the 502, and a **Retry** button. The section stays in the
nav. The Machines view must be byte-for-byte unchanged in behaviour.

### Mobile

One-handed: the row is the tap target (min 44 px), expansion is in place, no new
drawer, no horizontal scroll. `sm:` breakpoints follow the existing components.

## Non-goals (do not build)

- No new table in the watchtower's cache. Project truth stays in the lens.
- No start/stop buttons: `start`/`stop` on a workspace is the durable move task,
  which does not exist yet.
- No polling loop. `refetchInterval: 30_000` at most, plus the Retry button.
