-- The lens's state (watchtower-lens). Truth, not a cache.
--
-- The watchtower's database is a cache of hc: rows are reconciled from
-- `api snapshot` and may go stale or vanish with a machine. This database is
-- the opposite: a project exists because it was created here, and no snapshot,
-- restart, or unreachable device may delete it.
--
-- One writer only. The lens owns this file; the watchtower reads it over the
-- read API in contract.ts, never by opening the database.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Bumped together with CONTRACT_VERSION when a shape changes incompatibly.
-- v5: project ids are assigned (`INTEGER PRIMARY KEY AUTOINCREMENT`) instead of
--     derived from the name, so a project can be renamed without changing how
--     anything addresses it. The wire shape is unchanged (the id is still a
--     string), which is why CONTRACT_VERSION stays 4.
-- v6: `project_link` and `project_image` — the things a project's details page
--     carries besides its record. Two new tables and two additive fields on
--     ProjectView, so an older peer still reads every shape it knew; no
--     CONTRACT_VERSION bump.
-- v7: a project's spaces — one default, each with an optional note. Two columns
--     on `workspace`, additive on contract 4 for the same reason as v6, so no
--     CONTRACT_VERSION bump. The columns are added by `migrate()` in
--     registry.ts for files written before this version (a `CREATE TABLE IF NOT
--     EXISTS` cannot add one), and so is the single-default index.
-- v8: `project_link` and `project_image` became one table, `project_meta`, and
--     `project.notes` became rows in it too. They were the same kind of thing —
--     something a person adds to a project page, several of them, each removed
--     on its own — and three tables were three copies of the same ordering,
--     cascading and cap logic, with notes the one kind that could only be one.
--     The wire stays additive on contract 4 (`ProjectView.meta`, with `links`,
--     `images` and `Project.notes` derived from it for a peer that predates the
--     table), so no CONTRACT_VERSION bump. `migrate()` copies every old row and
--     the old note column into the new table, then drops the two tables and
--     empties the column; schema.sql no longer declares them, so a fresh file
--     begins with one table.
-- v9: `task.archived_at` — a card that has been in `done` for a day is taken off
--     the board by the lens itself (not by a gateway poll, because the lens is
--     the one writer and the sweep must not depend on a browser). It is a flag,
--     never a delete: the record stays, and the archive page can restore it.
--     Additive on contract 4 (`Task.archivedAt`), so no CONTRACT_VERSION bump;
--     the column is added by `migrate()` for a file written before this version.
-- v10: `task.usage_json` — what a card's run cost: the model, the tokens and the
--     money pi estimated. The numbers live in pi's session JSONL on the machine
--     that ran the agent, so they are not derivable later (a deleted checkout or
--     a retired host takes them with it); the gateway that can read that file
--     records them here, on the card, which is the record of the finished work.
--     Additive on contract 4 (`Task.usage`), so no CONTRACT_VERSION bump; the
--     column is added by `migrate()` for a file written before this version.
-- v11: `task.proposed_by` — a card an agent asked for records the session that
--     asked, so a person can go and read the reasoning. Nothing moves on its own;
--     the card lands in `backlog` and waits for a person. Additive on contract 4
--     (`Task.proposedBy`), so no CONTRACT_VERSION bump.
-- v12: `project_meta.group_id` and the `group` type — a screenshot is not always
--     alone. The images card is a list of *entries*: one note (and an optional
--     title) with one or more pictures under it, because three cropped views of
--     one screen are one thing to read. A `group` row holds the note and each
--     image names it in `group_id`; an image with none is the lone screenshot it
--     always was, which is what every image uploaded before this version is.
--     Additive on contract 4 (`ProjectMeta.groupId`), so no CONTRACT_VERSION
--     bump; the column is added by `migrate()` for a file written before this
--     version.
PRAGMA user_version = 12;

-- A machine we may place work on. Mirrors the watchtower's machine table by id,
-- but keeps its own copy: placement must not break when the gateway is down.
CREATE TABLE IF NOT EXISTS machine (
  id           TEXT PRIMARY KEY,
  label        TEXT NOT NULL,
  target       TEXT NOT NULL,
  tags         TEXT NOT NULL DEFAULT '[]',   -- JSON string[]
  supervisor   TEXT NOT NULL DEFAULT 'herdr-core',
  -- This machine's name in the hc core's machine list (`--on vps`), which the
  -- core qualified addresses with (`mini/t7`). Not the id, not the SSH target.
  -- Null means "the core's own machine".
  hc_machine   TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

-- Truth. `repo` is the upstream anchor; `anchor='workspace'` means the checkout
-- is the only copy and `repo` is NULL. Placement moves are rebuilds, not
-- migrations — a workspace-anchored project cannot be moved at all.
--
-- `id` is assigned here and never derived from `name`: the name is a label a
-- person edits (`PATCH /projects/<id> {name}`), and the id is what every card,
-- workspace, session and URL keys on. Deriving one from the other meant a
-- rename was a new project to everything that had written the old id down.
--
-- `legacy_id` is the id a row carried *before* that change (`p_etch`), kept for
-- one job: a consumer that already wrote the old id down (the gateway's session
-- and custodian rows) rewrites those references from it once. NULL for every
-- project created since, and nothing keys on it.
CREATE TABLE IF NOT EXISTS project (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  anchor          TEXT NOT NULL DEFAULT 'repo', -- 'repo' | 'workspace'
  repo            TEXT,                          -- "owner/name", NULL when anchor='workspace'
  default_branch  TEXT NOT NULL DEFAULT 'main',
  policy          TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
  needs           TEXT NOT NULL DEFAULT '[]', -- JSON string[]
  state           TEXT NOT NULL DEFAULT 'active',
  notes           TEXT,
  legacy_id       TEXT UNIQUE,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- Everything a project's details tab carries besides its record: a note, a link
-- or an image. One table, one row shape, a `type` column telling them apart,
-- because they *are* the same kind of thing — something a person adds to a
-- project page, several of them, each removed on its own — and because three
-- tables meant three copies of the same ordering, cascade and cap rule. Notes
-- were the one kind that could only be one (a column on `project`), which is
-- what made a project's notes read as a field while its links read as a list.
--
-- Truth like the project itself: the rows are the owner's, and every gateway
-- instance on this host reads the same ones. Which fields are used depends on
-- the type, and the registry is what enforces that (a CHECK constraint cannot
-- explain itself to the person who typed the URL):
--   note   label = an optional title, body = the markdown
--   link   label = what the link says, body = the absolute URL (http/https/mailto)
--   image  label = the file name, mime + bytes + data = the picture
--
-- The bytes are in this row on purpose: a file beside the database would be a
-- second thing to back up, a second thing to keep in step between hosts, and a
-- path a caller could walk out of. Reads never select `data` — the thumbnail is
-- its own GET (`/projects/<id>/meta/<metaId>/data`).
--
-- `position` orders a project's rows *within a type*; a new row is appended.
-- Nothing here bumps `project.updated_at`: a note about the project is not the
-- project being edited, which the rail reads as "when this was worked on".
CREATE TABLE IF NOT EXISTS project_meta (
  id         TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,   -- note | link | image | group
  label      TEXT,
  body       TEXT,
  -- Image only: the `group` row (an entry's note) this picture belongs to. NULL
  -- is a lone image, not an error — every picture uploaded before v12 is one.
  group_id   TEXT,
  mime       TEXT,            -- image/png | image/jpeg | image/webp | image/gif
  bytes      INTEGER,
  data       BLOB,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS project_meta_by_project ON project_meta(project_id, type, position, created_at);

-- One placement of one project on one machine — a *space*: a machine and the
-- folder the project lives in on it. A project may have several at once (dev on
-- vps, an iOS build on mini). `path` is the folder.
--
-- `is_default` marks the one space a session starts in (the compose form and a
-- card's start both read it). At most one row per project may carry it; the
-- partial unique index lives in `migrate()` rather than here, because a file
-- written before v7 has no column to index until the ALTER runs.
--
-- `note` is what the space is for, in the owner's words ("iOS build", "old tree,
-- read only"). Optional: a space without one is still a space, which is why this
-- is a nullable column and not a required field of the add form.
CREATE TABLE IF NOT EXISTS workspace (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  machine_id   TEXT NOT NULL,
  path         TEXT NOT NULL,
  branch       TEXT NOT NULL,
  revision     TEXT,
  state        TEXT NOT NULL DEFAULT 'provisioning',
  run_id       TEXT,
  note         TEXT,
  is_default   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS workspace_by_project ON workspace(project_id, state);
CREATE INDEX IF NOT EXISTS workspace_by_machine ON workspace(machine_id, state);

-- One supervised process. `coordinate` is the backend's handle, stored as JSON:
-- { supervisor, name, session?, workspace?, tab?, pane? }. It is never treated
-- as the run's identity — the id is.
CREATE TABLE IF NOT EXISTS run (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  machine_id   TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT 'starting',
  coordinate   TEXT NOT NULL,
  argv         TEXT NOT NULL DEFAULT '[]',
  cwd          TEXT NOT NULL,
  exit_code    INTEGER,
  started_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS run_by_workspace ON run(workspace_id);
CREATE INDEX IF NOT EXISTS run_live ON run(state) WHERE state IN ('starting', 'running');

-- A durable agent conversation, pinned to a workspace so it survives the
-- process that ran it. The transcript itself lives in pi-durable storage;
-- this row is the pointer plus the operator-facing metadata.
CREATE TABLE IF NOT EXISTS session (
  id           TEXT PRIMARY KEY,             -- pi-durable conversation id
  workspace_id TEXT REFERENCES workspace(id) ON DELETE SET NULL,
  machine_id   TEXT,
  title        TEXT,
  model        TEXT,
  state        TEXT NOT NULL DEFAULT 'idle',  -- idle | running | parked | failed
  started_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

-- Spend per conversation, read from pi-durable's pi.usage document. Kept here
-- so a spend cap can be enforced before a run starts, not discovered after.
CREATE TABLE IF NOT EXISTS spend (
  session_id   TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd     REAL NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);

-- Durable task phases, mirrored for inspection. pi-durable owns the real task
-- graph; this is the operator-facing history a UI reads without opening the
-- harness storage (one-writer rule).
CREATE TABLE IF NOT EXISTS task_event (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      TEXT NOT NULL,
  session_id   TEXT,
  kind         TEXT NOT NULL,                -- move | provision | start | verify
  phase        TEXT NOT NULL,
  outcome      TEXT,                         -- ok | failed | aborted | resumed
  detail       TEXT,
  at           INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS task_event_by_task ON task_event(task_id, at);

-- A card on a project's board.
--
-- The column is `state`; `blocked` is a *flag*, not a lane, because an agent
-- waiting on a person has to surface in the same queue as a failed run instead
-- of sitting quietly in a column nobody reads. `done` is set by a human: an
-- agent stops at `review` with a branch (or a note) and the evidence that it
-- worked, or the board slowly becomes fiction.
--
-- `brief` is what the agent is actually sent, so the card has to be
-- self-sufficient: scope, the executable way to prove it is done, and where to
-- push. `machine_id`/`cwd` are where the run was started, not a placement
-- policy — placement stays on the project (DESIGN.md D2).
CREATE TABLE IF NOT EXISTS task (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  brief          TEXT NOT NULL DEFAULT '',
  acceptance     TEXT,                       -- the command that proves it
  branch         TEXT,
  state          TEXT NOT NULL DEFAULT 'backlog',  -- backlog|ready|doing|review|done
  blocked_reason TEXT,
  machine_id     TEXT,
  cwd            TEXT,
  session_id     TEXT,                       -- pi session that worked it, if any
  -- The session that proposed the card (an agent wrote it, a person has not
  -- looked yet). Not `session_id`, which is the run: a proposal has no run.
  proposed_by    TEXT,
  pr_url         TEXT,
  position       INTEGER NOT NULL DEFAULT 0,
  -- Off the board. Set by the lens's own sweep once a card has sat in `done`
  -- for 24 hours, or by a person from the card; cleared by a restore. The card
  -- is still here — archiving hides it, it does not close it.
  archived_at    INTEGER,
  -- What the card's run cost, as `RunUsage` JSON, recorded by the gateway that
  -- could read the transcript. NULL while no run has been measured — which the
  -- UI shows as "not recorded", never as zero.
  usage_json     TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS task_by_project ON task(project_id, state, position);
