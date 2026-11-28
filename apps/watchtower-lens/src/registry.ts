import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  Task,
  TaskInput,
  TaskPatch,
  TaskState,
  EpochMs,
  Machine,
  MachineId,
  PlacementView,
  Project,
  ProjectFleetView,
  ProjectId,
  ProjectImage,
  ProjectLink,
  ProjectMeta,
  ProjectMetaInput,
  ProjectMetaPatch,
  ProjectMetaType,
  ProjectPatch,
  ProjectView,
  Run,
  RunId,
  RunState,
  RunView,
  Workspace,
  WorkspaceId,
  WorkspaceState,
  WorkspaceView,
} from "../contract";
import { describeRejection, rankPlacement, type Placement } from "./placement";

/** Validation regex: repo slug must be owner/name. */
export const REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// -- the project page's own limits ------------------------------------------
//
// Bounded because these are the only things on a project page a person can add
// without limit: a hundred links is a page nobody reads, and an image is bytes
// in the database that has one file to back up. The caps are the honest answer
// to "how much of this is a project", and each is refused with the reason.
//
// They are *per type*, because a note and an image are not the same size of
// thing: twenty-four screenshots is a lot, twenty-four notes is a project's
// history, and one shared cap would refuse the cheap kind for the expensive
// one's reason.
export const MAX_META_LABEL = 120;
export const MAX_LINK_URL = 2000;
export const MAX_LINKS_PER_PROJECT = 50;
export const MAX_NOTES_PER_PROJECT = 200;
export const MAX_NOTE_BODY = 20_000;
export const MAX_IMAGES_PER_PROJECT = 24;
/**
 * One entry's note: the description above a group of pictures. Smaller than a
 * note's body because it is a caption for pictures that carry the argument, not
 * the page's prose — a paragraph or two, and the screenshots say the rest.
 */
export const MAX_GROUP_NOTE = 2000;
export const MAX_GROUPS_PER_PROJECT = 24;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const PROJECT_META_TYPES: ProjectMetaType[] = ["note", "link", "image", "group"];

/** The cap and the words for it, per type: one rule, one refusal per row kind. */
const META_CAP: Record<ProjectMetaType, number> = {
  note: MAX_NOTES_PER_PROJECT,
  link: MAX_LINKS_PER_PROJECT,
  image: MAX_IMAGES_PER_PROJECT,
  // One per entry, and every entry needs a picture, so this is a backstop for a
  // caller that creates a group and never uploads into it rather than a second
  // cap a person can reach by adding images.
  group: MAX_GROUPS_PER_PROJECT,
};

// A project's spaces are its checkouts — one per machine and folder — so the cap
// is about a fleet, not a page: twelve is more places than anyone has work in.
// The note is one sentence about the folder, which is the thing a person keeps
// forgetting between machines.
export const MAX_SPACES_PER_PROJECT = 12;
export const MAX_SPACE_NOTE = 500;

/**
 * Validate a folder a project may live in on a machine.
 *
 * One rule for both kinds of space — the anchor of a repo-less project and any
 * related one — because the failure they prevent is the same: a path that is
 * scratch (lost on reboot), a build output (rewritten by a clone), or the same
 * folder named twice, which is two answers to "where is this project".
 *
 * Rules:
 * - Must be absolute (starts with /) or start with ~/
 * - REFUSE anything under /tmp, /var/tmp, /run
 * - REFUSE a path containing /node_modules/ or /dist/ (as segments)
 * - REFUSE a path equal to, inside, or containing any existing workspace path
 *
 * Whether the directory exists, and whether it is empty, is the gateway's
 * question at anchor creation: it is the process that can ask a remote machine.
 * A related space is only recorded here — it is a checkout the caller already
 * has, and the lens does not touch the fleet.
 *
 * Returns null on success or an error string on refusal.
 */
export function validateSpacePath(path: string, allWorkspacePaths: string[]): string | null {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/') && !trimmed.startsWith('~/')) {
    return 'path must be absolute (start with /) or start with ~/';
  }

  // Check forbidden prefixes
  for (const prefix of FORBIDDEN_PATH_PREFIXES) {
    // Match at start: /tmp, ~/tmp are checked — a path like /home/user/tmp is fine
    if (trimmed === prefix || trimmed.startsWith(prefix + '/')) {
      return `path under ${prefix} is not allowed`;
    }
  }

  // The path may start with ~/ — the expansion is done by the caller; we check
  // the segments after the leading ~/ as if they were absolute.
  const effective = trimmed.startsWith('~/') ? '/' + trimmed.slice(2) : trimmed;

  // Check forbidden segments
  for (const segment of FORBIDDEN_PATH_SEGMENTS) {
    if (effective.includes(segment)) {
      return `path must not contain ${segment.replace(/^\/+|\/+$/g, '')} as a segment`;
    }
  }

  // Simulate ~ expansion for overlap detection: assume $HOME = something. Both
  // sides are expanded — a space may have been recorded as `~/projects/x` and
  // the next one typed as `/home/<user>/projects/x` (or the other way round),
  // and comparing a literal `~` against a path is how two names for one folder
  // both got recorded. The lens's own HOME stands in for the machine's, which is
  // exact on the host the lens runs on and still a meaningful comparison between
  // two `~/…` paths elsewhere.
  const home = process.env.HOME ?? '/home/user';
  const expand = (value: string) => (value.startsWith('~/') ? home + value.slice(1) : value).replace(/\/+$/, '');
  const normalised = expand(trimmed);

  // Check against existing workspace paths (also normalised)
  for (const existing of allWorkspacePaths) {
    const normExisting = expand(existing);
    if (normalised === normExisting) {
      return `path is already a workspace: ${existing}`;
    }
    // Check if one is inside the other
    if (normalised.startsWith(normExisting + '/')) {
      return `path is inside existing workspace: ${existing}`;
    }
    if (normExisting.startsWith(normalised + '/')) {
      return `existing workspace ${existing} is inside this path — refused`;
    }
  }

  return null; // valid
}

const FORBIDDEN_PATH_SEGMENTS = ['/node_modules/', '/dist/'];
const FORBIDDEN_PATH_PREFIXES = ['/tmp', '/var/tmp', '/run'];

/**
 * One URL, normalised, or null when it is not one we will render as a link.
 *
 * A person pastes `github.com/x/y` far more often than they type a scheme, so a
 * missing one becomes https. Everything else is refused rather than cleaned: a
 * `javascript:` URL on a project page is a script somebody else wrote, and a
 * `file:` URL is a path on whichever machine the reader happens to use.
 */
export function normaliseLinkUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > MAX_LINK_URL) return null;
  // Control characters only: a space survives parsing (it becomes %20) and a
  // pasted URL with one is a typo, not an attack.
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "mailto:") {
    return null;
  }
  if (parsed.protocol !== "mailto:" && !parsed.hostname) return null;
  return parsed.href;
}

/**
 * A project name is a label, not an address, so it may be any short printable
 * string — spaces included. It is still bounded and single-line, because it is
 * drawn in a header, a rail row and a session's `project_name` snapshot.
 */
export const MAX_NAME = 64;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// The registry: the one writer of this database.
//
// The watchtower gateway never opens it. It reads projects over the API in
// contract.ts, because "one process owns a storage at a time" is a hard rule
// for the orchestrator's durable storage too (DESIGN.md D4) and one habit is
// cheaper than two.

const SCHEMA_URL = new URL("../schema.sql", import.meta.url);

export interface RegistryOptions {
  /** Path to the SQLite file. `:memory:` for tests. */
  path: string;
}

export class Registry {
  readonly db: Database;

  constructor(options: RegistryOptions) {
    this.db = new Database(options.path, { create: true });
    this.db.run("PRAGMA foreign_keys = ON");
    this.db.run("PRAGMA journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    const sql = readFileSync(fileURLToPath(SCHEMA_URL), "utf8");
    for (const statement of splitStatements(sql)) this.db.run(statement);

    const mcol = this.db.query("PRAGMA table_info(machine)").all() as Array<{ name: string }>;
    if (!mcol.some((column) => column.name === "hc_machine")) {
      this.db.run("ALTER TABLE machine ADD COLUMN hc_machine TEXT");
    }
    this.db.run("UPDATE machine SET supervisor = 'herdr-core' WHERE supervisor = 'herdr'");

    // ── v4: anchor + nullable repo ─────────────────────────────────────
    // Run inside a transaction so a crash between steps does not half-apply.
    const pcol = this.db.query("PRAGMA table_info(project)").all() as Array<
      { name: string; type: string; notnull: number; dflt_value: string | null }>;
    const hasAnchor = pcol.some((c) => c.name === "anchor");
    // SQLite's info for NOT NULL: `notnull` = 1 means the column IS NOT NULL.
    const repoIsNotNull = pcol.some((c) => c.name === "repo" && c.notnull === 1);

    if (!hasAnchor || repoIsNotNull) {
      // Rebuild the project table. We do this inside a transaction so a crash
      // between CREATE, INSERT, DROP and RENAME cannot leave half the data in
      // the new table and half in the old one.
      //
      // FOREIGN KEYS MUST BE OFF. `task` and `workspace` reference project with
      // ON DELETE CASCADE, so `DROP TABLE project` with enforcement on silently
      // deletes every card and workspace in the registry — which is exactly what
      // the first version of this migration did (measured: 6 cards gone).
      // The pragma is a no-op inside a transaction, so it is set before BEGIN.
      const childCounts = () => ({
        task: Number((this.db.query("SELECT COUNT(*) AS c FROM task").get() as { c: number } | null)?.c ?? 0),
        workspace: Number((this.db.query("SELECT COUNT(*) AS c FROM workspace").get() as { c: number } | null)?.c ?? 0),
      });
      const before = childCounts();
      const all = this.db.query<
        Record<string, string | number | null>,
        []
      >("SELECT * FROM project").all();

      this.db.run("PRAGMA foreign_keys = OFF");
      this.db.run("BEGIN TRANSACTION");
      try {
        this.db.run(
          `CREATE TABLE IF NOT EXISTS project_v4 (
            id              TEXT PRIMARY KEY,
            name            TEXT NOT NULL UNIQUE,
            anchor          TEXT NOT NULL DEFAULT 'repo',
            repo            TEXT,
            default_branch  TEXT NOT NULL DEFAULT 'main',
            policy          TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
            needs           TEXT NOT NULL DEFAULT '[]',
            state           TEXT NOT NULL DEFAULT 'active',
            notes           TEXT,
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
          )`,
        );
        for (const row of all) {
          this.db.run(
            `INSERT INTO project_v4 (id, name, anchor, repo, default_branch, policy, needs, state, notes, created_at, updated_at)
             VALUES (?, ?, 'repo', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(row.id),
              String(row.name),
              String(row.repo), // existing rows had NOT NULL → always a string
              String(row.default_branch ?? 'main'),
              String(row.policy ?? '{}'),
              String(row.needs ?? '[]'),
              String(row.state ?? 'active'),
              row.notes === null ? null : String(row.notes),
              Number(row.created_at),
              Number(row.updated_at),
            ],
          );
        }
        this.db.run("DROP TABLE project");
        this.db.run("ALTER TABLE project_v4 RENAME TO project");
        const after = childCounts();
        if (after.task !== before.task || after.workspace !== before.workspace) {
          throw new Error(
            `migration would lose rows: tasks ${before.task}→${after.task}, workspaces ${before.workspace}→${after.workspace}`,
          );
        }
        this.db.run("COMMIT");
      } catch (err) {
        this.db.run("ROLLBACK");
        throw err;
      }
    }

    // ── v5: ids are assigned, not derived from the name ────────────────
    //
    // A project's id used to be its slug (`p_etch`), which made a rename either
    // a broken link (the id moved with the name) or a lie (the id kept naming a
    // word the project no longer had). It is assigned now, so the name is only a
    // label — and every card, workspace, session and URL keeps working through a
    // rename.
    //
    // Existing rows are renumbered 1..n in creation order, their children
    // repointed at the new ids, and the old id is kept in `legacy_id` for the
    // one consumer that wrote it down (the gateway's session and custodian
    // rows: see `Project.legacyId`). FOREIGN KEYS MUST BE OFF here for the same
    // reason as the v4 rebuild above: `DROP TABLE project` with enforcement on
    // cascades into `task` and `workspace`.
    const v5cols = this.db.query("PRAGMA table_info(project)").all() as Array<
      { name: string; type: string; pk: number }>;
    const idColumn = v5cols.find((column) => column.name === "id");
    const idIsAssigned = (idColumn?.type ?? "").toUpperCase() === "INTEGER" && idColumn?.pk === 1;
    const hasLegacyId = v5cols.some((column) => column.name === "legacy_id");

    if (!idIsAssigned || !hasLegacyId) {
      const rows = this.db.query<Row, []>("SELECT * FROM project ORDER BY created_at, rowid").all();
      const childCounts = () => ({
        task: Number((this.db.query("SELECT COUNT(*) AS c FROM task").get() as { c: number } | null)?.c ?? 0),
        workspace: Number((this.db.query("SELECT COUNT(*) AS c FROM workspace").get() as { c: number } | null)?.c ?? 0),
      });
      const before = childCounts();

      this.db.run("PRAGMA foreign_keys = OFF");
      this.db.run("BEGIN TRANSACTION");
      try {
        this.db.run(
          `CREATE TABLE IF NOT EXISTS project_v5 (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            name            TEXT NOT NULL UNIQUE,
            anchor          TEXT NOT NULL DEFAULT 'repo',
            repo            TEXT,
            default_branch  TEXT NOT NULL DEFAULT 'main',
            policy          TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
            needs           TEXT NOT NULL DEFAULT '[]',
            state           TEXT NOT NULL DEFAULT 'active',
            notes           TEXT,
            legacy_id       TEXT UNIQUE,
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
          )`,
        );
        const renumbered: Array<{ from: string; to: string }> = [];
        for (const row of rows) {
          const existingLegacy = hasLegacyId && row.legacy_id !== null && row.legacy_id !== undefined
            ? String(row.legacy_id)
            : String(row.id);
          const result = this.db.run(
            `INSERT INTO project_v5 (name, anchor, repo, default_branch, policy, needs, state, notes, legacy_id, created_at, updated_at)
             VALUES ($name, $anchor, $repo, $branch, $policy, $needs, $state, $notes, $legacy, $created, $updated)`,
            {
              $name: String(row.name),
              $anchor: String(row.anchor ?? "repo") === "workspace" ? "workspace" : "repo",
              $repo: row.repo === null || row.repo === undefined ? null : String(row.repo),
              $branch: String(row.default_branch ?? "main"),
              $policy: String(row.policy ?? '{}'),
              $needs: String(row.needs ?? "[]"),
              $state: String(row.state ?? "active"),
              $notes: row.notes === null || row.notes === undefined ? null : String(row.notes),
              $legacy: existingLegacy,
              $created: Number(row.created_at),
              $updated: Number(row.updated_at),
            } as never,
          );
          renumbered.push({ from: existingLegacy, to: String(result.lastInsertRowid) });
        }

        for (const { from, to } of renumbered) {
          if (from === to) continue;
          for (const table of ["workspace", "task"]) {
            this.db.run(`UPDATE ${table} SET project_id = $to WHERE project_id = $from`, {
              $to: to,
              $from: from,
            } as never);
          }
        }

        this.db.run("DROP TABLE project");
        this.db.run("ALTER TABLE project_v5 RENAME TO project");

        const after = childCounts();
        if (after.task !== before.task || after.workspace !== before.workspace) {
          throw new Error(
            `migration would lose rows: tasks ${before.task}→${after.task}, workspaces ${before.workspace}→${after.workspace}`,
          );
        }
        this.db.run("COMMIT");
      } catch (err) {
        this.db.run("ROLLBACK");
        throw err;
      }
    }

    // ── v7: a project's spaces — one default, each with an optional note ──
    //
    // Two columns on `workspace` rather than a second table: a space *is* a
    // workspace, and two tables would be two answers to "where does this project
    // live". `CREATE TABLE IF NOT EXISTS` cannot add a column to a file written
    // before this version, so they are added here.
    const wcols = this.db.query("PRAGMA table_info(workspace)").all() as Array<{ name: string }>;
    if (!wcols.some((column) => column.name === "note")) {
      this.db.run("ALTER TABLE workspace ADD COLUMN note TEXT");
    }
    if (!wcols.some((column) => column.name === "is_default")) {
      this.db.run("ALTER TABLE workspace ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0");
    }
    // A project that predates the column already had a default in everything but
    // name: the newest space, which is what the compose form and a card's start
    // have always preferred. Naming it keeps this migration from silently
    // re-answering a question the fleet had already settled.
    const projectsWithSpaces = this.db
      .query<{ project_id: string }, []>("SELECT DISTINCT project_id FROM workspace")
      .all();
    for (const { project_id } of projectsWithSpaces) {
      const flagged = this.db
        .query<{ c: number }, [string]>(
          "SELECT COUNT(*) AS c FROM workspace WHERE project_id = ? AND is_default = 1",
        )
        .get(project_id);
      if (Number(flagged?.c ?? 0) > 0) continue;
      const newest = this.db
        .query<{ id: string }, [string]>(
          "SELECT id FROM workspace WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .get(project_id);
      if (newest) this.db.run("UPDATE workspace SET is_default = 1 WHERE id = ?", [newest.id]);
    }
    // The single-default rule, enforced where it cannot be forgotten: a writer
    // that flags a second space in one project fails instead of leaving two
    // answers to "where does a session start". Created here, after the columns
    // exist, so an older file migrates in one boot.
    this.db.run(
      "CREATE UNIQUE INDEX IF NOT EXISTS workspace_one_default ON workspace(project_id) WHERE is_default = 1",
    );

    // ── v8: one table for everything a project page carries ────────────
    //
    // `project_link`, `project_image` and the `notes` column were three shapes
    // for one idea, and only notes were limited to one. They become rows in
    // `project_meta` (created by schema.sql, which runs before this), with the
    // old rows copied rather than reinterpreted: a link keeps its label, url and
    // order; an image keeps its name, type, size and bytes; a note's text becomes
    // one note row. Then the two tables are dropped and the column emptied, so
    // there is one place a reader can find any of them.
    //
    // Copy first, drop second, and only after the copy reports the count it
    // expected: a migration that drops a table it failed to read is a project
    // whose screenshots are gone with no error. Guarded by `tableExists`, because
    // a fresh file never had them.
    const metaTables = ["project_link", "project_image"] as const;
    const metaCount = () =>
      Number((this.db.query("SELECT COUNT(*) AS c FROM project_meta").get() as { c: number } | null)?.c ?? 0);

    if (metaTables.some((table) => this.tableExists(table))) {
      const before = metaCount();
      this.db.run("BEGIN TRANSACTION");
      try {
        let copied = 0;
        if (this.tableExists("project_link")) {
          const links = this.db
            .query<Row, []>("SELECT * FROM project_link ORDER BY project_id, position, created_at")
            .all();
          for (const row of links) {
            this.db.run(
              `INSERT OR IGNORE INTO project_meta (id, project_id, type, label, body, position, created_at, updated_at)
               VALUES ($id, $project, 'link', $label, $url, $position, $created, $created)`,
              {
                $id: String(row.id),
                $project: String(row.project_id),
                $label: row.label === null ? null : String(row.label),
                $url: row.url === null ? null : String(row.url),
                $position: Number(row.position ?? 0),
                $created: Number(row.created_at),
              } as never,
            );
            copied += 1;
          }
        }
        if (this.tableExists("project_image")) {
          const images = this.db.query<Row, []>("SELECT * FROM project_image ORDER BY project_id, created_at").all();
          for (const row of images) {
            this.db.run(
              `INSERT OR IGNORE INTO project_meta (id, project_id, type, label, mime, bytes, data, position, created_at, updated_at)
               VALUES ($id, $project, 'image', $name, $mime, $bytes, $data, 0, $created, $created)`,
              {
                $id: String(row.id),
                $project: String(row.project_id),
                $name: row.name === null ? null : String(row.name),
                $mime: row.mime === null ? null : String(row.mime),
                $bytes: Number(row.bytes ?? 0),
                $data: (row as unknown as { data: unknown }).data,
                $created: Number(row.created_at),
              } as never,
            );
            copied += 1;
          }
        }
        const after = metaCount();
        if (after - before !== copied) {
          throw new Error(`migration would lose rows: copied ${copied}, table holds ${after - before}`);
        }
        this.db.run("COMMIT");
      } catch (err) {
        this.db.run("ROLLBACK");
        throw err;
      }
      // Best-effort, and only after the copy committed: an older SQLite that
      // refuses DROP leaves them behind, unread, which is a leak rather than a
      // loss — and the next boot tries again.
      for (const table of metaTables) {
        try {
          this.db.run(`DROP TABLE IF EXISTS ${table}`);
        } catch {
          /* keep the table; nothing reads it */
        }
      }
    }

    // The old note column: one project, one note. Copy it as a row (keeping the
    // record's own edit time, so a project whose note is three weeks old does not
    // read as three seconds old), then empty the column. It is not dropped — the
    // v4/v5 rebuilds in this file know the column, and an ALTER that an older
    // SQLite refuses would fail the boot for a tidy-up.
    const noted = this.db
      .query<{ id: number; notes: string }, []>(
        "SELECT id, notes FROM project WHERE notes IS NOT NULL AND TRIM(notes) <> ''",
      )
      .all();
    for (const row of noted) {
      this.db.run(
        `INSERT INTO project_meta (id, project_id, type, label, body, position, created_at, updated_at)
         VALUES ($id, $project, 'note', NULL, $body, 0, $created, $created)`,
        {
          $id: `meta_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          $project: String(row.id),
          $body: String(row.notes),
          $created: Date.now(),
        } as never,
      );
    }
    if (noted.length > 0) this.db.run("UPDATE project SET notes = NULL WHERE notes IS NOT NULL");

    // ── v9: a done card leaves the board after a day ───────────────────
    //
    // One nullable column, added for a file written before this version: an
    // `CREATE TABLE IF NOT EXISTS` cannot add one. It is a timestamp rather than
    // a boolean so the archive page can say when, and so a sweep is one indexed
    // comparison instead of a second question about the card's age.
    const tcols = this.db.query("PRAGMA table_info(task)").all() as Array<{ name: string }>;
    if (!tcols.some((column) => column.name === "archived_at")) {
      this.db.run("ALTER TABLE task ADD COLUMN archived_at INTEGER");
    }

    // ── v10: what a finished card's run cost ──────────────────────────
    //
    // One nullable column, added for a file written before this version. It is
    // the contract's `RunUsage` as JSON rather than six columns: nothing queries
    // by token count or price, and the shape is the gateway's to own (it is the
    // process that can read a transcript). A card without one keeps reading as
    // "not recorded", which is a different fact from "it was free".
    if (!tcols.some((column) => column.name === "usage_json")) {
      this.db.run("ALTER TABLE task ADD COLUMN usage_json TEXT");
    }

    // ── v11: who proposed the card ───────────────────────────────────
    //
    // An agent may ask for a card (the gateway reads the sentinel from its last
    // message); the card records the session that asked, so a person can go and
    // read the reasoning. Additive: a card a person made has none.
    if (!tcols.some((column) => column.name === "proposed_by")) {
      this.db.run("ALTER TABLE task ADD COLUMN proposed_by TEXT");
    }
    // ── v12: an entry of images, with one note above them ───────
    //
    // One nullable column, added for a file written before this version. It is
    // the id of a `group` row in the same table rather than a foreign key (SQLite
    // cannot add one with ALTER), and the registry is the one writer, so the two
    // are kept in step where it matters: a group's delete takes its pictures, and
    // an image may only name a group of its own project.
    const mcols = this.db.query("PRAGMA table_info(project_meta)").all() as Array<{ name: string }>;
    if (!mcols.some((column) => column.name === "group_id")) {
      this.db.run("ALTER TABLE project_meta ADD COLUMN group_id TEXT");
    }
  }

  /** Whether a table is in this file — the guard a migration needs before it
   * reads one it may not have. */
  private tableExists(name: string): boolean {
    return Boolean(
      this.db.query<{ name: string }, [string]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
    );
  }

  close(): void {
    this.db.close();
  }

  // -- machines -------------------------------------------------------------

  upsertMachine(machine: Machine & { enabled?: boolean }): void {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO machine (id, label, target, tags, supervisor, hc_machine, enabled, created_at, updated_at)
         VALUES ($id, $label, $target, $tags, $supervisor, $hc, $enabled, $now, $now)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label, target = excluded.target, tags = excluded.tags,
           supervisor = excluded.supervisor, hc_machine = excluded.hc_machine,
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run({
        $id: machine.id,
        $label: machine.label,
        $target: machine.target,
        $tags: JSON.stringify(machine.tags),
        $supervisor: machine.supervisor,
        $hc: machine.hcMachine ?? null,
        $enabled: machine.enabled === false ? 0 : 1,
        $now: now,
      });
  }

  listMachines(): Machine[] {
    return this.db
      .query<
        {
          id: string;
          label: string;
          target: string;
          tags: string;
          supervisor: "herdr-core" | "tmux";
          hc_machine: string | null;
        },
        []
      >(
        "SELECT id, label, target, tags, supervisor, hc_machine FROM machine WHERE enabled = 1 ORDER BY id",
      )
      .all()
      .map((row) => ({
        id: row.id,
        label: row.label,
        target: row.target,
        tags: JSON.parse(row.tags) as string[],
        supervisor: row.supervisor,
        hcMachine: row.hc_machine,
      }));
  }

  // -- projects -------------------------------------------------------------

  createProject(project: {
    name: string;
    anchor?: 'repo' | 'workspace';
    repo?: string | null;
    defaultBranch?: string;
    policy?: Project["policy"];
    needs?: string[];
    notes?: string | null;
  }): Project {
    const anchor = project.anchor ?? 'repo';
    const repo = project.repo ?? null;
    if (anchor === 'repo' && !repo) {
      throw new Error('repo is required when anchor is "repo"');
    }
    if (anchor === 'workspace' && repo) {
      throw new Error('repo must be null when anchor is "workspace"');
    }
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO project (name, anchor, repo, default_branch, policy, needs, state, notes, created_at, updated_at)
         VALUES ($name, $anchor, $repo, $branch, $policy, $needs, 'active', $notes, $now, $now)`,
      )
      .run({
        $name: project.name,
        $anchor: anchor,
        $repo: repo,
        $branch: project.defaultBranch ?? (anchor === 'repo' ? 'main' : ''),
        $policy: JSON.stringify(project.policy ?? { prefer: [], require: [], forbid: [] }),
        $needs: JSON.stringify(project.needs ?? []),
        // The column is kept for the v4/v5 rebuilds, but it is no longer where a
        // note lives: notes are `project_meta` rows, several to a project. A note
        // passed at creation is the first of them.
        $notes: null,
        $now: now,
      });
    // The id is the database's, never the caller's: it is the one thing that has
    // to stay put when the name is edited, so it is not derived from anything a
    // person can change.
    const id = String(this.db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get()!.id);
    const note = typeof project.notes === "string" ? project.notes.trim() : "";
    if (note) {
      this.db.run(
        `INSERT INTO project_meta (id, project_id, type, label, body, position, created_at, updated_at)
         VALUES ($id, $project, 'note', NULL, $body, 0, $now, $now)`,
        { $id: this.newMetaId("note"), $project: id, $body: note, $now: now } as never,
      );
    }
    return this.getProject(id)!;
  }

  /**
   * Promote a workspace-anchored project to a repo-anchored one, edit what the
   * project's own record says about it (`defaultBranch`, `notes`, `policy`), or
   * archive/restore it. Archiving is a flag, not a teardown: no workspace, run
   * or card is touched, so it is reversible and the lists are the only thing
   * that changes. Returns null when the project does not exist.
   */
  updateProject(
    id: ProjectId,
    patch: ProjectPatch,
  ): { project: Project; promoted: boolean } | null {
    const current = this.getProject(id);
    if (!current) return null;

    const now = Date.now();
    const updates: string[] = [];
    const params: Record<string, string | number | null> = { $id: id, $now: now };

    let promoted = false;
    // Notes are written below, outside the project's own UPDATE: a project whose
    // only change is its note still has to answer with the note it saved, which
    // means re-reading the row instead of returning the snapshot taken above.
    let wroteNote = false;

    // The rename, and the only rule it has: names are labels two projects may
    // not share, because every list shows one and a person sorts by it. The id
    // is untouched — nothing addresses a project by name — so this is a write to
    // one column and nothing else in the fleet moves.
    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!name) throw new Error('name must not be empty');
      if (name.length > MAX_NAME) throw new Error(`name must be at most ${MAX_NAME} characters`);
      if (CONTROL_CHARS.test(name)) throw new Error('name must not contain control characters');
      const clash = this.db
        .query<{ id: number }, [string, string]>('SELECT id FROM project WHERE name = ? AND id <> ?')
        .get(name, id);
      if (clash) throw new Error('name_taken');
      updates.push('name = $name');
      params.$name = name;
    }

    // Read first, so both the repo-anchored early return below and the ordinary
    // path carry it: an archive sent with a promotion must not be dropped by
    // whichever branch happens to run.
    if (patch.state !== undefined) {
      if (patch.state !== 'active' && patch.state !== 'archived') {
        throw new Error(`unknown project state "${String(patch.state)}"`);
      }
      updates.push('state = $state');
      params.$state = patch.state;
    }
    if (patch.repo !== undefined) {
      // A repo-anchored project can have its repo corrected: the first name may
      // have been a guess, and refusing the edit left no way to fix it short of
      // deleting the project. Promotion only happens from `workspace`.
      if (current.anchor === 'repo') {
        if (!patch.repo) throw new Error('repo must be a non-empty string');
        if (!REPO_REGEX.test(patch.repo)) throw new Error('repo must be owner/name');
        updates.push('repo = $repo');
        params.$repo = patch.repo;
        if (patch.defaultBranch !== undefined) {
          params.$branch = patch.defaultBranch;
          updates.push('default_branch = $branch');
        }
        if (!updates.length) return { project: current, promoted: false };
        this.db.run(
          `UPDATE project SET ${updates.join(', ')}, updated_at = $now WHERE id = $id`,
          params as never,
        );
        return { project: this.getProject(id)!, promoted: false };
      }
      if (!patch.repo) {
        throw new Error('repo must be a non-empty string');
      }
      if (!REPO_REGEX.test(patch.repo)) {
        throw new Error('repo must be owner/name');
      }
      // Check that at least one workspace exists (the bootstrap session ran).
      const spaces = this.listWorkspaces(id);
      if (spaces.length === 0) {
        throw new Error('cannot promote without a workspace — run the bootstrap session first');
      }
      updates.push('repo = $repo', "anchor = 'repo'");
      params.$repo = patch.repo;
      if (patch.defaultBranch !== undefined) {
        params.$branch = patch.defaultBranch;
        updates.push('default_branch = $branch');
      } else {
        params.$branch = current.defaultBranch;
      }
      promoted = true;
    } else if (patch.defaultBranch !== undefined) {
      updates.push('default_branch = $branch');
      params.$branch = patch.defaultBranch;
    }

    // `notes` on the project patch is the pre-v8 shape of a note: one field,
    // edited in place. It writes the newest note row rather than a column, so a
    // peer that predates `project_meta` keeps working *and* cannot lose the note
    // a person wrote in a newer tab — the read's `notes` and this answer agree,
    // because both are the newest row. It is not part of the project UPDATE
    // below: a note is not the project being edited, so `updated_at` does not
    // move (the rail reads that as "when this was worked on").
    if (patch.notes !== undefined) {
      const text = patch.notes === null ? '' : String(patch.notes).trim();
      if (text.length > MAX_NOTE_BODY) throw new Error('note_too_long');
      const newest = this.db
        .query<{ id: string }, [string]>(
          "SELECT id FROM project_meta WHERE project_id = ? AND type = 'note' ORDER BY position DESC, created_at DESC, rowid DESC LIMIT 1",
        )
        .get(id);
      if (text === '') {
        if (newest) this.db.run('DELETE FROM project_meta WHERE id = ?', [newest.id]);
      } else if (newest) {
        this.db.run('UPDATE project_meta SET body = $body, updated_at = $now WHERE id = $id', {
          $id: newest.id,
          $body: text,
          $now: now,
        } as never);
      } else {
        this.createMeta({ projectId: id, type: 'note', body: text });
      }
      wroteNote = true;
    }
    if (patch.policy !== undefined) {
      updates.push('policy = $policy');
      params.$policy = JSON.stringify(patch.policy);
    }

    if (!updates.length) {
      return { project: wroteNote ? this.getProject(id)! : current, promoted: false };
    }

    this.db.run(
      `UPDATE project SET ${updates.join(', ')}, updated_at = $now WHERE id = $id`,
      params as never,
    );
    const updated = this.getProject(id)!;
    return { project: updated, promoted };
  }

  // -- the project page: notes, links and images ----------------------------
  //
  // One table, one row shape, a `type` telling them apart. They are the
  // project's own rows, cascaded with it: a note or a screenshot that outlived
  // its project would be a row no page can ever show. None of them bumps the
  // project's `updated_at` — a note about a project is not the project being
  // edited, and the rail reads that timestamp as "when this was worked on".

  /** Everything the details tab carries, in the order it was added: a note's
   * markdown, a link, or a picture's metadata (never its bytes). */
  listMeta(projectId: ProjectId, type?: ProjectMetaType): ProjectMeta[] {
    const rows = type
      ? this.db
          .query<Row, [string, string]>(
            "SELECT id, project_id, type, label, body, group_id, mime, bytes, position, created_at, updated_at FROM project_meta WHERE project_id = ? AND type = ? ORDER BY position, created_at, rowid",
          )
          .all(projectId, type)
      : this.db
          .query<Row, [string]>(
            "SELECT id, project_id, type, label, body, group_id, mime, bytes, position, created_at, updated_at FROM project_meta WHERE project_id = ? ORDER BY type, position, created_at, rowid",
          )
          .all(projectId);
    return rows.map(toMeta);
  }

  /**
   * Add one note, link, image — or an image entry's `group` — to a project.
   *
   * The type decides which fields are read: a note has a body of markdown and an
   * optional title, a link has a URL that must be one a browser may follow, an
   * image has bytes whose type is checked against a closed set (an `image/svg+xml`
   * is a script with a picture's extension), and a `group` is the note above a
   * set of pictures: a title and a description, no bytes of its own. The `label`
   * is trimmed rather than refused: a link whose text is its address is still a
   * link, and an image with an odd file name is still a picture.
   *
   * An image may name a group (`groupId`), which must be a `group` row of *this*
   * project: an image that pointed at another project's entry would be a row the
   * images card can never draw. No group is a lone image, which is what every
   * picture added before entries existed is.
   */
  createMeta(input: ProjectMetaInput): ProjectMeta {
    if (!this.getProject(input.projectId)) throw new Error("project_not_found");
    const type = input.type;
    if (!PROJECT_META_TYPES.includes(type)) throw new Error("invalid_type");
    const count = this.db
      .query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM project_meta WHERE project_id = ? AND type = ?")
      .get(input.projectId, type);
    if (Number(count?.n ?? 0) >= META_CAP[type]) throw new Error(`too_many_${type}s`);

    const now = Date.now();
    const position = Number(
      (this.db
        .query<{ next: number | null }, [string, string]>(
          "SELECT MAX(position) + 1 AS next FROM project_meta WHERE project_id = ? AND type = ?",
        )
        .get(input.projectId, type)?.next ?? 0),
    );
    const label = String(input.label ?? "").trim().slice(0, MAX_META_LABEL) || null;

    if (type === "note") {
      const body = typeof (input as { body?: unknown }).body === "string" ? (input as { body: string }).body.trim() : "";
      if (!body) throw new Error("empty_note");
      if (body.length > MAX_NOTE_BODY) throw new Error("note_too_long");
      return this.insertMeta({ id: this.newMetaId("note"), projectId: input.projectId, type, label, body, position, now });
    }

    if (type === "link") {
      const url = normaliseLinkUrl((input as { body?: unknown }).body);
      if (!url) throw new Error("invalid_url");
      return this.insertMeta({
        id: this.newMetaId("link"),
        projectId: input.projectId,
        type,
        // A link's text defaults to the address it points at, which is what it
        // would say if a person only pasted one.
        label: label ?? url,
        body: url,
        position,
        now,
      });
    }

    if (type === "group") {
      const note = typeof (input as { body?: unknown }).body === "string" ? (input as { body: string }).body.trim() : "";
      if (note.length > MAX_GROUP_NOTE) throw new Error("group_note_too_long");
      return this.insertMeta({
        id: this.newMetaId("group"),
        projectId: input.projectId,
        type,
        label,
        // A note is optional on an entry: a picture alone is still worth adding,
        // and an empty string in the column would be a note nobody wrote.
        body: note || null,
        position,
        now,
      });
    }

    const { mime: rawMime, data, groupId: rawGroupId } = input as {
      mime?: unknown;
      data?: unknown;
      groupId?: unknown;
    };
    const mime = String(rawMime ?? "").trim().toLowerCase();
    if (!IMAGE_MIMES.has(mime)) throw new Error("unsupported_image_type");
    if (!(data instanceof Uint8Array) || data.byteLength === 0) throw new Error("empty_image");
    if (data.byteLength > MAX_IMAGE_BYTES) throw new Error("image_too_large");
    // A group is this project's row or it is no group at all: an image pointing
    // at another project's entry is a row no page can ever draw.
    const groupId = String(rawGroupId ?? "").trim() || null;
    if (groupId) {
      const group = this.db
        .query<{ type: string }, [string, string]>("SELECT type FROM project_meta WHERE id = ? AND project_id = ?")
        .get(groupId, input.projectId);
      if (!group || String(group.type) !== "group") throw new Error("group_not_found");
    }
    return this.insertMeta({
      id: this.newMetaId("image"),
      projectId: input.projectId,
      type,
      label: label ?? "image",
      body: null,
      groupId,
      mime,
      bytes: data.byteLength,
      data,
      position,
      now,
    });
  }

  /**
   * Edit a note's title or text, a link's label or address, or an entry's title
   * or description. The type never changes: a note that became a link is not an
   * edit, and an image's bytes are a new image rather than a mutation of this one
   * (the row's URL is cached immutably, so keeping the id would serve the old
   * picture from a cache).
   */
  patchMeta(projectId: ProjectId, metaId: string, patch: ProjectMetaPatch): ProjectMeta | null {
    const current = this.db
      .query<Row, [string, string]>("SELECT * FROM project_meta WHERE id = ? AND project_id = ?")
      .get(metaId, projectId);
    if (!current) return null;
    if (current.type === "image") throw new Error("image_not_editable");

    const updates: string[] = [];
    const params: Record<string, string | number | null> = { $id: metaId, $now: Date.now() };

    if (patch.label !== undefined) {
      updates.push("label = $label");
      // A note may lose its title (it is optional); a link may not lose its
      // text, because the row would then show nothing to tap — the fallback to
      // the address below is what fills it back in.
      const label = patch.label === null ? "" : String(patch.label).trim().slice(0, MAX_META_LABEL);
      params.$label = label || null;
    }
    if (patch.body !== undefined) {
      const body = patch.body === null ? "" : String(patch.body).trim();
      if (current.type === "note") {
        if (!body) throw new Error("empty_note");
        if (body.length > MAX_NOTE_BODY) throw new Error("note_too_long");
        updates.push("body = $body");
        params.$body = body;
      } else if (current.type === "group") {
        // An entry's description may be cleared: the pictures remain, which is
        // what an entry without a note is.
        if (body.length > MAX_GROUP_NOTE) throw new Error("group_note_too_long");
        updates.push("body = $body");
        params.$body = body || null;
      } else {
        const url = normaliseLinkUrl(body);
        if (!url) throw new Error("invalid_url");
        updates.push("body = $body");
        params.$body = url;
      }
    }
    if (!updates.length) return toMeta(current);

    this.db.run(`UPDATE project_meta SET ${updates.join(", ")}, updated_at = $now WHERE id = $id`, params as never);
    const updated = this.db
      .query<Row, [string]>("SELECT * FROM project_meta WHERE id = ?")
      .get(metaId);
    if (!updated) return null;
    // A link with no label is shown by its address, which is what a person
    // reading a list of links needs to see rather than an empty row.
    if (updated.type === "link" && (updated.label === null || updated.label === "")) {
      this.db.run("UPDATE project_meta SET label = body WHERE id = ?", [metaId]);
      // The row type is the shared scalar shape, so reassigning its label needs
      // the same null-tolerant form the insert used.
      updated.label = updated.body ?? null;
    }
    return toMeta(updated);
  }

  /** True when a row was removed: the caller answers 404 from this, not from a
   * pre-read it would have to race. Removing an entry removes its pictures too —
   * the entry is what the images card deletes, and a picture whose group is gone
   * would be one no list can draw. */
  deleteMeta(projectId: ProjectId, metaId: string): boolean {
    const row = this.db
      .query<{ type: string }, [string, string]>("SELECT type FROM project_meta WHERE id = ? AND project_id = ?")
      .get(metaId, projectId);
    if (!row) return false;
    this.db.run("BEGIN TRANSACTION");
    try {
      if (String(row.type) === "group") {
        this.db.run("DELETE FROM project_meta WHERE project_id = ? AND group_id = ?", [projectId, metaId]);
      }
      this.db.run("DELETE FROM project_meta WHERE id = ? AND project_id = ?", [metaId, projectId]);
      this.db.run("COMMIT");
    } catch (error) {
      this.db.run("ROLLBACK");
      throw error;
    }
    return true;
  }

  /** One row with its bytes, for the route that serves a picture. */
  getMetaData(projectId: ProjectId, metaId: string): { meta: ProjectMeta; data: Uint8Array } | null {
    const row = this.db
      .query<Row, [string, string]>("SELECT * FROM project_meta WHERE id = ? AND project_id = ?")
      .get(metaId, projectId);
    if (!row || row.type !== "image") return null;
    // The row type is the shared scalar shape; a BLOB comes back as bytes.
    const data = (row as unknown as { data: unknown }).data;
    if (!(data instanceof Uint8Array)) return null;
    return { meta: toMeta(row), data };
  }

  /** The id a new row gets: the type says what it is, and the suffix is random
   * because two rows may be added in the same millisecond. */
  private newMetaId(type: ProjectMetaType): string {
    return `${type}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  private insertMeta(row: {
    id: string;
    projectId: ProjectId;
    type: ProjectMetaType;
    label: string | null;
    body: string | null;
    groupId?: string | null;
    mime?: string | null;
    bytes?: number | null;
    data?: Uint8Array;
    position: number;
    now: number;
  }): ProjectMeta {
    this.db
      .query(
        `INSERT INTO project_meta (id, project_id, type, label, body, group_id, mime, bytes, data, position, created_at, updated_at)
         VALUES ($id, $project, $type, $label, $body, $group, $mime, $bytes, $data, $position, $now, $now)`,
      )
      .run({
        $id: row.id,
        $project: row.projectId,
        $type: row.type,
        $label: row.label,
        $body: row.body,
        $group: row.groupId ?? null,
        $mime: row.mime ?? null,
        $bytes: row.bytes ?? null,
        $data: row.data ?? null,
        $position: row.position,
        $now: row.now,
      } as never);
    return {
      id: row.id,
      projectId: row.projectId,
      type: row.type,
      label: row.label,
      body: row.body,
      groupId: row.groupId ?? null,
      mime: row.mime ?? null,
      bytes: row.bytes ?? null,
      position: row.position,
      createdAt: row.now as EpochMs,
      updatedAt: row.now as EpochMs,
    };
  }

  /** Create a workspace row. Used for repo-less projects at creation time. */
  createPlacementWorkspace(input: {
    id: WorkspaceId;
    projectId: ProjectId;
    machineId: MachineId;
    path: string;
    branch: string;
    state?: WorkspaceState;
    /** What this space is for; optional, and null is a space with no note. */
    note?: string | null;
    /**
     * Mark this space the one a session starts in. Omitted means "only if this is
     * the project's first space": the first space *is* the default, because a
     * project with one folder and no default would have to be told twice.
     */
    isDefault?: boolean;
  }): Workspace {
    const now = Date.now();
    const state = input.state ?? 'ready';
    const isDefault = input.isDefault ?? this.listWorkspaces(input.projectId).length === 0;
    // Clear the old default *before* setting the new one: the partial unique
    // index refuses a second flagged row, and an UPDATE that flipped one on
    // without this would fail rather than move the choice.
    if (isDefault) {
      this.db.run('UPDATE workspace SET is_default = 0 WHERE project_id = ? AND is_default = 1', [input.projectId]);
    }
    this.db
      .query(
        `INSERT INTO workspace (id, project_id, machine_id, path, branch, revision, state, run_id, note, is_default, created_at, last_seen_at)
         VALUES ($id, $project, $machine, $path, $branch, NULL, $state, NULL, $note, $default, $now, $now)`,
      )
      .run({
        $id: input.id,
        $project: input.projectId,
        $machine: input.machineId,
        $path: input.path,
        $branch: input.branch,
        $state: state,
        $note: input.note ?? null,
        $default: isDefault ? 1 : 0,
        $now: now,
      });
    return {
      id: input.id,
      projectId: input.projectId,
      machineId: input.machineId,
      path: input.path,
      branch: input.branch,
      revision: null,
      state,
      runId: null,
      note: input.note ?? null,
      isDefault,
      createdAt: now,
      lastSeenAt: now,
    };
  }

  /**
   * Change a space's note, or which space is the default.
   *
   * Not `last_seen_at`: the rail reads a workspace touch as "this project was
   * worked on", and a sentence about a folder is not the folder being worked on
   * (the same reason a link does not bump a project's `updated_at`).
   */
  updateSpace(
    projectId: ProjectId,
    spaceId: WorkspaceId,
    patch: { note?: string | null; isDefault?: boolean },
  ): Workspace | null {
    const row = this.db
      .query("SELECT * FROM workspace WHERE id = ? AND project_id = ?")
      .get(spaceId, projectId);
    if (!row) return null;
    if (patch.isDefault === true) {
      // Clear first, then set: two flagged rows in one project would be refused
      // by the partial unique index, which is the rule being kept, not a bug.
      this.db.run('UPDATE workspace SET is_default = 0 WHERE project_id = ? AND is_default = 1', [projectId]);
      this.db.run('UPDATE workspace SET is_default = 1 WHERE id = ?', [spaceId]);
    }
    if (patch.note !== undefined) {
      this.db.run('UPDATE workspace SET note = ? WHERE id = ?', [patch.note, spaceId]);
    }
    return this.getSpace(projectId, spaceId);
  }

  getSpace(projectId: ProjectId, spaceId: WorkspaceId): Workspace | null {
    const row = this.db
      .query("SELECT * FROM workspace WHERE id = ? AND project_id = ?")
      .get(spaceId, projectId);
    return row ? toWorkspace(row as Row) : null;
  }

  /**
   * Remove a space. Refused for the anchor of a workspace-anchored project: that
   * folder is the only copy of the work, so it is not a placement to tidy away.
   * 
   * Removing the default promotes the oldest remaining space, so a project that
   * still has a folder still has somewhere a session starts; removing the last
   * one leaves it with none, which the page says out loud.
   */
  deleteSpace(projectId: ProjectId, spaceId: WorkspaceId): 'missing' | 'anchor' | 'ok' {
    const project = this.getProject(projectId);
    const space = this.getSpace(projectId, spaceId);
    if (!project || !space) return 'missing';
    const spaces = this.listWorkspaces(projectId);
    if (project.anchor === 'workspace' && spaces[0]?.id === spaceId) return 'anchor';
    this.db.run('DELETE FROM workspace WHERE id = ?', [spaceId]);
    if (space.isDefault) {
      const next = this.listWorkspaces(projectId)[0];
      if (next) this.db.run('UPDATE workspace SET is_default = 1 WHERE id = ?', [next.id]);
    }
    return 'ok';
  }

  // -- tasks (a project's board) --------------------------------------------

  createTask(input: TaskInput): Task {
    const now = Date.now();
    const row: Task = {
      id: `task_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      projectId: input.projectId,
      title: input.title,
      brief: input.brief ?? "",
      acceptance: input.acceptance ?? null,
      branch: input.branch ?? null,
      state: input.state ?? "backlog",
      blockedReason: null,
      machineId: null,
      cwd: null,
      sessionId: null,
      proposedBy: input.proposedBy ?? null,
      prUrl: null,
      position: input.position ?? this.nextTaskPosition(input.projectId, input.state ?? "backlog"),
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      usage: null,
    };
    this.db
      .query(
        `INSERT INTO task (id, project_id, title, brief, acceptance, branch, state, blocked_reason,
                           machine_id, cwd, session_id, proposed_by, pr_url, position, created_at, updated_at)
         VALUES ($id, $project, $title, $brief, $acceptance, $branch, $state, NULL,
                 NULL, NULL, NULL, $proposedBy, NULL, $position, $now, $now)`,
      )
      .run({
        $id: row.id,
        $project: row.projectId,
        $title: row.title,
        $brief: row.brief,
        $acceptance: row.acceptance,
        $branch: row.branch,
        $state: row.state,
        $proposedBy: row.proposedBy ?? null,
        $position: row.position,
        $now: now,
      });
    return row;
  }

  /**
   * The board's cards, and — with `archived: "only"` — the ones that have left
   * it. Archived rows are excluded by default, because every reader that already
   * existed counts what is *on* a board; the archive page is the one caller that
   * asks for them, and a reader that needs both says so (`"all"`).
   *
   * Archived rows sort by when they were archived, newest first: the page is a
   * history, so the thing that just left the board is the top row. Active rows
   * keep lane order (`position, created_at`), which is what the board draws.
   */
  listTasks(projectId?: ProjectId, options: { archived?: TaskArchiveFilter } = {}): Task[] {
    const archived = options.archived ?? "exclude";
    if (archived === "all") {
      const rows = projectId
        ? this.db
            .query<Row, [string]>("SELECT * FROM task WHERE project_id = ? ORDER BY position, created_at")
            .all(projectId)
        : this.db.query<Row, []>("SELECT * FROM task ORDER BY project_id, position, created_at").all();
      return rows.map(toTask);
    }
    const predicate = archived === "only" ? "archived_at IS NOT NULL" : "archived_at IS NULL";
    const order = archived === "only" ? "archived_at DESC, created_at DESC" : "position, created_at";
    const rows = projectId
      ? this.db
          .query<Row, [string]>(
            `SELECT * FROM task WHERE project_id = ? AND ${predicate} ORDER BY ${order}`,
          )
          .all(projectId)
      : this.db
          .query<Row, []>(`SELECT * FROM task WHERE ${predicate} ORDER BY project_id, ${order}`)
          .all();
    return rows.map(toTask);
  }

  /**
   * The automatic archive: every card that has been in `done` for a full day and
   * is still on the board.
   *
   * `updated_at` is the clock, not `created_at`: a card's edit time is when it
   * moved into `done` (a move is a write), and a card someone touched in `done`
   * a minute ago has just been looked at — sweeping it would be archiving a card
   * a person is reading. Restoring a card touches it for the same reason, so a
   * restored card gets its day again instead of vanishing on the next sweep.
   *
   * The write is deliberately *not* `updateTask`: this must not bump
   * `updated_at` (that would reset the very clock it reads) and it must be one
   * statement for every stale card, because the sweep runs on a timer.
   */
  archiveStaleTasks(now = Date.now(), afterMs = TASK_ARCHIVE_AFTER_MS): number {
    const result = this.db.run(
      `UPDATE task SET archived_at = $now
       WHERE state = 'done' AND archived_at IS NULL AND updated_at <= $cutoff`,
      { $now: now, $cutoff: now - afterMs } as never,
    );
    return Number(result.changes ?? 0);
  }

  getTask(id: string): Task | null {
    const row = this.db.query<Row, [string]>("SELECT * FROM task WHERE id = ?").get(id);
    return row ? toTask(row) : null;
  }

  /**
   * Only the fields present in the patch are written, so a move does not silently
   * clear a brief, and the caller cannot invent a column. Unknown states are
   * refused rather than stored: a typo would make a card invisible on the board.
   */
  updateTask(id: string, patch: TaskPatch): Task | null {
    const current = this.getTask(id);
    if (!current) return null;
    if (patch.state !== undefined && !TASK_STATES.includes(patch.state)) {
      throw new Error(`unknown task state "${patch.state}"`);
    }
    const fields: string[] = [];
    const values: Record<string, string | number | null> = { $id: id, $now: Date.now() };
    // A card that leaves `done` is on the board again, whatever its archive flag
    // said: an archived row sitting in `ready` would be a card no lane shows.
    if (patch.state !== undefined && patch.state !== "done") {
      fields.push("archived_at = $clearedArchive");
      values.$clearedArchive = null;
    }
    // Restoring is a person's attention, so it is also a touch: `updated_at`
    // moves with it (the write below always sets it), which is what keeps the
    // sweep from archiving the card again a second later.
    if (patch.archived !== undefined) {
      fields.push("archived_at = $archivedAt");
      values.$archivedAt = patch.archived ? Date.now() : null;
    }
    const map = {
      title: "title",
      brief: "brief",
      acceptance: "acceptance",
      branch: "branch",
      state: "state",
      blockedReason: "blocked_reason",
      prUrl: "pr_url",
      machineId: "machine_id",
      cwd: "cwd",
      sessionId: "session_id",
      position: "position",
    } as const;
    for (const [key, column] of Object.entries(map)) {
      const value = (patch as Record<string, unknown>)[key];
      if (value === undefined) continue;
      fields.push(`${column} = $${key}`);
      values[`$${key}`] = value as string | number | null;
    }
    // A run's cost is recorded by the gateway, and it is a fact about the run
    // rather than a person editing the card — so on its own it does NOT bump
    // `updated_at`. That timestamp is the rail's liveness and, for a card in
    // `done`, the clock the archive sweep reads: writing the cost of a card
    // nobody touched must not give it another day on the board. (Same rule as
    // `project_meta`: a note about a project is not the project being edited.)
    if (patch.usage !== undefined) {
      const usageJson = patch.usage === null ? null : JSON.stringify(patch.usage);
      if (fields.length === 0) {
        this.db.run("UPDATE task SET usage_json = $usage WHERE id = $id", {
          $id: id,
          $usage: usageJson,
        } as never);
        return this.getTask(id);
      }
      fields.push("usage_json = $usage");
      values.$usage = usageJson;
    }
    if (fields.length === 0) return current;
    this.db.run(`UPDATE task SET ${fields.join(", ")}, updated_at = $now WHERE id = $id`, values as never);
    return this.getTask(id);
  }

  /**
   * Removes a card for good, with the one refusal that matters.
   *
   * A card in `doing` means a run is working it: deleting it would leave an
   * agent in a terminal with nothing pointing at what it is doing, and the
   * gateway's board read would silently stop showing it. So the lane is the
   * guard — move the card out (or close the session) first, then delete. There
   * is no undo, which is why this is a DELETE and not a `deleted` column: a
   * hidden card would still be counted by every reader that forgets to filter.
   *
   * `task_event` has no foreign key to `task`, so its rows are removed here
   * explicitly; leaving them would grow the table forever with rows pointing at
   * an id no reader can resolve.
   */
  deleteTask(id: string, runsSettled = false): "deleted" | "missing" | "active" {
    const current = this.getTask(id);
    if (!current) return "missing";
    // `doing` is refused unless the caller says the run it points at is settled.
    // Only the gateway can know that (it joins hc's live terminal), so the fact
    // arrives as a claim, and a claim that is wrong costs a card — which is why
    // the lane is a refusal by default rather than a warning.
    if (current.state === "doing" && !runsSettled) return "active";
    this.db.run("DELETE FROM task_event WHERE task_id = ?", [id]);
    this.db.run("DELETE FROM task WHERE id = ?", [id]);
    return "deleted";
  }

  private nextTaskPosition(projectId: ProjectId, state: TaskState): number {
    const row = this.db
      .query<{ next: number | null }, [string, string]>(
        "SELECT MAX(position) + 1 AS next FROM task WHERE project_id = ? AND state = ?",
      )
      .get(projectId, state);
    return row?.next ?? 0;
  }

  listProjects(): Project[] {
    return this.db
      .query<Record<string, string | number | null>, []>("SELECT * FROM project ORDER BY name")
      .all()
      .map(toProject);
  }

  getProject(id: ProjectId): Project | null {
    const row = this.db.query("SELECT * FROM project WHERE id = ?").get(id);
    if (!row) return null;
    const project = toProject(row as Record<string, string | number | null>);
    // `notes` is a view of the newest note row, not a column: after schema v8
    // the column is empty on every project, and a reader that still asks for
    // `Project.notes` must get the note a person would call "the notes" rather
    // than null. The oldest of the newest — one query, no ordering guess.
    const newest = this.db
      .query<{ body: string | null }, [string]>(
        "SELECT body FROM project_meta WHERE project_id = ? AND type = 'note' ORDER BY position DESC, created_at DESC, rowid DESC LIMIT 1",
      )
      .get(project.id);
    return { ...project, notes: newest?.body ?? null };
  }

  /** Which machines this project may be placed on right now. */
  place(project: Project, machines: Machine[] = this.listMachines()): Placement {
    return rankPlacement(project.policy, machines);
  }

  // -- workspaces -----------------------------------------------------------

  /**
   * Add a space: a machine and the folder this project lives in on it.
   *
   * Returns a refusal rather than throwing, because every reason here is one a
   * person can act on (`invalid_path` says which rule, `anchor_project` says
   * why the project cannot have a second folder) and the route maps them to
   * statuses. The first space of a project is its default; a second one is
   * related until a person says otherwise.
   */
  addSpace(input: {
    projectId: ProjectId;
    machineId: MachineId;
    path: string;
    branch?: string;
    note?: string | null;
    isDefault?: boolean;
  }): { ok: true; space: Workspace } | { ok: false; error: string; detail: string } {
    const project = this.getProject(input.projectId);
    if (!project) {
      return { ok: false, error: 'project_not_found', detail: `no project "${input.projectId}"` };
    }
    const machineId = String(input.machineId ?? '').trim();
    if (!this.listMachines().some((machine) => machine.id === machineId)) {
      return { ok: false, error: 'unknown_machine', detail: `no machine "${machineId}"` };
    }
    const spaces = this.listWorkspaces(input.projectId);
    // The anchor of a repo-less project is the only copy of the work, and the
    // policy already forbids every other machine for exactly that reason. A
    // second folder here is how a tree gets split in two.
    if (project.anchor === 'workspace' && spaces.length > 0) {
      return {
        ok: false,
        error: 'anchor_project',
        detail:
          'this project\'s checkout is the only copy of its work, so it lives in exactly one place — promote it to a repo to add spaces',
      };
    }
    const path = String(input.path ?? '').trim();
    if (!path) {
      return { ok: false, error: 'invalid_path', detail: 'a space needs a folder on that machine' };
    }
    const pathError = validateSpacePath(path, this.listWorkspaces().map((space) => space.path));
    if (pathError) return { ok: false, error: 'invalid_path', detail: pathError };
    const note = (input.note ?? '').trim();
    if (note.length > MAX_SPACE_NOTE) {
      return {
        ok: false,
        error: 'note_too_long',
        detail: `a note is at most ${MAX_SPACE_NOTE} characters`,
      };
    }
    if (spaces.length >= MAX_SPACES_PER_PROJECT) {
      return {
        ok: false,
        error: 'too_many_spaces',
        detail: `this project already has ${MAX_SPACES_PER_PROJECT} spaces — remove one first`,
      };
    }
    const space = this.createPlacementWorkspace({
      id: `w_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      projectId: input.projectId,
      machineId,
      path,
      branch: String(input.branch ?? '').trim() || project.defaultBranch,
      state: 'ready',
      note: note === '' ? null : note,
      // `false` is not a request — a project's first space is its default and a
      // later one is related until somebody says otherwise.
      isDefault: input.isDefault === true ? true : undefined,
    });
    return { ok: true, space };
  }

  createWorkspace(workspace: {
    id: WorkspaceId;
    projectId: ProjectId;
    machineId: MachineId;
    path: string;
    branch: string;
  }): Workspace {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO workspace (id, project_id, machine_id, path, branch, revision, state, run_id, created_at, last_seen_at)
         VALUES ($id, $project, $machine, $path, $branch, NULL, 'provisioning', NULL, $now, $now)`,
      )
      .run({
        $id: workspace.id,
        $project: workspace.projectId,
        $machine: workspace.machineId,
        $path: workspace.path,
        $branch: workspace.branch,
        $now: now,
      });
    return {
      ...workspace,
      revision: null,
      state: "provisioning",
      runId: null,
      createdAt: now,
      lastSeenAt: now,
    };
  }

  setWorkspaceState(id: WorkspaceId, state: WorkspaceState, patch: { runId?: RunId | null; revision?: string | null } = {}): void {
    this.db
      .query(
        `UPDATE workspace SET state = $state,
           run_id = COALESCE($run, run_id),
           revision = COALESCE($revision, revision),
           last_seen_at = $now
         WHERE id = $id`,
      )
      .run({
        $id: id,
        $state: state,
        $run: patch.runId ?? null,
        $revision: patch.revision ?? null,
        $now: Date.now(),
      });
  }

  listWorkspaces(projectId?: ProjectId): Workspace[] {
    // Creation order, tie-broken by rowid: two spaces added in one breath share a
    // millisecond, and "the oldest" is a rule the delete path keys on.
    const rows = projectId
      ? this.db.query("SELECT * FROM workspace WHERE project_id = ? ORDER BY created_at, rowid").all(projectId)
      : this.db.query("SELECT * FROM workspace ORDER BY created_at, rowid").all();
    return rows.map((row) => toWorkspace(row as Record<string, string | number | null>));
  }

  // -- runs -----------------------------------------------------------------

  createRun(run: {
    id: RunId;
    workspaceId: WorkspaceId;
    machineId: MachineId;
    coordinate: Run["coordinate"];
    argv: string[];
    cwd: string;
  }): Run {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO run (id, workspace_id, machine_id, state, coordinate, argv, cwd, exit_code, started_at, last_seen_at)
         VALUES ($id, $workspace, $machine, 'starting', $coordinate, $argv, $cwd, NULL, $now, $now)`,
      )
      .run({
        $id: run.id,
        $workspace: run.workspaceId,
        $machine: run.machineId,
        $coordinate: JSON.stringify(run.coordinate),
        $argv: JSON.stringify(run.argv),
        $cwd: run.cwd,
        $now: now,
      });
    return {
      ...run,
      state: "starting",
      exitCode: null,
      startedAt: now,
      lastSeenAt: now,
    };
  }

  setRunState(id: RunId, state: RunState, exitCode: number | null = null): void {
    this.db
      .query("UPDATE run SET state = $state, exit_code = $code, last_seen_at = $now WHERE id = $id")
      .run({ $id: id, $state: state, $code: exitCode, $now: Date.now() });
  }

  getRun(id: RunId): Run | null {
    const row = this.db.query("SELECT * FROM run WHERE id = ?").get(id);
    return row ? toRun(row as Record<string, string | number | null>) : null;
  }

  listRuns(): Run[] {
    return this.db
      // Newest first: this is the "what is running now" list, and a run that
      // just started is the one an operator is waiting on.
      .query("SELECT * FROM run ORDER BY started_at DESC")
      .all()
      .map((row) => toRun(row as Record<string, string | number | null>));
  }

  // -- the read API the watchtower gateway consumes -------------------------

  projectViews(): ProjectView[] {
    const runs = new Map(this.listRuns().map((run) => [run.id, toRunView(run)]));
    const byProject = new Map<ProjectId, WorkspaceView[]>();

    for (const workspace of this.listWorkspaces()) {
      const view: WorkspaceView = {
        ...workspace,
        run: workspace.runId ? (runs.get(workspace.runId) ?? null) : null,
      };
      const list = byProject.get(workspace.projectId) ?? [];
      list.push(view);
      byProject.set(workspace.projectId, list);
    }

    // Everything the details tab carries travels with the project: it is one
    // read, not four, and a picture's bytes are never in it.
    const metaByProject = this.groupBy(
      this.db
        .query<Row, []>(
          "SELECT id, project_id, type, label, body, group_id, mime, bytes, position, created_at, updated_at FROM project_meta ORDER BY type, position, created_at, rowid",
        )
        .all()
        .map(toMeta),
      "projectId",
    );

    return this.listProjects().map((project) => {
      const meta = metaByProject.get(project.id) ?? [];
      return {
        ...project,
        // `notes` is the newest note, because that is the one a reader that
        // predates `meta` thinks it is editing.
        notes: meta.filter((row) => row.type === "note").at(-1)?.body ?? null,
        workspaces: byProject.get(project.id) ?? [],
        meta,
        // Derived, never stored: one list is the truth and these two are the
        // shapes a peer from before schema v8 reads.
        links: meta.filter((row) => row.type === "link").map(toLinkView),
        images: meta.filter((row) => row.type === "image").map(toImageView),
      };
    });
  }

  private groupBy<T extends { projectId: ProjectId }>(rows: T[], key: "projectId"): Map<ProjectId, T[]> {
    const grouped = new Map<ProjectId, T[]>();
    for (const row of rows) {
      const list = grouped.get(row[key]) ?? [];
      list.push(row);
      grouped.set(row[key], list);
    }
    return grouped;
  }

  runViews(): RunView[] {
    return this.listRuns().map(toRunView);
  }

  /**
   * Projects plus the placement each policy allows right now. The HTTP layer's
   * only job is to serialise this; the policy stays deterministic and testable
   * here rather than in a route handler.
   */
  projectFleetViews(): ProjectFleetView[] {
    const machines = this.listMachines();
    return this.projectViews().map((project) => ({
      ...project,
      placement: toPlacementView(this.place(project, machines)),
    }));
  }
}

function toPlacementView(placement: Placement): PlacementView {
  return {
    ranked: placement.ranked.map((machine) => machine.id),
    rejected: placement.rejected.map(({ machineId, reason }) => ({
      machineId,
      reason: describeRejection(reason),
    })),
  };
}

function toRunView(run: Run): RunView {
  return {
    id: run.id,
    state: run.state,
    argv: run.argv,
    startedAt: run.startedAt,
    lastSeenAt: run.lastSeenAt,
    exitCode: run.exitCode,
  };
}

type Row = Record<string, string | number | null>;

export const TASK_STATES: TaskState[] = ["backlog", "ready", "doing", "review", "done"];

/**
 * How long a card may sit in `done` before it leaves the board.
 *
 * A day is the boundary a person already thinks in: work merged yesterday is
 * still worth seeing, work merged on Monday is history. It is deliberately not
 * configurable per project — the board is one habit, and a second clock is how
 * two cards in the same lane stop being comparable.
 */
export const TASK_ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Which side of the archive line a read wants. Default: the board's side. */
export type TaskArchiveFilter = "exclude" | "only" | "all";

function toTask(row: Row): Task {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    brief: String(row.brief ?? ""),
    acceptance: row.acceptance === null ? null : String(row.acceptance),
    branch: row.branch === null ? null : String(row.branch),
    state: String(row.state) as TaskState,
    blockedReason: row.blocked_reason === null ? null : String(row.blocked_reason),
    machineId: row.machine_id === null ? null : String(row.machine_id),
    cwd: row.cwd === null ? null : String(row.cwd),
    sessionId: row.session_id === null ? null : String(row.session_id),
    proposedBy:
      row.proposed_by === null || row.proposed_by === undefined ? null : String(row.proposed_by),
    prUrl: row.pr_url === null ? null : String(row.pr_url),
    position: Number(row.position),
    createdAt: Number(row.created_at) as EpochMs,
    updatedAt: Number(row.updated_at) as EpochMs,
    archivedAt: row.archived_at === null || row.archived_at === undefined ? null : Number(row.archived_at),
    usage: readUsageJson(row.usage_json),
  };
}

/**
 * A card's recorded cost, read back defensively.
 *
 * A row written by a newer build (or a hand edit) must not crash a board read,
 * so a value without the two facts a cost line needs — tokens and money — reads
 * as "not recorded". `normaliseUsage` in the gateway is the fuller reader; this
 * only has to be able to tell usage from something else.
 */
function readUsageJson(value: unknown): Task["usage"] {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (typeof row.totalTokens !== "number" || typeof row.costUsd !== "number") return null;
    return parsed as Task["usage"];
  } catch {
    return null;
  }
}

function toProject(row: Row): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    anchor: String(row.anchor) === 'workspace' ? 'workspace' : 'repo',
    repo: row.repo === null ? null : String(row.repo),
    defaultBranch: String(row.default_branch ?? 'main'),
    policy: JSON.parse(String(row.policy ?? '{}')) as Project['policy'],
    needs: JSON.parse(String(row.needs ?? '[]')) as string[],
    state: row.state === 'archived' ? 'archived' : 'active',
    notes: row.notes === null ? null : String(row.notes),
    createdAt: Number(row.created_at) as EpochMs,
    updatedAt: Number(row.updated_at) as EpochMs,
    ...(row.legacy_id === null || row.legacy_id === undefined
      ? {}
      : { legacyId: String(row.legacy_id) }),
  };
}

function toMeta(row: Row): ProjectMeta {
  const type = String(row.type);
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    type: (PROJECT_META_TYPES.includes(type as ProjectMetaType) ? type : "note") as ProjectMetaType,
    label: row.label === null || row.label === undefined ? null : String(row.label),
    body: row.body === null || row.body === undefined ? null : String(row.body),
    // A file written before v12 has no column; `migrate()` adds it, so a null
    // here is a lone image that belongs to no entry — never an error.
    groupId: row.group_id === null || row.group_id === undefined ? null : String(row.group_id),
    mime: row.mime === null || row.mime === undefined ? null : String(row.mime),
    bytes: row.bytes === null || row.bytes === undefined ? null : Number(row.bytes),
    position: Number(row.position ?? 0),
    createdAt: Number(row.created_at) as EpochMs,
    updatedAt: Number(row.updated_at ?? row.created_at) as EpochMs,
  };
}

// The two shapes a peer from before schema v8 reads, derived from `meta` rows
// rather than stored: `links` and `images` on `ProjectView`.
function toLinkView(row: ProjectMeta): ProjectLink {
  return {
    id: row.id,
    projectId: row.projectId,
    label: row.label ?? row.body ?? "",
    url: row.body ?? "",
    position: row.position,
    createdAt: row.createdAt,
  };
}

function toImageView(row: ProjectMeta): ProjectImage {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.label ?? "image",
    mime: row.mime ?? "application/octet-stream",
    bytes: row.bytes ?? 0,
    createdAt: row.createdAt,
  };
}

function toWorkspace(row: Row): Workspace {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    machineId: String(row.machine_id),
    path: String(row.path),
    branch: String(row.branch),
    revision: row.revision === null ? null : String(row.revision),
    state: String(row.state) as WorkspaceState,
    runId: row.run_id === null ? null : String(row.run_id),
    // A file written before v7 has neither column; `migrate()` adds them, so a
    // null here is a space with no note and `0` is "not the default" — never an
    // error, because a row is allowed to be neither.
    note: row.note === null || row.note === undefined ? null : String(row.note),
    isDefault: Number(row.is_default ?? 0) === 1,
    createdAt: Number(row.created_at) as EpochMs,
    lastSeenAt: Number(row.last_seen_at) as EpochMs,
  };
}

function toRun(row: Row): Run {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    machineId: String(row.machine_id),
    state: String(row.state) as RunState,
    coordinate: JSON.parse(String(row.coordinate)) as Run["coordinate"],
    argv: JSON.parse(String(row.argv)) as string[],
    cwd: String(row.cwd),
    exitCode: row.exit_code === null ? null : Number(row.exit_code),
    startedAt: Number(row.started_at) as EpochMs,
    lastSeenAt: Number(row.last_seen_at) as EpochMs,
  };
}

/** Split a schema file into statements: sqlite3 cannot run several at once. */
function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*(?:\n|$)/)
    .map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}
