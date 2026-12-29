// Layer 1 — the SQLite cache.
//
// hc (herdr-core) owns existence; this database owns meaning (labels, notes, pins,
// history). Every row is a cache of something hc is authoritative for, so rows are
// never treated as truth. Rows for an unreachable machine stay visible and go stale
// via `last_seen`. The old herdr multiplexer (`~/.config/herdr/herdr.sock`) is not
// supported; a one-time migration NULLs legacy socket paths containing that prefix.
import { Database } from 'bun:sqlite';
import { DB_PATH, MACHINES, ensureRuntimeDirs, type MachineSeed } from './config';
// The one pure rule this file needs: which row order a move produces. The rule is
// in `queue.ts` (no cache, no core) so it can be tested without a database; this
// file is the only thing that *writes* it.
import { reorderLine } from './queue';

ensureRuntimeDirs();

export const db = new Database(DB_PATH, { create: true });

db.run('PRAGMA journal_mode = WAL');
db.run('PRAGMA foreign_keys = ON');

db.run(`
  CREATE TABLE IF NOT EXISTS machine (
    id                 TEXT PRIMARY KEY,
    label              TEXT NOT NULL,
    target             TEXT,
    session            TEXT,
    enabled            INTEGER NOT NULL DEFAULT 1,
    host_kind          TEXT NOT NULL,
    last_seen          INTEGER,
    server_version     TEXT,
    notes              TEXT
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS session (
    id            TEXT PRIMARY KEY,
    machine_id    TEXT NOT NULL,
    workspace_id  TEXT,
    tab_id        TEXT,
    pane_id       TEXT,
    agent_name    TEXT,
    session_path  TEXT UNIQUE,
    state         TEXT,
    state_seq     INTEGER,
    title         TEXT,
    error         TEXT,
    -- The watchtower project this session belongs to, and its name at creation
    -- time. Null is a direct (throwaway) session. The name is a snapshot so the
    -- list still reads when the store is down.
    project_id    TEXT,
    project_name  TEXT,
    created_at    INTEGER,
    last_seen     INTEGER
  )
`);


// A person's "start this card when that checkout is free". Unlike every other
// row above, this one is not a cache of hc at all: hc has no idea a card is
// waiting, and nothing in hc would move the card on when the directory frees up.
// It is meaning, like `session` — the gateway's own memory of an intent — and it
// is dropped the moment the card moves on (`prune` in queue.ts says when).
//
// `position` is the order *within one checkout's line* — the whole reason the
// queue is data and not the clock. It is 0-based inside `(machine_id, cwd)` and
// is only ever rewritten by a person moving a card (`reorderQueue`), so with
// nobody reordering, ordering by position is the order the requests arrived in.
// `requested_at` stays the tie-break (two rows can share a position: a re-target
// keeps the card's own, and an older row predates the column).
db.run(`
  CREATE TABLE IF NOT EXISTS queue (
    card_id      TEXT PRIMARY KEY,
    machine_id   TEXT NOT NULL,
    cwd          TEXT NOT NULL,
    requested_at INTEGER NOT NULL,
    position     INTEGER NOT NULL DEFAULT 0
  )
`);

// The cards an agent asked for, so asking twice is one card.
//
// Like `queue`, this is meaning this cache owns: the store does not know a
// sentence was proposed, and hc has never heard of a board. The row is the claim
// — `(session, message, index)` is the identity of "the third CARD line of that
// message" — and it is written *before* the card is created, so two board reads
// (or two ticks) cannot both create the same proposal. A creation that then fails
// deletes the claim, which is what makes a store outage a retry rather than a lost
// request.
//
// The identity used to be the *turn*, and that was the doubled-card bug: a turn
// lives on a terminal, the terminal is gone once the run settles, and a closed
// session's last message was then read again under `turn -1` — a claim nobody had
// made — so the same `CARD:` line became a second card (measured on prod: 30
// sessions, every one of them read twice, once live and once after it closed).
// `message` is pi's own id for the assistant message, and it does not move when
// the terminal goes away. `turn` is still recorded, as provenance only.
db.run(`
  CREATE TABLE IF NOT EXISTS proposal (
    session_id  TEXT NOT NULL,
    message     TEXT NOT NULL,
    idx         INTEGER NOT NULL,
    turn        INTEGER NOT NULL,
    card_id     TEXT,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (session_id, message, idx)
  )
`);

/**
 * Moves a proposal table keyed on the turn onto the message, once.
 *
 * The rows are the one thing here a person might want to keep: each is a card
 * already on the board, and `card_id` is the link back to it. So the old rows are
 * carried over rather than dropped, with their message written as `turn:<n>` — a
 * value no pi id can look like (pi's are hex), which is exactly what
 * `claimProposal` looks for when it guards the first board read after this deploy
 * against filing a session's last message a second time.
 */
function migrateProposalKey(): void {
  const columns = db.query<{ name: string; pk: number }, []>('PRAGMA table_info(proposal)').all();
  const key = columns
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name)
    .join(',');
  if (key === 'session_id,message,idx') return; // a fresh cache, or one already moved
  const names = new Set(columns.map((column) => column.name));
  db.transaction(() => {
    db.run(`
      CREATE TABLE proposal_message_key (
        session_id  TEXT NOT NULL,
        message     TEXT NOT NULL,
        idx         INTEGER NOT NULL,
        turn        INTEGER NOT NULL,
        card_id     TEXT,
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (session_id, message, idx)
      )
    `);
    // An old row never named its message; the turn is the best it can say.
    const message = names.has('message') ? `COALESCE(message, 'turn:' || turn)` : `'turn:' || turn`;
    db.run(`
      INSERT INTO proposal_message_key (session_id, message, idx, turn, card_id, created_at)
        SELECT session_id, ${message}, idx, turn, card_id, created_at FROM proposal
    `);
    db.run('DROP TABLE proposal');
    db.run('ALTER TABLE proposal_message_key RENAME TO proposal');
  })();
  console.log('[migrate] proposal claims are keyed on the message, not the turn');
}

migrateProposalKey();

// Every question the custodian has answered, so a person can read back what it
// said about this project last week.
//
// Like `queue`, this is not a cache of hc at all: the custodian is stateless and
// read-only, pi keeps no session for it (`--no-session`), and its answer exists
// nowhere else once the browser has thrown it away. This table is the gateway's
// own record of its own questions — the one place they can live, because the
// gateway is the only process that asks them.
//
// Rows are appended, never updated: an answer that was wrong when it was written
// is still the answer that was given. `asked_at` is the only ordering, and
// `prune` keeps the table from growing with every tap (a few hundred answers per
// project is a year of use).
db.run(`
  CREATE TABLE IF NOT EXISTS custodian_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    preset     TEXT NOT NULL,
    question   TEXT NOT NULL,
    answer     TEXT,
    error      TEXT,
    model      TEXT,
    machine    TEXT,
    ms         INTEGER,
    asked_at   INTEGER NOT NULL
  )
`);

db.run('CREATE INDEX IF NOT EXISTS custodian_log_project ON custodian_log (project_id, asked_at DESC)');

// A checkout this gateway cut out of a project's repo, so a card's run (or a
// session) works in its own directory instead of the project's one shared space.
//
// Like `queue`, `prompt` and `custodian_log`, this is not a cache of hc: git owns
// whether the directory exists, and hc owns the terminals inside it. The row is
// the gateway's own memory of a directory *it created* — which is what makes it
// removable, and what stops a second create from cutting the same branch twice.
// A worktree that git no longer lists is pruned from here on read (see
// `server/worktrees.ts`), never treated as truth.
db.run(`
  CREATE TABLE IF NOT EXISTS worktree (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL,
    machine_id  TEXT NOT NULL,
    repo_path   TEXT NOT NULL,
    path        TEXT NOT NULL,
    branch      TEXT NOT NULL,
    base_branch TEXT,
    title       TEXT,
    created_at  INTEGER NOT NULL
  )
`);

db.run('CREATE INDEX IF NOT EXISTS worktree_project ON worktree (project_id, created_at DESC)');

// An edited prompt — the words this gateway sends to pi.
//
// Like `queue` and `custodian_log`, this is not a cache of hc: nothing outside
// this process knows the app has prompts. The *defaults* are not here (they live
// in `server/prompts.ts`, so a new prompt needs no migration and a fresh install
// seeds nothing); a row exists only when a person changed one, and deleting it is
// what "reset to default" means. That is also why there is no `title` or
// `description` column: those are the catalog's, and a copy here would be a
// second place to rename a prompt.
db.run(`
  CREATE TABLE IF NOT EXISTS prompt (
    id         TEXT PRIMARY KEY,
    body       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )
`);

// Sessions that were logged out before their token expired.
//
// The token is self-contained, so ending a session means remembering its `jti`
// until `exp`: without this, "log out" would only clear the browser's copy and a
// token someone else had already captured would keep working for the rest of its
// 12 hours. Rows are worthless after `exp` and are pruned on every write —
// losing them (a cache reset) only means tokens logged out before it revive
// until they expire, which is the same window the cookie itself has.
db.run(`
  CREATE TABLE IF NOT EXISTS session_revoked (
    jti TEXT PRIMARY KEY,
    exp INTEGER NOT NULL
  )
`);

export interface MachineRow {
  id: string;
  label: string;
  target: string | null;
  session: string | null;
  enabled: number;
  host_kind: string;
  /** The machine's name in the hc core; null is the core's own machine. */
  hc_name: string | null;
  /**
   * This machine's id in the store (`vps`, `machine-a`), for project joins.
   *
   * The *column* keeps its old name: it is this cache's storage and the key
   * `/api/machines` returns, and both are left alone on purpose (the registry
   * seed and every code identifier say `store_id`; renaming the column would
   * rewrite a live database for a word). See `MachineSeed.store_id`.
   */
  watchtower_id: string | null;
  last_seen: number | null;
  server_version: string | null;
  notes: string | null;
}

/**
 * True when the gateway runs on that machine — the hc core's own machine, whose
 * terminals carry no `machine/` prefix.
 *
 * Everything that touches a filesystem locally (directory suggestions, file
 * reads, model listing, transcript fallbacks) branches on this. The signal is
 * the missing machine name.
 */
export function isLocalMachine(machine: Pick<MachineRow, 'hc_name' | 'host_kind'>): boolean {
  return machine.hc_name === null || machine.host_kind === 'local';
}

/**
 * Adds a column if an older database predates it. TINY on purpose: this cache
 * is disposable, so migrations are additive and never rewrite data.
 */
function ensureColumn(table: string, column: string, decl: string): void {
  const cols = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

ensureColumn('machine', 'hc_name', 'TEXT');
ensureColumn('machine', 'watchtower_id', 'TEXT');
ensureColumn('session', 'project_id', 'TEXT');
ensureColumn('session', 'project_name', 'TEXT');
/**
 * The worktree this session was created in, when it was created in one.
 *
 * Resolved from the cwd at create time (`findWorktreeByPath`), so a session
 * started by *any* client — the compose form, a bookmark, the API — is tagged
 * without the caller having to say so. `worktree_branch` is a snapshot for the
 * same reason `project_name` is: the worktree row is this gateway's and can be
 * removed with the change, and a list that lost its label with it would read as
 * a session that ran nowhere in particular.
 */
ensureColumn('session', 'worktree_id', 'TEXT');
ensureColumn('session', 'worktree_branch', 'TEXT');

/**
 * Where a worktree is being served, if anywhere.
 *
 * The app does not host it: a preview is a dev server or a built instance that a
 * person (or a host slot) started against this checkout, and the gateway's job is
 * to *know* the address — so the panel can link it, and the card's brief can hand
 * it to the agent as something to look at before claiming the done test passed.
 * Additive column: a worktree with no preview is the normal state for work that
 * has no server at all.
 */
ensureColumn('worktree', 'preview_url', 'TEXT');
/**
 * `pi` (the default) or `terminal`.
 *
 * A terminal session is a shell the app manages: no transcript, no model, no
 * tokens — but the same row, attach path, rename/close/kill and listing. It
 * exists because "open a shell on machine-a and leave it running" is a thing you do
 * from a phone, and it should not require an agent to be involved.
 */
ensureColumn('session', 'kind', "TEXT NOT NULL DEFAULT 'pi'");
ensureColumn('session', 'error', 'TEXT');
/**
 * Set once a transcript read has actually returned messages. It is what lets the
 * app tell "pi has not written the log yet" (normal for a brand-new session)
 * apart from "the log used to be there and is gone" — the two look identical on
 * disk, and treating the second as the first shows an empty panel instead of
 * telling the reader to open herdr.
 */
ensureColumn('session', 'messages_seen', 'INTEGER DEFAULT 0');
/**
 * What the run cost, as JSON, and when it was last read from the transcript.
 *
 * Kept on the row because the numbers are not derivable later: they live in
 * pi's JSONL on the machine that ran the agent, so a deleted checkout or a
 * retired host takes them with it (see `sessions/usage.ts`). `usage_turn` is
 * hc's turn counter for the read that produced these numbers — a turn's totals
 * are final, so matching it makes a board poll cost nothing while a new turn
 * means a new answer.
 */
ensureColumn('session', 'usage_json', 'TEXT');
ensureColumn('session', 'usage_at', 'INTEGER');
ensureColumn('session', 'usage_turn', 'INTEGER');

/**
 * Where a queued card stands in its checkout's line.
 *
 * Additive like the rest: a database written before the queue had an order gets
 * `0` on every row, so its lines stay in request order (`listQueue` breaks the
 * tie on `requested_at`), and the first reorder is what gives them real
 * positions. A `NOT NULL` default rather than a nullable column because every
 * row has a place in its line, including the ones that predate the question.
 */
ensureColumn('queue', 'position', 'INTEGER NOT NULL DEFAULT 0');

/**
 * Drops what the herdr multiplexer left in this database.
 *
 * `workspace` and `tab` were its hierarchy; hc has one unit, a terminal, so
 * nothing has written or read either table since the hc-only branch. The machine
 * columns `socket_path`/`remote_socket_path` held per-machine sockets, and
 * `protocol` the version negotiated over them; both are always null now. The
 * `event` log was an append-only record per pane event that nothing ever read.
 *
 * Guarded, and best-effort: an older SQLite (DROP COLUMN needs 3.35+) or a view
 * that references a column leaves it in place, which is harmless — the point is
 * that new databases never grow them and old ones lose the dead weight.
 */
function dropLegacySchema(): void {
  const drop = (sql: string, what: string) => {
    try {
      db.run(sql);
      console.log(`[migrate] removed ${what} (herdr multiplexer era)`);
    } catch (err) {
      console.error(`[migrate] could not remove ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  for (const table of ['workspace', 'tab', 'event']) {
    if (db.query<{ name: string }, [string]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) {
      drop(`DROP TABLE ${table}`, `table ${table}`);
    }
  }
  const columns = new Set(db.query<{ name: string }, []>('PRAGMA table_info(machine)').all().map((c) => c.name));
  for (const column of ['socket_path', 'remote_socket_path', 'protocol']) {
    if (columns.has(column)) drop(`ALTER TABLE machine DROP COLUMN ${column}`, `machine.${column}`);
  }
}

/**
 * Seed the cache from the machine registry — once per boot.
 *
 * This writes *only* what the operator declared (`MACHINES`, from
 * `$WATCHTOWER_MACHINES` / `machines.json`) or, when nothing was declared, the
 * one machine that is always true: the host this gateway runs on. There is no
 * default fleet to write, which is why a fresh cache on a stranger's box lists
 * themselves and the core's own machines (as `register me`) and nobody else.
 *
 * A machine the core dials that no registry names is registered from the
 * machines page (`registerMachine.ts`), and that write upserts one row through
 * `upsertMachineRow` — the same shape as a boot.
 */
export function seedMachines(): void {
  for (const machine of MACHINES) upsertMachineRow(machine);
  dropLegacySchema();
}

/**
 * One registry row, inserted or updated in place.
 *
 * Split out of `seedMachines` for the machines page: a machine the core dials
 * but no seed mentions is registered from there, and that write has to land in
 * the cache the same way a boot does — one row, the same columns, no restart.
 */
function writeMachineRow(machine: MachineSeed, keepBoardId: boolean): void {
  db.query(`
    INSERT INTO machine (id, label, target, host_kind, hc_name, watchtower_id, session, notes)
    VALUES ($id, $label, $target, $host_kind, $hc_name, $watchtower_id, $session, $notes)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      target = excluded.target,
      host_kind = excluded.host_kind,
      hc_name = excluded.hc_name,
      ${
        keepBoardId
          ? `-- A registry that carries no store id for a machine must not erase one this
      -- cache already recorded (an older machines.json, a hand edit): no value is
      -- not the same answer as "none".
      watchtower_id = COALESCE(excluded.watchtower_id, machine.watchtower_id),`
          : // An edit is different: a person who cleared the board id means the
            // column is empty, not that the old one stands.
            'watchtower_id = excluded.watchtower_id,'
      }
      notes = excluded.notes
  `).run({
    $id: machine.id,
    $label: machine.label,
    $target: machine.target,
    $host_kind: machine.host_kind,
    $hc_name: machine.hc ?? null,
    $watchtower_id: machine.store_id ?? null,
    $session: machine.session,
    $notes: machine.notes,
  });
}

export function upsertMachineRow(machine: MachineSeed): void {
  writeMachineRow(machine, true);
}

/**
 * A row the machines page edited, written whole and — unlike a boot — with the
 * board id exactly as the file now says it, including null.
 *
 * `upsertMachineRow` keeps a board id the cache already has when the incoming
 * row names none, because a boot must not erase what an older registry recorded.
 * An edit is the opposite instruction: "this machine is not on the board any
 * more" is a real answer, and the column has to follow it.
 */
export function replaceMachineRow(machine: MachineSeed): void {
  writeMachineRow(machine, false);
}

/**
 * Forget one row. The only caller is the rollback of a registration the store
 * then refused: the file is restored, so the cache row that came from it must
 * go too, or the page would keep a machine its registry no longer has.
 */
export function deleteMachineRow(id: string): void {
  db.run('DELETE FROM machine WHERE id = ?', [id]);
}

/** One custodian question and what came back. Latest first when read. */
export interface CustodianLogRow {
  id: number;
  project_id: string;
  /** `state` | `stale` | `next` | `free`. */
  preset: string;
  /** The exact question that was asked — the preset's, or the person's own. */
  question: string;
  /** Markdown, or null when the call failed. */
  answer: string | null;
  /** Why it failed, or null when it answered. */
  error: string | null;
  /** `provider/model` pi reported, when it reported one. */
  model: string | null;
  /** The hc machine it ran on; null is the core's own host. */
  machine: string | null;
  ms: number | null;
  /** Epoch ms. */
  asked_at: number;
}

/**
 * How many answers one project keeps.
 *
 * Enough that the history is a history and not a feed, small enough that the
 * table cannot become the biggest thing in the cache: an answer is capped at
 * 4 000 characters, so this is ~1 MB per project in the worst case and far less
 * in practice.
 */
export const CUSTODIAN_LOG_KEEP = 200;

/**
 * Records one question and its outcome, and drops this project's oldest beyond
 * `CUSTODIAN_LOG_KEEP`.
 *
 * Pruning happens on write because the only rows that matter are recent ones and
 * this is the one place rows are added — a timer would be a second thing to
 * reason about for no benefit.
 */
export function recordCustodianLog(row: {
  projectId: string;
  preset: string;
  question: string;
  answer: string | null;
  error: string | null;
  model: string | null;
  machine: string | null;
  ms: number | null;
  askedAt?: number;
}): number {
  const result = db.run(
    `INSERT INTO custodian_log (project_id, preset, question, answer, error, model, machine, ms, asked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.projectId,
      row.preset,
      row.question,
      row.answer,
      row.error,
      row.model,
      row.machine,
      row.ms,
      row.askedAt ?? Date.now(),
    ],
  );
  db.run(
    `DELETE FROM custodian_log
      WHERE project_id = ?
        AND id NOT IN (
          SELECT id FROM custodian_log WHERE project_id = ? ORDER BY asked_at DESC, id DESC LIMIT ?
        )`,
    [row.projectId, row.projectId, CUSTODIAN_LOG_KEEP],
  );
  return Number(result.lastInsertRowid);
}

/** One project's answers, newest first — the tab's order, decided here once. */
export function listCustodianLogs(projectId: string, limit = 50): CustodianLogRow[] {
  const capped = Math.max(1, Math.min(limit, CUSTODIAN_LOG_KEEP));
  return db
    .query<CustodianLogRow, [string, number]>(
      'SELECT * FROM custodian_log WHERE project_id = ? ORDER BY asked_at DESC, id DESC LIMIT ?',
    )
    .all(projectId, capped);
}

/**
 * Removes one recorded question, and only that one.
 *
 * The append-only rule above is about the gateway never rewriting an answer:
 * what was said is what was said. This is a person taking their own record off
 * their own page — a failed run nobody needs to read again, or a question asked
 * against the wrong project — which is a decision, not a correction.
 *
 * Scoped by `project_id` as well as `id`, so a page left open on one project
 * cannot delete a row another project owns. Answers whether a row went: an id
 * that is already gone is not an error to report as success.
 */
export function deleteCustodianLog(projectId: string, id: number): boolean {
  const result = db.run('DELETE FROM custodian_log WHERE id = ? AND project_id = ?', [id, projectId]);
  return result.changes > 0;
}

/** A checkout cut from a project's repo, as stored. */
export interface WorktreeRecord {
  id: string;
  project_id: string;
  /** The gateway's own machine id (`local`, `pop`), not the store's. */
  machine_id: string;
  /** The checkout it was cut from — a space of the project on that machine. */
  repo_path: string;
  /** The worktree itself. */
  path: string;
  /** Where it is served, when someone said so; see the column note. */
  preview_url: string | null;
  branch: string;
  base_branch: string | null;
  title: string | null;
  created_at: number;
}

/** This project's worktrees, newest first. */
export function listWorktreeRows(projectId: string): WorktreeRecord[] {
  return db
    .query<WorktreeRecord, [string]>('SELECT * FROM worktree WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId);
}

/** Every worktree this process recorded, for the prune that follows a removal. */
export function listAllWorktreeRows(): WorktreeRecord[] {
  return db.query<WorktreeRecord, []>('SELECT * FROM worktree ORDER BY created_at DESC').all();
}

export function getWorktreeRow(id: string): WorktreeRecord | null {
  return db.query<WorktreeRecord, [string]>('SELECT * FROM worktree WHERE id = ?').get(id);
}

/**
 * One worktree on one path — the uniqueness that matters.
 *
 * A branch can only be checked out once anyway (git refuses), so the pair is what
 * a retry would collide on: two rows for one directory would make removal
 * ambiguous about which record owns the bytes.
 */
export function findWorktreeByPath(machineId: string, path: string): WorktreeRecord | null {
  return db
    .query<WorktreeRecord, [string, string]>('SELECT * FROM worktree WHERE machine_id = ? AND path = ?')
    .get(machineId, path);
}

export function insertWorktree(row: WorktreeRecord): void {
  db.run(
    `INSERT INTO worktree
       (id, project_id, machine_id, repo_path, path, branch, base_branch, title, preview_url, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.project_id,
      row.machine_id,
      row.repo_path,
      row.path,
      row.branch,
      row.base_branch,
      row.title,
      row.preview_url,
      row.created_at,
    ],
  );
}

/** Sets (or clears) where a worktree is served. */
export function setWorktreePreview(id: string, url: string | null): number {
  return db.run('UPDATE worktree SET preview_url = ? WHERE id = ?', [url, id]).changes;
}

export function deleteWorktreeRow(id: string): void {
  db.run('DELETE FROM worktree WHERE id = ?', [id]);
}

/** One edited prompt, as stored: its id, its text, and when it was saved. */
export interface PromptRow {
  id: string;
  body: string;
  updated_at: number;
}

/** Every prompt this instance has edited. An absent id means "use the default". */
export function listPromptRows(): PromptRow[] {
  return db.query<PromptRow, []>('SELECT * FROM prompt ORDER BY id').all();
}

/** Writes one edit, replacing any earlier one. */
export function savePromptRow(id: string, body: string, now = Date.now()): void {
  db.run(
    `INSERT INTO prompt (id, body, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
    [id, body, now],
  );
}

/** Drops one edit. A row that is not there is not an error — that is the reset. */
export function deletePromptRow(id: string): void {
  db.run('DELETE FROM prompt WHERE id = ?', [id]);
}

/** A queued start, as stored: when it asked, and where it stands in the line. */
export interface QueueRecord {
  card_id: string;
  machine_id: string;
  cwd: string;
  requested_at: number;
  /** Its rank in `(machine_id, cwd)`, 0-based. A person's move rewrites these. */
  position: number;
}

/**
 * The queued starts, head first — this list order *is* the priority order.
 *
 * `position` first because it is the data a person edits, `requested_at` and then
 * `rowid` because two rows can share a position: an older row predates the
 * column (every one of them is 0), and a re-queue keeps the position it had, so
 * a card re-targeted into another line can land beside one that was already
 * there. With nobody reordering, every position in a line is 0 or ascending in
 * request order, so this collapses to the FIFO it used to be.
 */
export function listQueue(): QueueRecord[] {
  return db.query<QueueRecord, []>('SELECT * FROM queue ORDER BY position, requested_at, rowid').all();
}

/** One checkout's line, head first — the rows a reorder is allowed to touch. */
export function listQueueLine(machineId: string, cwd: string): QueueRecord[] {
  return db
    .query<QueueRecord, [string, string]>(
      'SELECT * FROM queue WHERE machine_id = ? AND cwd = ? ORDER BY position, requested_at, rowid',
    )
    .all(machineId, cwd);
}

/**
 * Queues one card for one checkout, or re-targets a request already there.
 *
 * `requested_at` is kept when the row exists: re-queueing the same card (a second
 * tap, or a new target after a holder was misread) must not send it to the back
 * of the line, because the person who queued first is still the person who
 * queued first. Only the target can change, and the stored time is what the
 * caller answers with so the pill and the table cannot disagree.
 *
 * `position` is kept for exactly the same reason, and it is the one place the two
 * differ: re-targeting a row whose holder was misread is a correction, not a new
 * request, so it must not silently demote the card to the back of the line it
 * moves into. The cost is that its position may coincide with a row already
 * there, which `listQueue` breaks by `requested_at` (see there).
 *
 * A *new* row appends: `max(position) + 1` within its own `(machine_id, cwd)`, so
 * a line nobody has reordered starts in request order. Another checkout's line
 * is not consulted, which is what keeps two checkouts independent.
 */
export function upsertQueue(row: { cardId: string; machineId: string; cwd: string }): number {
  const existing = db
    .query<{ requested_at: number }, [string]>('SELECT requested_at FROM queue WHERE card_id = ?')
    .get(row.cardId);
  if (existing) {
    db.run('UPDATE queue SET machine_id = ?, cwd = ? WHERE card_id = ?', [row.machineId, row.cwd, row.cardId]);
    return existing.requested_at;
  }
  const last = db
    .query<{ last: number | null }, [string, string]>(
      'SELECT MAX(position) AS last FROM queue WHERE machine_id = ? AND cwd = ?',
    )
    .get(row.machineId, row.cwd)?.last;
  const requestedAt = Date.now();
  db.run('INSERT INTO queue (card_id, machine_id, cwd, requested_at, position) VALUES (?, ?, ?, ?, ?)', [
    row.cardId,
    row.machineId,
    row.cwd,
    requestedAt,
    (last ?? -1) + 1,
  ]);
  return requestedAt;
}

/**
 * Moves one card to a rank inside its own checkout's line, in one transaction,
 * and answers the line that resulted.
 *
 * Three scopes, all deliberate:
 *
 *   - **one line**: only rows sharing `(machine_id, cwd)` are renumbered, because
 *     only they wait on the same checkout — a card queued for another machine or
 *     another directory is somebody else's queue and does not move;
 *   - **one transaction**: a half-written line would be a queue with two heads;
 *   - **one row**: a card with no row is `null`, which the route answers as 404.
 *     Nothing else is refused — whether the card may *start* is still
 *     `startTask`'s decision, re-read when the queue drains.
 *
 * `index` is the rank the card takes, 1-based (1 is the head) and clamped to the
 * line, which is the same shape the pill reads: `2nd of 3`.
 */
export function reorderQueue(cardId: string, index: number): { index: number; order: string[] } | null {
  const run = db.transaction((): { index: number; order: string[] } | null => {
    const row = db.query<QueueRecord, [string]>('SELECT * FROM queue WHERE card_id = ?').get(cardId);
    if (!row) return null;
    // The line as the rule wants it: the pure function knows a card id, the table
    // knows `card_id`, and this is the one place the two names meet.
    const line = listQueueLine(row.machine_id, row.cwd).map((entry) => ({ cardId: entry.card_id, entry }));
    const moved = reorderLine(line, cardId, index);
    const write = db.prepare('UPDATE queue SET position = ? WHERE card_id = ?');
    moved.forEach((entry, place) => write.run(place, entry.cardId));
    return { index: moved.findIndex((entry) => entry.cardId === cardId) + 1, order: moved.map((entry) => entry.cardId) };
  });
  return run();
}

/** Takes a card out of the queue. A row that is not there is not an error. */
export function deleteQueue(cardId: string): void {
  db.run('DELETE FROM queue WHERE card_id = ?', [cardId]);
}

/**
 * One proposal to claim: the session, the message it was written in, and which
 * line of that message. `turn` is recorded, not used as the identity — the
 * message id is (`proposalSourceOf` in `server/board.ts` says why).
 * `sessionClosed` says the read is a closed session's final message, which only
 * the migration guard below uses.
 */
export interface ProposalClaim {
  sessionId: string;
  message: string;
  idx: number;
  turn: number;
  sessionClosed?: boolean;
}

/**
 * Claim one proposal from a session's message — `true` when this caller won it.
 *
 * The insert *is* the lock: `(session, message, idx)` is primary, so a second
 * reader of the same transcript — a board read, the tick, the same read a minute
 * later once the session has closed — gets `false` and creates nothing. `card_id`
 * starts null (the card does not exist yet) and is filled in by
 * `confirmProposal` once the store has it.
 *
 * The one exception is the guard at the top, and it exists for exactly one boot: a
 * claim written before the message was the identity is filed under `turn:<n>` (see
 * `migrateProposalKey`), so the first read after this release cannot see that the
 * message it is holding already has its card. Two ways to match it, because the
 * old row never said which message it read:
 *   - the same turn — a running session's terminal is still there, so the read
 *     lands on the turn the old row wrote;
 *   - the same index on a closed session — its last message is final, so it can
 *     never propose anything new, and any new claim for it is the same message
 *     read once more under `turn -1`.
 * Two steps, in one transaction, because the claim is still a lock rather than a
 * lookup followed by a hope.
 */
export function claimProposal(row: ProposalClaim): boolean {
  return db.transaction(() => {
    const filedUnderTurn = db
      .query<{ one: number }, [string, number, number, number]>(`
        SELECT 1 AS one FROM proposal
         WHERE session_id = ? AND message LIKE 'turn:%' AND idx = ?
           AND (turn = ? OR ? = 1)
      `)
      .get(row.sessionId, row.idx, row.turn, row.sessionClosed ? 1 : 0);
    if (filedUnderTurn) return false;
    const result = db.run(
      `INSERT INTO proposal (session_id, message, idx, turn, card_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT DO NOTHING`,
      [row.sessionId, row.message, row.idx, row.turn, Date.now()],
    );
    return result.changes > 0;
  })();
}

/** Record which card a claimed proposal became. */
export function confirmProposal(row: ProposalClaim & { cardId: string }): void {
  db.run('UPDATE proposal SET card_id = ? WHERE session_id = ? AND message = ? AND idx = ?', [
    row.cardId,
    row.sessionId,
    row.message,
    row.idx,
  ]);
}

/** Give a claim back after a failed create, so the next board read retries it. */
export function releaseProposal(row: ProposalClaim): void {
  db.run('DELETE FROM proposal WHERE session_id = ? AND message = ? AND idx = ?', [
    row.sessionId,
    row.message,
    row.idx,
  ]);
}

/** How many cards a session's proposals became — the card sheet's provenance line. */
export function proposalsBy(
  sessionId: string,
): Array<{ turn: number; message: string; idx: number; cardId: string | null }> {
  return db
    .query<{ turn: number; message: string; idx: number; card_id: string | null }, [string]>(
      'SELECT turn, message, idx, card_id FROM proposal WHERE session_id = ? ORDER BY created_at DESC, idx ASC',
    )
    .all(sessionId)
    .map((row) => ({ turn: row.turn, message: row.message, idx: row.idx, cardId: row.card_id }));
}

/**
 * Rewrites the project id this cache wrote down for a project that has been
 * renumbered.
 *
 * The store used to derive a project's id from its name (`p_etch`) and now it
 * assigns one (`"7"`), because the name is a label a person edits. Every row
 * here that names a project — a session and a custodian question — was written
 * before that, so it names an id the store no longer has. `legacyId` on the
 * project read is the bridge, and this is the one place those references are
 * moved. It is a cache repair, not a migration of truth: the rows are ours, the
 * projects are the store's, and a row that cannot be matched is left alone
 * rather than guessed at (its `project_name` still labels it in the list).
 */
export function remapProjectId(from: string, to: string): number {
  if (!from || !to || from === to) return 0;
  let changed = 0;
  for (const table of ['session', 'custodian_log'] as const) {
    const result = db.run(`UPDATE ${table} SET project_id = ? WHERE project_id = ?`, [to, from]);
    changed += result.changes;
  }
  return changed;
}

/**
 * Keeps a session's `project_name` snapshot in step with a rename.
 *
 * The snapshot exists so a list still reads when the store is down; a rename is
 * the one moment it can become a word the project no longer has. Best effort by
 * design: the label is not truth, and the store's name wins on the next read.
 */
export function renameProjectSnapshot(projectId: string, name: string): number {
  const result = db.run('UPDATE session SET project_name = ? WHERE project_id = ?', [name, projectId]);
  return result.changes;
}

/**
 * Remembers that a session token was ended, so it stops being accepted.
 *
 * Pruning happens here rather than on a timer: the only rows that matter are the
 * live ones, and this is the one place they are added to.
 */
export function revokeSession(jti: string, exp: number, now = Date.now()): void {
  db.run('DELETE FROM session_revoked WHERE exp <= ?', [Math.floor(now / 1000)]);
  db.run('INSERT OR REPLACE INTO session_revoked (jti, exp) VALUES (?, ?)', [jti, exp]);
}

/** Whether this token's `jti` was ended by a logout. */
export function isSessionRevoked(jti: string): boolean {
  return db.query<{ jti: string }, [string]>('SELECT jti FROM session_revoked WHERE jti = ?').get(jti) !== null;
}

export function listMachines(): MachineRow[] {
  return db.query<MachineRow, []>('SELECT * FROM machine ORDER BY hc_name IS NOT NULL, label').all();
}

export function markMachineSeen(id: string, version: string | null): void {
  db.run('UPDATE machine SET last_seen = ?, server_version = ? WHERE id = ?', [Date.now(), version, id]);
}

export function machineCount(): number {
  return db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM machine').get()?.c ?? 0;
}

seedMachines();
