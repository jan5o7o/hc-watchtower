// The seam — one copy, in the monorepo, for both processes.
//
// Two processes share these shapes:
//   the store (@watchtower/store) — truth about projects, placements, runs, durable sessions
//   the watchtower gateway    — a cache of herdr, plus the fleet UI
//
// Rules that keep the seam honest:
//   * JSON only, no Date objects, no class instances. Epoch milliseconds are numbers.
//   * Bump CONTRACT_VERSION whenever a shape changes in a way an older peer
//     cannot read. The gateway does NOT import the constant at runtime: it ships
//     as a flat tarball with no node_modules, so it keeps its own copy and
//     compares it against the store's `GET /health` at boot.
//   * The gateway imports this file as `import type` only, so a card route can
//     never depend on this package at runtime and the release stays flat.
//   * Nothing here mentions supervisor IDs as identity. Backend coordinates live in
//     RunCoordinate and are opaque to everything outside the supervisor adapter.

export const CONTRACT_VERSION = 4;

export type EpochMs = number;
export type MachineId = string;
/**
 * A project's identity, and the *only* thing that addresses one.
 *
 * The store assigns it (`INTEGER PRIMARY KEY AUTOINCREMENT`, serialised as a
 * string: `"7"`), so it is stable forever and says nothing about the project.
 * It used to be derived from the name (`p_etch`), which made renaming a project
 * either a broken link or a lie about what the id was — every card, workspace,
 * session and URL keyed on it. Nothing may parse an id, order by it as text, or
 * rebuild one from a name.
 */
export type ProjectId = string;
export type WorkspaceId = string;
export type RunId = string;

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

/**
 * `herdr-core` (`hc`) and `tmux` are supervisors: they own a long-lived
 * process and can report on it later. `ssh` alone is not a supervisor — it can
 * run a short command and nothing else — so a machine is always reachable by
 * SSH and may additionally offer a supervisor.
 *
 * `herdr-core` replaced the older `herdr` multiplexer (DESIGN.md D9): one core
 * owns the terminals and dials the other machines, so a supervisor call no
 * longer has to be an SSH hop to the machine that runs the program.
 */
export type SupervisorKind = "herdr-core" | "tmux";

export interface Machine {
  id: MachineId;
  label: string;
  /** SSH target, e.g. `host.example` or `user@machine-a.local`. */
  target: string;
  /**
   * Declared capabilities, matched against PlacementPolicy.require.
   * Examples: "linux", "apple", "arm64", "xcode", "gpu", "always-on", "bun".
   */
  tags: string[];
  supervisor: SupervisorKind;
  /**
   * This machine's name in the hc core's machine list — what `hc run --on`
   * takes and what a `mini/t7` address is qualified with. It is a name the
   * operator chose in `hc machine add`, not the SSH target and not `label`.
   * Null or absent means "the core's own machine": no `--on`, no prefix.
   */
  hcMachine?: string | null;
}

// ---------------------------------------------------------------------------
// Projects — truth, owned here, never reconciled from anywhere
// ---------------------------------------------------------------------------

/**
 * A placement policy is a *constraint on where a workspace may be created*,
 * not a single home for the project. One repo can be live on a server for dev
 * and on the mini for an iOS build at the same time.
 */
export interface PlacementPolicy {
  /** Machine ids in preference order. Empty means "any machine that qualifies". */
  prefer: MachineId[];
  /** Tags a machine must declare to be eligible. */
  require: string[];
  /** Machine ids that are never eligible, whatever else says otherwise. */
  forbid: MachineId[];
}

export interface Project {
  id: ProjectId;
  /**
   * Display name, e.g. "etch". Editable (`ProjectPatch.name`), unique, and
   * never an address: two projects cannot share it, and nothing may resolve a
   * project *by* it.
   */
  name: string;
  /**
   * What anchors this project's work.
   * 'repo' — the canonical copy is on GitHub; any workspace can be rebuilt from it.
   * 'workspace' — the checkout on one machine is the ONLY copy; repo is NULL.
   */
  anchor: 'repo' | 'workspace';
  /**
   * GitHub slug, e.g. "jan5o7o/etch". NULL when anchor='workspace'.
   * See DESIGN.md D6 — relaxed: a project may be created before the repo exists.
   */
  repo: string | null;
  defaultBranch: string;
  policy: PlacementPolicy;
  /** Free-form requirements for humans and the model, e.g. ["needs Xcode 16"]. */
  needs: string[];
  state: "active" | "archived";
  /**
   * The project's newest note, as a convenience for a peer that predates
   * `ProjectMeta` — the notes themselves are `meta` rows of type `note`, and
   * this is a view of the newest of them, never a second copy. Reads still carry
   * it; nothing writes it directly.
   */
  notes: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
  /**
   * The id this project had before ids were auto-assigned (`p_etch`), and null
   * for everything created since.
   *
   * It exists for exactly one job: a consumer that wrote the old id down before
   * the change (the gateway's `session.project_id` and `custodian_log.project_id`)
   * rewrites those rows against it once, so a renumbering does not silently
   * orphan every session of every existing project. Nothing may *key* on it, and
   * it never replaces `id` in a URL.
   */
  legacyId?: ProjectId | null;
}

/**
 * Fields a PATCH /projects/:id may update: the record's editable parts.
 */
export interface ProjectPatch {
  /**
   * Rename the project. The id does not change — that is the point of the id
   * being assigned rather than derived — so a rename breaks no link, no card, no
   * workspace and no session. Refused when another project already has the name.
   */
  name?: string;
  /** Promote a workspace-anchored project to a repo-anchored one. */
  repo?: string;
  defaultBranch?: string;
  /**
   * Deprecated: notes are `ProjectMeta` rows, several to a project. Kept so a
   * peer that predates the table can still save its one field — the store writes
   * it to the newest note row (`null` empties that row) rather than to a column,
   * which is why the read's `notes` and this always agree.
   */
  notes?: string | null;
  /** Where the project may be placed. Empty `prefer` means "any eligible". */
  policy?: { prefer: string[]; require: string[]; forbid: string[] };
  /**
   * Archive or restore a project. A flag on the project's own record, not a
   * shutdown: nothing is stopped, no workspace moves, and every read still
   * reports it — the watchtower's lists use it to keep settled projects out of
   * the way. `Project.state` has carried both values since contract 4; this is
   * the write that sets it, and an older store refuses it with a 400 rather than
   * ignoring it, so there is no silent half-archive and no version bump.
   */
  state?: Project["state"];
}


/**
 * A labelled URL a project points at: its dashboard, a design doc, the PR that
 * started it, the page its owner reads.
 *
 * Owned by the store for the same reason the project is: stage and prod read one
 * board, so a link added on one host has to be a link on the other. Since schema
 * v7 a link is a `ProjectMeta` row of type `link`; this shape is kept as a view
 * of those rows for a peer that predates the table, and nothing writes it.
 */
export interface ProjectLink {
  id: string;
  projectId: ProjectId;
  /** What the link says. Defaults to the URL when a person typed only that. */
  label: string;
  /** Absolute URL: http, https or mailto. A bare host gets https:// added. */
  url: string;
  /** Order in the list; appended at the end when added. */
  position: number;
  createdAt: EpochMs;
}

/**
 * A screenshot or diagram on a project's page.
 *
 * The bytes live in this database rather than in a file beside it: a file would
 * be a second thing to back up, a second thing to keep in step between hosts,
 * and a path a caller could walk out of. Reads carry the metadata only — the
 * bytes are served by `GET /projects/<id>/meta/<metaId>/data`, so the project
 * read stays one small JSON body however many screenshots a project has.
 *
 * Since schema v7 this is a *view* of `ProjectMeta` rows of type `image`, kept
 * so a peer that predates that table still reads the shapes it knew. Nothing
 * writes it, and `meta` is the list to read.
 */
export interface ProjectImage {
  id: string;
  projectId: ProjectId;
  /** The file name as uploaded: shown under the thumbnail, used as its alt. */
  name: string;
  /** One of `image/png`, `image/jpeg`, `image/webp`, `image/gif`. */
  mime: string;
  /** Size of the stored bytes, for the row's meta line. */
  bytes: number;
  createdAt: EpochMs;
}

/**
 * What a project's details tab carries besides its record: a note, a link, an
 * image, or an image entry's `group`. One table and one row shape for all four,
 * because they are the same kind of thing — something a person adds to a project
 * page, more than one of them, each removable on its own — and one table per kind
 * meant copies of the same ordering, cascading and cap logic.
 *
 * They are *multiple* by design: a project has several notes (what it is for,
 * what happened last week, the gotcha), several links and several screenshots.
 * The record itself (`Project`) stays one row with one value per column.
 *
 * `group` is the images card's *entry*: a description (and an optional title)
 * with one or more pictures under it, because three cropped views of one screen
 * are one thing to read. It has no bytes and no `mime`; the pictures name it in
 * `groupId`. An image without one is the lone screenshot it always was.
 *
 * None of these is the project being edited: adding a note does not bump
 * `Project.updatedAt`, which the rail reads as "when this was worked on".
 */
export type ProjectMetaType = "note" | "link" | "image" | "group";

export interface ProjectMeta {
  id: string;
  projectId: ProjectId;
  type: ProjectMetaType;
  /**
   * A note's title (optional — a note without one is still a note), a link's
   * label, an image's file name. Null only for an untitled note.
   */
  label: string | null;
  /**
   * A note's markdown, a link's absolute URL (http, https or mailto; a bare host
   * gets `https://` added), an entry's description. Null for an image, whose
   * bytes are separate and never travel in a read, and null for an entry nobody
   * described.
   */
  body: string | null;
  /**
   * Image only: the `group` row this picture belongs to. Null is a lone image —
   * which is what every picture added before entries existed is — never an
   * error. Additive on contract 4, so a store that predates it omits the field.
   */
  groupId?: string | null;
  /** Image only: one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`. */
  mime: string | null;
  /** Image only: the stored size, for the row's meta line. */
  bytes: number | null;
  /** Order within its own type; a new row is appended at the end. */
  position: number;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}

// ---------------------------------------------------------------------------
// Workspaces — one live placement of a project on one machine
// ---------------------------------------------------------------------------

export type WorkspaceState = "provisioning" | "ready" | "live" | "draining" | "archived";

export interface Workspace {
  id: WorkspaceId;
  projectId: ProjectId;
  machineId: MachineId;
  /** Absolute path to the checkout (usually a git worktree) on that machine. */
  path: string;
  branch: string;
  /** Commit currently checked out, when known. */
  revision: string | null;
  state: WorkspaceState;
  /** The run this workspace is kept alive by, if any. */
  runId: RunId | null;
  /**
   * What this space is for, in the owner's words ("iOS build", "old tree, read
   * only"). Optional and additive on contract 4: a store that predates it omits
   * the field, which a reader must read as "no note" rather than as an error.
   */
  note?: string | null;
  /**
   * The one space a session starts in. At most one workspace per project carries
   * it; additive on contract 4, and a reader that does not find it falls back to
   * the newest space, which is what "the default" meant before it was a choice.
   */
  isDefault?: boolean;
  createdAt: EpochMs;
  lastSeenAt: EpochMs;
}

// ---------------------------------------------------------------------------
// Runs — a supervised process, referenced by handle, never by pid
// ---------------------------------------------------------------------------

export type RunState = "starting" | "running" | "exited" | "lost";

/**
 * The backend's coordinate for one run. Deliberately loose: each supervisor
 * fills in the fields it has. Nothing outside an adapter may branch on these —
 * that is what keeps the supervisor replaceable.
 */
export interface RunCoordinate {
  supervisor: SupervisorKind;
  /** Our name for the run: stable, ours, e.g. "pw-01j8y2". */
  name: string;
  /** tmux session, for the fallback supervisor. */
  session?: string;
  /**
   * The hc terminal address: `t7` on the core's own machine, `mini/t7` on an
   * added one. Addressable as is — that is why it is stored instead of a pid.
   */
  terminal?: string;
}

export interface Run {
  id: RunId;
  workspaceId: WorkspaceId;
  machineId: MachineId;
  state: RunState;
  coordinate: RunCoordinate;
  argv: string[];
  cwd: string;
  /** Null while running, set once the supervisor reports an exit. */
  exitCode: number | null;
  startedAt: EpochMs;
  lastSeenAt: EpochMs;
}

export interface RunStatus {
  state: RunState;
  exitCode: number | null;
  /** Human-readable reason for `lost`, e.g. "pane gone after reboot". */
  detail?: string;
}

// ---------------------------------------------------------------------------
// The supervisor contract
// ---------------------------------------------------------------------------

export interface StartSpec {
  /**
   * Our stable name for the run; becomes the tmux session name and the hc
   * terminal name. hc's charset is narrower than ours (1-32 of `a-z 0-9 - _`,
   * starting with a letter or digit), so the adapter sanitises it.
   */
  name: string;
  cwd: string;
  argv: string[];
  env?: Record<string, string>;
}

/**
 * A supervisor owns a long-lived process. Implementations live in src/adapters/.
 * `start` returns a coordinate, not a pid: a pid is useless after a reboot, a
 * handle can be re-resolved or declared lost.
 */
export interface WorkspaceSupervisor {
  readonly kind: SupervisorKind;
  start(spec: StartSpec): Promise<RunCoordinate>;
  status(coordinate: RunCoordinate): Promise<RunStatus>;
  logs(coordinate: RunCoordinate, opts?: { tail?: number }): Promise<string>;
  stop(coordinate: RunCoordinate): Promise<void>;
  /** The one-line command a human pastes to watch it live. */
  attachHint(coordinate: RunCoordinate): string;
}

// ---------------------------------------------------------------------------
// The read-only view the gateway consumes
// ---------------------------------------------------------------------------

/** Run as the fleet UI needs it: no coordinates, no cwd. */
export interface RunView {
  id: RunId;
  state: RunState;
  argv: string[];
  startedAt: EpochMs;
  lastSeenAt: EpochMs;
  exitCode: number | null;
}

export interface WorkspaceView extends Omit<Workspace, "path"> {
  /** Shown, not driven. The watchtower never opens a checkout itself. */
  path: string;
  run: RunView | null;
}

export interface ProjectView extends Project {
  workspaces: WorkspaceView[];
  /**
   * Everything the details tab shows besides the record — notes, links and
   * images, in the order they were added. One array, one row shape, one `type`:
   * these are the same kind of thing, and three arrays were three writers of the
   * same ordering and cap rule.
   *
   * Additive on contract 4 like the arrays below it: a store that predates the
   * table omits it, which a reader must read as "none" rather than as an error.
   */
  meta?: ProjectMeta[];
  /**
   * `meta` filtered by type, oldest first, kept for a peer that predates it.
   * A store that has the table derives both from it — one source of truth — and
   * a reader that knows `meta` should read that instead.
   */
  links?: ProjectLink[];
  images?: ProjectImage[];
}

/** What a `POST /projects/<id>/meta` may carry, per type. */
export type ProjectMetaInput =
  | { projectId: ProjectId; type: "note"; label?: string | null; body: string }
  | { projectId: ProjectId; type: "link"; label?: string | null; body: string }
  | { projectId: ProjectId; type: "group"; label?: string | null; body?: string | null }
  | {
      projectId: ProjectId;
      type: "image";
      label?: string | null;
      mime: string;
      data: Uint8Array;
      /** The entry this picture belongs to; omitted is a lone image. */
      groupId?: string | null;
    };

/** What a `PATCH /projects/<id>/meta/<id>` may change: the text, never the type. */
export interface ProjectMetaPatch {
  label?: string | null;
  body?: string | null;
}

/** What a policy allows right now, as the UI shows it: ranked, and why not. */
export interface PlacementView {
  ranked: MachineId[];
  rejected: Array<{ machineId: MachineId; reason: string }>;
}

/**
 * The projects endpoint's unit. Kept separate from ProjectView so a consumer
 * that does not care about placement (a run, a task) is not forced to compute
 * it, and so adding placement later did not change the meaning of ProjectView.
 */
export interface ProjectFleetView extends ProjectView {
  placement: PlacementView;
}

// ---------------------------------------------------------------------------
// Tasks — a project's board
// ---------------------------------------------------------------------------

/**
 * A card's column. `blocked` is deliberately not a state: it is a flag
 * (`blockedReason`) that can sit on any state, so a card waiting on a person
 * shows up in the same "needs me" queue as a failed run instead of hiding in a
 * lane nobody scans.
 */
export type TaskState = "backlog" | "ready" | "doing" | "review" | "done";

/**
 * What a run cost: the model it used, the tokens it spent and the money pi
 * estimated for them.
 *
 * It is recorded because the numbers are *not* derivable later: they live in pi's
 * session JSONL on the machine that ran the agent, and a cache reset, a deleted
 * checkout or a retired host takes them with it. A card that reached done is
 * finished work; what it cost is part of the record of that work.
 *
 * `costUsd` is pi's own per-message estimate (`usage.cost.total`), summed. It is
 * called estimated on purpose: the provider's price list is what pi multiplies
 * against, so the number is an answer to "roughly what did this cost", and
 * `estimated` says whether every message's cost came from the provider itself
 * (false) or was computed from its list (true).
 */
export interface RunUsage {
  /** `provider/model` of the last model the run used, or null if none recorded. */
  model: string | null;
  /** Every model the run used, in the order it switched to them. */
  models: string[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Thinking tokens, which pi counts separately from the visible output. */
  reasoningTokens: number;
  /** The total pi reported per message, summed (it includes input and output). */
  totalTokens: number;
  costUsd: number;
  /** True when the cost was computed from a price list rather than reported. */
  estimated: boolean;
  /** Completed assistant messages that carried usage — what the sums mean. */
  messages: number;
  /** When these numbers were read from the transcript (epoch ms). */
  readAt: EpochMs;
}

export interface Task {
  id: string;
  projectId: ProjectId;
  title: string;
  /**
   * What the agent is sent, verbatim. A card without scope + an executable
   * acceptance test cannot be finished, only argued about.
   */
  brief: string;
  /** The command that proves it: `bun test x`, `tsc --noEmit`, a URL. */
  acceptance: string | null;
  branch: string | null;
  state: TaskState;
  blockedReason: string | null;
  /** Where it was started, for the record. Placement stays on the project. */
  machineId: MachineId | null;
  cwd: string | null;
  sessionId: string | null;
  /**
   * The session that proposed this card, when an agent wrote it rather than a
   * person.
   *
   * Not `sessionId`, which is the run: a proposal has no run yet, and setting
   * `sessionId` would make `deriveRun` report a card nobody started as
   * "starting". Additive on contract 4.
   */
  proposedBy?: string | null;
  prUrl: string | null;
  position: number;
  createdAt: EpochMs;
  updatedAt: EpochMs;
  /**
   * When this card was taken off the board, or null while it is on it.
   *
   * A card that has sat in `done` for a day is archived automatically: the store
   * sweeps, because it is the one writer and the sweep must not depend on a
   * gateway being open. Archiving is a flag on the card, not a deletion — the
   * card, its brief and its session id stay exactly where they were, and the
   * archive page can restore one. The field is additive on contract 4, so a
   * reader that predates it reads every shape it knew.
   */
  archivedAt: EpochMs | null;
  /**
   * What the card's run cost, recorded by the gateway that could read the
   * transcript. Null while the card has never run, and absent on an older store.
   *
   * Additive on contract 4: a peer that predates it reads every shape it knew,
   * and a reader that does not find it must show nothing rather than zero —
   * "no record" and "it was free" are different facts.
   */
  usage?: RunUsage | null;
}

export interface TaskInput {
  projectId: ProjectId;
  title: string;
  brief?: string;
  acceptance?: string | null;
  branch?: string | null;
  state?: TaskState;
  position?: number;
  /** The session that proposed it (an agent), or absent for a person's card. */
  proposedBy?: string | null;
}

export interface TaskPatch {
  title?: string;
  brief?: string;
  acceptance?: string | null;
  branch?: string | null;
  state?: TaskState;
  blockedReason?: string | null;
  prUrl?: string | null;
  /** Set by whoever started the run: the agent's address, then pi's session. */
  machineId?: MachineId | null;
  cwd?: string | null;
  sessionId?: string | null;
  position?: number;
  /**
   * Take this card off the board, or put it back. `true` stamps `archivedAt`;
   * `false` clears it and counts as a touch, so a restored card gets its full
   * day in `done` again instead of being swept on the next read. Moving a card
   * out of `done` clears the flag too — an archived card is not hidden in a
   * lane nobody looks at.
   */
  archived?: boolean;
  /**
   * A run's cost, written by the gateway (only it can read a transcript).
   *
   * Deliberately not a person's edit: recording it does *not* bump `updatedAt`,
   * which this board reads as liveness and the archive sweep reads as "when it
   * reached done". Writing the cost of a card that is already in `done` must not
   * give it another day on the board.
   */
  usage?: RunUsage | null;
}

/**
 * What the gateway asks for. Read-only by construction: it renders the fleet and
 * never mutates the store's state.
 */
export interface WatchtowerReadApi {
  listProjects(): Promise<ProjectView[]>;
  listRuns(): Promise<RunView[]>;
  listTasks(projectId?: ProjectId): Promise<Task[]>;
}
