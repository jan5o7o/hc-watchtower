# HTTP API

Bind: `127.0.0.1:5281` by default (`WATCHTOWER_LENS_HOST`, `WATCHTOWER_LENS_PORT`).
**Loopback only.** The watchtower on the same host proxies to it; the browser never
reaches this port. No auth, because there is no network path to it.

Database: `WATCHTOWER_LENS_DB`, default `./data/watchtower.sqlite`.

All responses are `application/json; charset=utf-8`, `cache-control: no-store`.

## GET /health

```json
{
  "ok": true,
  "service": "watchtower-lens",
  "contract": 4,
  "projects": 3,
  "runs": 0,
  "uptimeMs": 12345
}
```

`ok: true` only when the database answered. The gateway uses this for its
`lens_unreachable` state (502 on the card and project routes).

## GET /machines

`Machine[]` (see `contract.ts`): every machine this board may place work on,
ordered by id.

```json
[
  {
    "id": "machine-b",
    "label": "machine-b (m4 air)",
    "target": "deploy@machine-b",
    "tags": [],
    "supervisor": "herdr-core",
    "hcMachine": "machine-b"
  }
]
```

## POST /machines

Adds a machine the fleet may place work on — the one row a machine needs before a
project's space, a card or a run can name it.

```json
{ "id":"machine-b", "label":"machine-b (m4 air)", "target":"deploy@machine-b", "hcMachine":"machine-b" }
```

Optional: `tags` (at most 20 strings of at most 32 characters, default `[]`),
`supervisor` (`herdr-core` by default, or `tmux`).

* `201` `{ "machine": …, "created": true }` — inserted.
* `200` `{ "machine": …, "created": false }` — the same *host* was already there
  (same `hcMachine` and `target`), and the existing row is answered as it stands.
  Idempotent on purpose: a form retried after a timeout is not asking for an
  error, and a label or a tag the board's own seeder set is not a different
  machine.
* `400` for `invalid_body`, `invalid_id` (1–64 characters of `a-z A-Z 0-9 _ -`,
  starting with a letter or a digit), `invalid_label`, `invalid_target` (the
  column is `NOT NULL`: send a target even when nothing on the caller's host uses
  ssh), `invalid_tags`, `invalid_hc_machine`, `invalid_supervisor`.
* `409` `machine_exists` — the id is present with a *different* host. A machine id
  is what `workspace.machine_id` and `task.machine_id` hold, so re-pointing one
  would move work that is already placed; the body carries the existing row and
  the caller registers the host under another id instead.

Who calls it: the watchtower gateway's machines page, when the hc core dials a
machine its own `machines.json` has no row for. Nothing here contacts a machine —
a row is a statement about where work *may* go, and whether the host answers is
the gateway's question.

## GET /projects

`ProjectFleetView[]` (see `contract.ts`): every project, its workspaces, their
runs, and the placement a policy currently allows.

```json
[
  {
    "id": "1",
    "name": "etch",
    "anchor": "repo",
    "repo": "jan5o7o/etch",
    "defaultBranch": "main",
    "policy": { "prefer": ["vps"], "require": [], "forbid": [] },
    "needs": [],
    "state": "active",
    "notes": null,
    "createdAt": 1761200000000,
    "updatedAt": 1761200000000,
    "workspaces": [
      {
        "id": "w_1",
        "projectId": "1",
        "machineId": "vps",
        "path": "/home/you/apps/etch",
        "branch": "main",
        "revision": "91e318c",
        "state": "live",
        "runId": null,
        "note": null,
        "isDefault": true,
        "createdAt": 1761200000000,
        "lastSeenAt": 1761200000000,
        "run": null
      }
    ],
    "placement": {
      "ranked": ["vps", "mini"],
      "rejected": [{ "machineId": "zflip", "reason": "machine does not declare \"xcode\"" }]
    }
  }
]
```

A project with no workspaces is normal: the registry exists before anything runs.
For a workspace-anchored project (`anchor: "workspace"`), `repo` is `null`.

**`id` is assigned, not derived.** The lens numbers projects
(`INTEGER PRIMARY KEY AUTOINCREMENT`, sent as a string) so a rename never changes
how anything addresses one — the URL, a card's `projectId`, the workspace rows and
every session keep pointing at the same project. Nothing may parse an id or
rebuild one from a name.

**`legacyId`** is present only on projects that existed before ids were assigned:
it is the id such a project carried then (`p_etch`). It exists so a consumer that
had written that id down (the gateway's own session and custodian rows) can move
its references once. Treat it as a migration crumb — never as an address.

## POST /projects

The project's own create. Two modes:

### Repo-anchored (default)
```json
{
  "name": "etch",
  "repo": "jan5o7o/etch",
  "defaultBranch": "main",
  "policy": { "prefer": ["vps"], "require": [], "forbid": [] },
  "needs": [],
  "notes": "optional"
}
```

### Workspace-anchored (no repo yet)
```json
{
  "name": "new-project",
  "machineId": "vps",
  "path": "~/projects/new-project"
}
```

When `repo` is absent or null, the project is created with `anchor: "workspace"`.
A workspace row is created at the same time. The machine defaults to the core's
own machine (the host), and the path defaults to `~/projects/<slug>`.

- `201` → the created `Project` (see `contract.ts`), with a `workspace` field
  when a workspace-anchored project was created. The `defaults` object is
  included when machineId/path were server-assigned.
- `400` → `{error, detail?}` where error is `invalid_name`, `invalid_repo`,
  `invalid_path`, `invalid_branch`, `unknown_machine`, or `invalid_body`.
- `409` → `{error: "name_taken"}`.

`name` is a label, so it may hold spaces and any other printable character; it is
trimmed, must be 1–64 characters, and must be unique. Only the id is an address.
- `405` → any verb other than GET/HEAD/POST/PATCH on `/projects`.

## PATCH /projects/<id>

Edit the project's own record: its name, its repo (or promote a
workspace-anchored project to a repo-anchored one), the default branch, notes,
policy, or `state: "active" | "archived"`. Only the fields present are written.

```json
{
  "name": "Neo-dev",
  "repo": "owner/name",
  "defaultBranch": "main",
  "state": "archived"
}
```

- `200` → the updated `Project` with `promoted: true` when the anchor changed.
- `400` → missing or invalid body, or `invalid_name`.
- `404` → project not found.
- `409` → `name_taken` (another project has it), already repo-anchored, invalid
  repo, or no workspace exists (the bootstrap session must have run first).

**A rename moves nothing.** The id is untouched, so the project's URL, its cards,
its workspaces and every session that belongs to it still resolve afterwards. A
refused rename changes nothing, and the gateway keeps a session's `project_name`
snapshot in step from this response.

## GET /projects/<id>/workspaces

A project's spaces, in creation order: `WorkspaceView[]` (see `contract.ts`), each
with its `run` (usually `null`). The same rows travel on `GET /projects`, so a page
reads them once.

```json
[{ "id":"w_290359c28927", "projectId":"9", "machineId":"vps",
   "path":"/home/you/projects/ndev-01", "branch":"", "revision":null,
   "state":"ready", "runId":null, "note":"the only copy", "isDefault":true,
   "createdAt":1794023655067, "lastSeenAt":1794023655067, "run":null }]
```

**One space is the default** (`isDefault: true`): the one a session starts in. The
gateway's compose form and a card's start both read it, and a partial unique index
in the database refuses a second flagged row in one project. `note` is free text
about that folder (at most 500 characters) and is optional. A reader that does not
find `isDefault` (an older lens) takes the newest space, which is what the default
meant before it was a choice.

## POST /projects/<id>/workspaces

Adds a related space. `body: { machineId, path, branch?, note?, isDefault? }`.

```json
{ "machineId":"machine-a", "path":"~/work/etch", "note":"the iOS tree" }
```

`201` with the space. `400` for `unknown_machine`, `invalid_path` (with the rule
that failed in `detail`), `note_too_long`, `invalid_body`; `404` when the project
is not there; `409` for `anchor_project` (a workspace-anchored project's checkout
is the only copy of its work, so it has exactly one space) or `too_many_spaces`
(twelve).

Path rules, shared with the anchor of a repo-less project (`validateSpacePath`):
absolute or `~/`, not under `/tmp`, `/var/tmp` or `/run`, no `/node_modules/` or
`/dist/` segment, and not equal to, inside, or containing any existing space
(both sides `~`-expanded). The folder is **recorded, not created**: a space is a
checkout the caller already has, and the lens never touches a machine.

## PATCH /projects/<id>/workspaces/<spaceId>

Changes what a space owns: `{ note?, isDefault? }`.

- `{ "note": "older clone, read only" }` — replaces the note; `""` or `null`
  clears it.
- `{ "isDefault": true }` — moves the default here, clearing it elsewhere.
  `false` is a `400`: the answer to "where does a session start" cannot be
  nothing; moving it is `true` on another space. A space's machine and path are
  not editable — that pair is its address, so a change is remove-and-add.

`200` with the space, `404` when it is gone, `400` for an empty patch.

## DELETE /projects/<id>/workspaces/<spaceId>

Removes a space (its `run` rows cascade). Removing the default promotes the oldest
remaining space, so a project with a folder still has somewhere to start.

```
200 { "deleted": "w_…" }
404 { "error": "not_found", "space": "w_…" }
409 { "error": "anchor_workspace", "space": "w_…", "detail": "this folder is the only copy …" }
```

The 409 is the anchor of a workspace-anchored project: promoting it to a repo is
what unlocks more spaces (and removing this one).

## GET /tasks[?project=<id>][&archived=…]

A project's board, one row per card. Without `?project=` every card on every
board is returned — that is what a "needs me" queue reads.

```json
[{ "id":"task_3c1ee75062fa", "projectId":"7", "title":"…",
   "brief":"scope", "acceptance":"bun test x", "branch":"task/x",
   "state":"ready", "blockedReason":null, "machineId":null, "cwd":null,
   "sessionId":null, "prUrl":null, "position":0,
   "createdAt":1794023655067, "updatedAt":1794023655067,
   "archivedAt":null }]
```

`state` is one of `backlog | ready | doing | review | done`. `blocked` is a
*flag* (`blockedReason`) rather than a column, so a card waiting on a person
surfaces where failed runs do instead of sitting in a lane nobody reads.

**The archive line.** A card that has been in `done` for 24 hours is archived by
the lens's own sweep (one minute after boot, then every minute; the cutoff is
`updated_at`, so a card touched or restored gets its full day again). Archiving
stamps `archivedAt` and nothing else: the brief, the done test and the session id
stay. `?archived=1` (or `true`) returns only archived cards, newest archived
first; `?archived=all` returns both; the default is the board — archived cards
excluded. `archivedAt` is additive on contract 4, so a reader that predates it
can still read every shape it knew.

## POST /tasks

```json
{ "projectId":"7", "title":"fix the redirect",
  "brief":"only src/auth/*; no subagents", "acceptance":"bun test src/auth",
  "branch":"task/redirect", "state":"ready",
  "proposedBy":"5c1e7a90-6b2d-4f31-8a7c-2d9e4b6f1a03" }
```

`201` with the card. `400` for a missing `projectId`/`title`, an unknown `state`,
or a `proposedBy` that is not a session id (`invalid_proposed_by`); `404` when the
project does not exist — a card that belongs to nothing would be invisible on
every board while still being real.

`proposedBy` is optional and is **not** `sessionId`: it records the session that
*asked* for the card (an agent's proposal, see the gateway's
`docs/agent-proposals.md`), while `sessionId` is the run that worked it. A card a
person made has neither.

## PATCH /tasks/<id>

Moves or edits one card. Only the fields present are written, so a move cannot
silently clear a brief.

```json
{ "state":"doing", "sessionId":"b723c967-…", "machineId":"local", "cwd":"/home/you/projects" }
```

`200` with the card, `404` when it is gone, `400` for an unknown state or a
non-boolean `archived`.

`{ "archived": true }` takes a card off the board and `{ "archived": false }`
puts it back; a restore is also a touch, so the sweep gives it another day. A
card moved out of `done` loses the flag on the same write — an archived row in
`ready` would be a card no lane shows.

**Who moves what.** The gateway sets `doing` when it starts a run and records
the session; a *person* moves `doing → review → done`. An agent never moves its
own card to `done` — otherwise the board slowly becomes fiction.

## DELETE /tasks/<id>

Removes a card. No body.

```
200 { "deleted": "task_a62012584a39" }
404 { "error": "not_found", "task": "…" }          // already gone, or never was
409 { "error": "task_active", "task": "…", "detail": "this card is in `doing` …" }
```

The 409 is the one rule: `doing` means a run is working the card, so moving it out
(or closing its session) comes first — deleting it would leave an agent with
nothing pointing at its work. The card's `task_event` rows are removed with it
(that table has no foreign key to `task`). A card that is not in `doing` can be
deleted from any lane, and a second DELETE answers 404.

## GET /runs

`RunView[]` — flat, newest started first.

## Errors

| Status | Body | When |
|---|---|---|
| 404 | `{"error":"not_found","path":"/nope"}` | unknown path |
| 405 | `{"error":"method_not_allowed","method":"POST","path":"/projects"}` | known path, wrong verb (`/machines` serves `GET, HEAD, POST`) |
| 500 | `{"error":"internal","detail":"…"}` | unexpected throw; the process keeps running |

A 500 must never be a returned stack trace: the gateway shows `detail` verbatim.

## Shape of the code

```
src/main.ts     startServer(): reads env, opens Registry, Bun.serve, logs the URL
src/server.ts   createApi(registry, opts): (req: Request) => Promise<Response>
src/server.test.ts  tests createApi against a :memory: Registry
```

`createApi` must be pure with respect to the process: no env reads, no
`socket`, no timers. `startServer` is the only place that touches env and the
listener. That split is what makes the tests run without a port.