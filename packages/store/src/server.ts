// The HTTP surface the watchtower gateway reads. `docs/http-api.md` is the
// file implements; `contract.ts` is the shape it serialises.
//
// createApi() is pure with respect to the process: no env reads, no listener,
// no timers. `startServer()` in main.ts is the only place that touches those.
// That split is what lets the tests exercise every route without opening a
// port, and it keeps the gateway's one upstream dependency a plain function
// (DESIGN.md D4 — one writer; everyone else reads over the API).

import { CONTRACT_VERSION, type Machine, type MachineId, type ProjectId } from "../contract";
import {
  TASK_STATES,
  REPO_REGEX,
  MAX_NAME,
  MAX_IMAGE_BYTES,
  MAX_NOTE_BODY,
  MAX_GROUP_NOTE,
  MAX_SPACE_NOTE,
  IMAGE_MIMES,
  PROJECT_META_TYPES,
  validateSpacePath,
  type Registry,
} from "./registry";

export interface ApiOptions {
  /** Clock for uptimeMs. Injected so health is testable without timers. */
  now?: () => number;
  /**
   * The shared secret this port demands, or null for the loopback model.
   *
   * Injected rather than read from the environment here: `createApi` is pure
   * with respect to the process, which is what lets every route be tested
   * without a port and without a global.
   */
  token?: string | null;
  /** Constant-time comparison, injectable for the same reason. */
  tokenMatches?: (presented: string | null, expected: string | null) => boolean;
}

const SERVICE = "@watchtower/store";

// Every response carries both: JSON is the only representation, and a cached
// fleet is a lie about what is running right now.
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

/** 300 characters of one line: a human can act on it, a stack trace never ships. */
const MAX_DETAIL = 300;

export interface HealthBody {
  ok: boolean;
  service: string;
  contract: number;
  projects: number;
  runs: number;
  uptimeMs: number;
  /** Present only when `ok` is false: why the database did not answer. */
  detail?: string;
}

/**
 * A parsed create-project request. Repo is optional: when absent (and no repo
 * in the body), the project is workspace-anchored and needs machineId + path.
 */
interface NewProject {
  name: string;
  repo: string | null;               // null means workspace-anchored
  defaultBranch?: string;
  policy: { prefer: string[]; require: string[]; forbid: string[] };
  needs: string[];
  notes: string | null;
  /** For workspace-anchored projects: which machine the checkout lives on. */
  machineId?: MachineId;
  /** For workspace-anchored projects: absolute path of the checkout. */
  path?: string;
}

/**
 * Extended parsed result that may carry defaults the caller did not provide.
 * Returned on success so the caller can report which machine+path was chosen.
 */
type Parsed =
  | { ok: true; value: NewProject; defaults?: { machineId: MachineId; path: string } }
  | { ok: false; status: 400 | 409; error: string; detail?: string };

const BRANCH = /^[A-Za-z0-9._/-]+$/;

/**
 * A project name is a label, never an address: it may hold spaces and any other
 * printable character, because it is drawn in a header and a rail row rather
 * than resolved into a path or an id. It is only bounded and single-line — the
 * same rule an edit uses, so create and rename cannot disagree about what a
 * name is.
 */
function parseName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > MAX_NAME) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

// (The path rules moved to `validateSpacePath` in registry.ts — one validator
// for the anchor of a repo-less project and for a related space, so the two
// cannot drift. The registry owns workspaces; the route only serialises them.)

function strings(value: unknown, max: number, limit: number): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const text = entry.trim();
    if (!text || text.length > limit) return null;
    out.push(text);
  }
  return out;
}

/**
 * Derive a default path for a repo-less project from its name.
 * `~/projects/<slug>` where slug is the name lowercased, non-alnum → '-',
 * trimmed to 40 chars.
 */
function defaultPathFor(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `~/projects/${slug}`;
}

/**
 * Find the core's own machine from the registry: the machine whose hc_name is
 * NULL (meaning "the core's own machine"). Falls back to the first enabled
 * machine if none matches.
 */
function coreMachine(machines: Machine[]): Machine | null {
  const own = machines.find((m) => m.hcMachine === null || m.hcMachine === undefined);
  return own ?? machines[0] ?? null;
}

function parseNewProject(input: unknown, machines: Machine[]): Parsed {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, status: 400, error: "invalid_body", detail: "expected a JSON object" };
  }
  const body = input as Record<string, unknown>;

  const name = parseName(body.name);
  if (!name) {
    return {
      ok: false,
      status: 400,
      error: "invalid_name",
      detail: `name must be 1-${MAX_NAME} printable characters`,
    };
  }

  const repoRaw = body.repo;
  const hasRepo = repoRaw !== undefined && repoRaw !== null;
  const repo = hasRepo ? (typeof repoRaw === "string" ? repoRaw.trim() : "") : null;

  if (hasRepo && (!repo || repo.length > 200 || !REPO_REGEX.test(repo))) {
    return { ok: false, status: 400, error: "invalid_repo", detail: "repo must be owner/name" };
  }

  // Branch: when repo is present, default is 'main'; when workspace-anchored,
  // the default branch can be empty (no upstream branch), or a valid branch name.
  const defaultRepoBranch = hasRepo ? 'main' : '';
  const branchRaw = body.defaultBranch === undefined || body.defaultBranch === null
    ? defaultRepoBranch
    : body.defaultBranch;
  const defaultBranch = typeof branchRaw === "string" ? branchRaw.trim() : "";
  if (hasRepo && (!defaultBranch || defaultBranch.length > 120 || !BRANCH.test(defaultBranch))) {
    return { ok: false, status: 400, error: "invalid_branch", detail: "defaultBranch must be a branch name" };
  }
  if (!hasRepo && defaultBranch.length > 0 && (!BRANCH.test(defaultBranch) || defaultBranch.length > 120)) {
    return { ok: false, status: 400, error: "invalid_branch", detail: "defaultBranch must be a valid branch name or empty" };
  }

  const policyIn = body.policy;
  let prefer: string[] | null = [];
  let require: string[] | null = [];
  let forbid: string[] | null = [];
  if (policyIn !== undefined && policyIn !== null) {
    if (typeof policyIn !== "object" || Array.isArray(policyIn)) {
      return { ok: false, status: 400, error: "invalid_body", detail: "policy must be an object" };
    }
    const p = policyIn as Record<string, unknown>;
    prefer = strings(p.prefer, 64, 64);
    require = strings(p.require, 64, 64);
    forbid = strings(p.forbid, 64, 64);
    if (!prefer || !require || !forbid) {
      return { ok: false, status: 400, error: "invalid_body", detail: "policy lists must be arrays of short strings" };
    }
  }

  // A preferred machine that does not exist would silently never be chosen: the
  // policy would look satisfied while ranking nothing (D2 — silence is a bug).
  const known = new Set(machines.map((machine) => machine.id));
  const unknown = (prefer ?? []).find((id) => !known.has(id));
  if (unknown) {
    return { ok: false, status: 400, error: "unknown_machine", detail: `no machine "${unknown}"` };
  }

  const needs = strings(body.needs, 32, 120);
  if (!needs) return { ok: false, status: 400, error: "invalid_body", detail: "needs must be an array of strings" };

  const notesRaw = body.notes;
  const notes = notesRaw === undefined || notesRaw === null ? null : typeof notesRaw === "string" ? notesRaw.trim() : undefined;
  if (notes === undefined || (notes !== null && notes.length > MAX_NOTE_BODY)) {
    // A note is one row of `ProjectMeta` now, so it is bounded by the same cap
    // the note rows are: one rule, whether it arrives at creation or later.
    return { ok: false, status: 400, error: "invalid_body", detail: `notes must be a string under ${MAX_NOTE_BODY} characters` };
  }

  // ── Workspace-anchored: validate machineId + path ───────────────────
  if (!hasRepo) {
    const machineIdRaw = body.machineId;
    const pathRaw = body.path;

    // Default machine: the core's own machine (hc_name null/absent)
    const defaultMachine = coreMachine(machines);
    const machineId = typeof machineIdRaw === 'string' && machineIdRaw.trim()
      ? machineIdRaw.trim()
      : (defaultMachine?.id ?? '');

    if (!machineId) {
      return { ok: false, status: 400, error: "invalid_body", detail: "no machines available for workspace-anchored project" };
    }
    if (!known.has(machineId)) {
      return { ok: false, status: 400, error: "unknown_machine", detail: `no machine "${machineId}"` };
    }

    const defaultPath = defaultPathFor(name);
    const path = typeof pathRaw === 'string' && pathRaw.trim() ? pathRaw.trim() : defaultPath;

    // Path validation happens at workspace creation time (needs the workspace
    // list to check overlap), but we do the structural checks here.
    const pathError = validateSpacePath(path, []);
    if (pathError) {
      return { ok: false, status: 400, error: "invalid_path", detail: pathError };
    }

    // Build the forbid policy: forbid every machine *except* the chosen one.
    const otherMachines = machines
      .filter((m) => m.id !== machineId)
      .map((m) => m.id);

    return {
      ok: true,
      value: {
        name,
        repo: null,
        defaultBranch,
        policy: { prefer: [machineId], require: [], forbid: otherMachines },
        needs: needs ?? [],
        notes: notes === "" ? null : notes,
        machineId,
        path,
      },
      defaults: { machineId, path },
    };
  }

  // A repo project may also be created *from an existing folder*: the caller
  // knows where the checkout is, and recording it saves the first placement from
  // being re-derived.
  const placementMachine = typeof body.machineId === "string" ? body.machineId.trim() : "";
  const placementPath = typeof body.path === "string" ? body.path.trim() : "";
  if (placementMachine && !known.has(placementMachine)) {
    return { ok: false, status: 400, error: "unknown_machine", detail: `no machine "${placementMachine}"` };
  }

  return {
    ok: true,
    value: {
      name,
      repo,
      defaultBranch,
      policy: { prefer: prefer ?? [], require: require ?? [], forbid: forbid ?? [] },
      needs: needs ?? [],
      notes: notes === "" ? null : notes,
      ...(placementMachine && placementPath ? { machineId: placementMachine, path: placementPath } : {}),
    },
  };
}

export function createApi(
  registry: Registry,
  opts: ApiOptions = {},
): (req: Request) => Promise<Response> {
  const now = opts.now ?? Date.now;
  const expectedToken = opts.token ?? null;
  const tokenMatches = opts.tokenMatches ?? ((presented, expected) => !expected || presented === expected);
  // Captured once, not per request: uptime is time since this API came up.
  const startedAt = now();

  function health(): HealthBody {
    const uptimeMs = Math.max(0, Math.round(now() - startedAt));
    try {
      // Two cheap reads are the probe: health asks whether the truth is
      // readable, not whether the fleet is busy.
      return {
        ok: true,
        service: SERVICE,
        contract: CONTRACT_VERSION,
        projects: registry.listProjects().length,
        runs: registry.listRuns().length,
        uptimeMs,
      };
    } catch (error) {
      // A dead database reads as `ok: false`, not as an HTTP error. The gateway
      // renders its "watchtower unreachable" state from this body, and a
      // listener that answers the question is still answering (docs/http-api.md).
      return {
        ok: false,
        service: SERVICE,
        contract: CONTRACT_VERSION,
        projects: 0,
        runs: 0,
        uptimeMs,
        detail: detailOf(error),
      };
    }
  }

  /**
   * Reads the body, validates it, and writes one project.
   *
   * Deliberately not upsert: a name collision is answered with 409 and the
   * reason, never with an update. A project may already have workspaces and
   * runs, and silently rewriting its repo would make those a lie.
   */
  async function createOne(req: Request): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }

    const machines = registry.listMachines();
    const parsed = parseNewProject(input, machines);
    if (!parsed.ok) return json({ error: parsed.error, detail: parsed.detail }, parsed.status);

    const projects = registry.listProjects();
    if (projects.some((project) => project.name === parsed.value.name)) {
      return json({ error: "name_taken", detail: `a project named "${parsed.value.name}" already exists` }, 409);
    }

    const project = registry.createProject({
      name: parsed.value.name,
      anchor: parsed.value.repo === null ? 'workspace' : 'repo',
      repo: parsed.value.repo,
      defaultBranch: parsed.value.defaultBranch,
      policy: parsed.value.policy,
      needs: parsed.value.needs,
      notes: parsed.value.notes,
    });

    // Record the checkout when the caller named one: for a workspace-anchored
    // project it is the anchor, and for a repo project created *from an existing
    // folder* it is the first placement (no re-derivation later).
    let workspace = undefined;
    if (parsed.value.machineId && parsed.value.path) {
      const allPaths = registry.listWorkspaces().map((w) => w.path);
      // Re-validate path against all existing workspaces now that we are inside
      // the create transaction (much rarer path).
      const pathErr = validateSpacePath(parsed.value.path, allPaths);
      if (pathErr) {
        // This should not happen since we validated earlier, but if another
        // workspace was created in between, catch it.
        return json({ error: "invalid_path", detail: pathErr }, 400);
      }

      const wsId = `w_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      workspace = registry.createPlacementWorkspace({
        id: wsId,
        projectId: project.id,
        machineId: parsed.value.machineId,
        path: parsed.value.path,
        branch: parsed.value.defaultBranch ?? 'main',
        state: 'ready',
      });

      // Update policy to include the workspace row's machine in prefer
      // (already done in parseNewProject, but ensure consistency)
    }

    const response = { ...project, workspace: workspace ?? null };
    if (parsed.defaults) {
      (response as Record<string, unknown>).defaults = parsed.defaults;
    }
    return json(response, 201);
  }

  /**
   * Add one machine the fleet may place work on.
   *
   * Create-only, and idempotent for the *same* row. A machine id is what
   * `workspace.machine_id` and `task.machine_id` point at, so re-pointing one at
   * another host would move work that is already placed — a second registration
   * of an existing id with a different host is therefore a 409 that names the
   * row it would have replaced. Registering the same row twice is a 200 that
   * changed nothing, because a page retrying after a timeout is not asking for
   * an error.
   *
   * Who calls this: the gateway's machines page, when the hc core dials a
   * machine its own registry cannot label. Nothing here talks to a machine — a
   * row is a statement about where work *may* go, and whether the host answers
   * is the gateway's question, not this one's.
   */
  async function createMachine(req: Request): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) {
      return json(
        {
          error: "invalid_id",
          detail: "id must be 1-64 characters of a-z, A-Z, 0-9, _ or -, starting with a letter or a digit",
        },
        400,
      );
    }

    const label = body.label === undefined ? id : parseName(body.label);
    if (!label) return json({ error: "invalid_label", detail: `label must be 1-${MAX_NAME} printable characters` }, 400);

    // The column is NOT NULL: a machine without a way to reach it is still a
    // machine (the core dials it), but the row has to say something, so the
    // caller sends a target even when nothing on this host uses ssh.
    const target = typeof body.target === "string" ? body.target.trim() : "";
    if (!target || target.length > 200 || /[\u0000-\u001f\u007f]/.test(target)) {
      return json({ error: "invalid_target", detail: "target must be 1-200 printable characters (an ssh target)" }, 400);
    }

    const tags = strings(body.tags, 20, 32);
    if (!tags) return json({ error: "invalid_tags", detail: "tags must be at most 20 strings of at most 32 characters" }, 400);

    let hcMachine: string | null = null;
    if (body.hcMachine !== undefined && body.hcMachine !== null) {
      if (typeof body.hcMachine !== "string" || !body.hcMachine.trim() || body.hcMachine.trim().length > 64) {
        return json({ error: "invalid_hc_machine", detail: "hcMachine must be the core's own name for the machine" }, 400);
      }
      hcMachine = body.hcMachine.trim();
    }

    const supervisor = body.supervisor === undefined ? "herdr-core" : body.supervisor;
    if (supervisor !== "herdr-core" && supervisor !== "tmux") {
      return json({ error: "invalid_supervisor", detail: 'supervisor must be "herdr-core" or "tmux"' }, 400);
    }

    const wanted: Machine = { id, label, target, tags, supervisor, hcMachine };
    const existing = registry.listMachines().find((machine) => machine.id === id);
    if (existing) {
      // The *host* is what a row is: its core name, and how ssh reaches it. A
      // label is a display string and tags are capabilities the board's own
      // seeder may set (`xcode`, `arm64`), so a caller that agrees about the
      // host gets the row that is already here — refusing over a tag would block
      // registering a machine that is plainly the same machine.
      const sameHost = (existing.hcMachine ?? null) === hcMachine && existing.target === target;
      if (!sameHost) {
        return json(
          {
            error: "machine_exists",
            machine: existing,
            detail:
              `the board already has "${existing.id}" (${existing.label}` +
              `${existing.hcMachine ? `, hc ${existing.hcMachine}` : ""}) — a machine id is where work is placed, ` +
              "so it is not re-pointed; register this host under another id",
          },
          409,
        );
      }
      return json({ machine: existing, created: false }, 200);
    }

    registry.upsertMachine({ ...wanted, enabled: true });
    return json({ machine: wanted, created: true }, 201);
  }

  /**
   * Patch a project — the rename, promotion (workspace → repo anchor), the
   * record's editable fields, or `state: 'active' | 'archived'`.
   * Body accepts { name, repo, defaultBranch, notes, policy, state }.
   *
   * `name` is the only field here that a person edits from the project page
   * rather than from a board task, and it is deliberately a plain write: the id
   * does not move, so nothing that already points at this project has to be
   * told about the rename.
   */
  async function patchProject(req: Request, id: string): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;

    // `undefined` is "not provided"; a provided but unusable name is a 400 rather
    // than a silent no-op, which is the difference between a rename and a tap
    // that did nothing.
    let name: string | undefined;
    if (body.name !== undefined) {
      const parsed = parseName(body.name);
      if (!parsed) {
        return json({ error: "invalid_name", detail: `name must be 1-${MAX_NAME} printable characters` }, 400);
      }
      name = parsed;
    }

    const repo = typeof body.repo === "string" ? body.repo.trim() : undefined;
    const defaultBranch = typeof body.defaultBranch === "string" ? body.defaultBranch.trim() : undefined;
    const notes = body.notes === undefined ? undefined : body.notes === null ? null : String(body.notes);
    // A closed set, refused rather than coerced: `state: 'archive'` or true would
    // otherwise be a write that answers 200 and archives nothing.
    let state: 'active' | 'archived' | undefined;
    if (body.state !== undefined) {
      if (body.state !== 'active' && body.state !== 'archived') {
        return json(
          { error: "invalid_body", detail: 'state must be "active" or "archived"' },
          400,
        );
      }
      state = body.state;
    }
    let policy: { prefer: string[]; require: string[]; forbid: string[] } | undefined;
    if (body.policy !== undefined) {
      if (typeof body.policy !== "object" || body.policy === null || Array.isArray(body.policy)) {
        return json({ error: "invalid_body", detail: "policy must be an object" }, 400);
      }
      const raw = body.policy as Record<string, unknown>;
      const list = (value: unknown): string[] | null => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > 64) return null;
        if (!value.every((item) => typeof item === "string" && item.length <= 64)) return null;
        return value as string[];
      };
      const prefer = list(raw.prefer);
      const require = list(raw.require);
      const forbid = list(raw.forbid);
      if (!prefer || !require || !forbid) {
        return json({ error: "invalid_body", detail: "policy lists must be arrays of short strings" }, 400);
      }
      policy = { prefer, require, forbid };
    }

    if (
      name === undefined &&
      !repo &&
      !defaultBranch &&
      notes === undefined &&
      policy === undefined &&
      state === undefined
    ) {
      return json(
        { error: "invalid_body", detail: "provide name, repo/defaultBranch, notes, policy or state" },
        400,
      );
    }

    try {
      const result = registry.updateProject(id, { name, repo, defaultBranch, notes, policy, state });
      if (!result) return json({ error: "not_found", project: id }, 404);
      return json({ ...result.project, promoted: result.promoted }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'name_taken') {
        return json({ error: "name_taken", detail: "another project already has that name" }, 409);
      }
      if (message.includes('already repo-anchored') ||
          message.includes('repo must be') ||
          message.includes('cannot promote') ||
          message.includes('unknown project state')) {
        return json({ error: "invalid_body", detail: message }, 409);
      }
      return json({ error: "internal", detail: message }, 500);
    }
  }

  /**
   * Reads the body and writes one card.
   *
   * `projectId` is mandatory and must exist: a card belongs to a project, and a
   * card that belongs to nothing would be invisible on every board while still
   * being real. Position defaults to the end of its column.
   */
  async function createTask(req: Request): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;
    const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!projectId) return json({ error: "project_required", detail: "projectId is required" }, 400);
    if (!title) return json({ error: "title_required", detail: "title is required" }, 400);
    if (!registry.getProject(projectId)) {
      return json({ error: "project_not_found", detail: `no project "${projectId}"` }, 404);
    }
    const state = body.state === undefined ? "backlog" : String(body.state);
    if (!TASK_STATES.includes(state as never)) {
      return json({ error: "invalid_state", detail: `state must be one of ${TASK_STATES.join(", ")}` }, 400);
    }
    // Who asked for the card, when it was an agent: the gateway reads a session's
    // sentinel and posts the card with that session's id. It is provenance, not
    // the run — `sessionId` stays null until something is started.
    let proposedBy: string | null = null;
    if (body.proposedBy !== undefined && body.proposedBy !== null) {
      if (typeof body.proposedBy !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(body.proposedBy.trim())) {
        return json({ error: "invalid_proposed_by", detail: "proposedBy must be a session id" }, 400);
      }
      proposedBy = body.proposedBy.trim();
    }
    try {
      const task = registry.createTask({
        projectId,
        title: title.slice(0, 200),
        brief: typeof body.brief === "string" ? body.brief.slice(0, 8000) : "",
        acceptance: typeof body.acceptance === "string" ? body.acceptance.slice(0, 400) : null,
        branch: typeof body.branch === "string" ? body.branch.slice(0, 120) : null,
        state: state as never,
        position: typeof body.position === "number" ? body.position : undefined,
        proposedBy,
      });
      return json(task, 201);
    } catch (error) {
      return json({ error: "internal", detail: detailOf(error) }, 500);
    }
  }

  /**
   * Moves or edits one card. The gateway is the only caller of `start`, and it
   * reports the session it created here; everything else is the board itself.
   */
  async function patchTask(req: Request, id: string): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const key of ["title", "brief", "acceptance", "branch", "state", "blockedReason", "prUrl", "machineId", "cwd", "sessionId", "position"]) {
      if (body[key] === undefined) continue;
      patch[key] = body[key];
    }
    // Archiving is a flag on the card, never a lane. A non-boolean is refused
    // rather than coerced: `"false"` is a truthy string, and the one thing this
    // write must not do is archive a card somebody asked to restore.
    if (body.archived !== undefined) {
      if (typeof body.archived !== "boolean") {
        return json({ error: "invalid_body", detail: "archived must be true or false" }, 400);
      }
      patch.archived = body.archived;
    }
    // A run's cost, recorded by the gateway that could read the transcript. The
    // two numbers every reader draws are required, because a card that says
    // "cost" with no tokens or no money is worse than one that says nothing: a
    // half-written usage is refused, and `null` is how a record is cleared.
    if (body.usage !== undefined) {
      if (body.usage !== null) {
        if (typeof body.usage !== "object" || Array.isArray(body.usage)) {
          return json({ error: "invalid_body", detail: "usage must be an object or null" }, 400);
        }
        const usage = body.usage as Record<string, unknown>;
        if (typeof usage.totalTokens !== "number" || typeof usage.costUsd !== "number") {
          return json(
            { error: "invalid_body", detail: "usage needs numeric totalTokens and costUsd" },
            400,
          );
        }
      }
      patch.usage = body.usage;
    }
    try {
      const task = registry.updateTask(id, patch);
      if (!task) return json({ error: "not_found", task: id }, 404);
      return json(task, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("unknown task state")) {
        return json({ error: "invalid_state", detail: message }, 400);
      }
      return json({ error: "internal", detail: message }, 500);
    }
  }

  /**
   * DELETE /tasks/<id> — remove a card.
   *
   * 200 with the id it removed (not 204: every caller in this repo reads a JSON
   * body, and a card that vanished silently is indistinguishable from a request
   * that never arrived). 404 unknown, 409 while a run holds the card — the
   * registry owns that rule, this only names it.
   *
   * `?runs=settled` is the gateway saying the run behind a `doing` card has
   * stopped: this service cannot know (hc owns that fact), so it is told. Without
   * it, `doing` is refused even when the run is dead — a stale `doing` card is
   * moved out first, which is one extra click that keeps the refusal honest.
   */
  function removeOne(id: string, runsSettled: boolean): Response {
    const result = registry.deleteTask(id, runsSettled);
    if (result === "missing") return json({ error: "not_found", task: id }, 404);
    if (result === "active") {
      return json(
        {
          error: "task_active",
          task: id,
          detail: "this card is in `doing` — a run is working it. Move it out (or close its session) before deleting it.",
        },
        409,
      );
    }
    return json({ deleted: id }, 200);
  }

  // Routing is a table, not a regex chain: three paths, one verb each. Anything
  // not in here is a 404, and anything in here with another verb is a 405.
  const routes = new Map<string, () => unknown>([
    ["/health", health],
    // The fleet this board may place work on. Read by the gateway's machines
    // page (what the board already knows), written by `POST /machines`.
    ["/machines", () => registry.listMachines()],
    // Placement is computed by the registry (DESIGN.md D2), never here: the
    // route's only job is to serialise what the policy already decided.
    ["/projects", () => registry.projectFleetViews()],
    ["/runs", () => registry.runViews()],
  ]);

  /**
   * One thing to add to a project page: a note, a link, an image — or the entry
   * an image belongs to.
   *
   * Two body shapes on one route, told apart by the content type, because the
   * caller is either a browser posting a note (JSON) or a browser posting a
   * picture (the file's own bytes). A JSON body carries `{type, label?, body}`;
   * a raw `image/*` body is an image, with `?name=` for the file name and
   * `?group=` for the entry it is filed under (absent is a lone image).
   *
   * A raw body rather than multipart: the browser has the File already, and a
   * form-encoded wrapper would be a second way to lose the content type. The
   * type is checked against a closed set because this service is what a browser
   * will later be told to render — an `image/svg+xml` pretending to be a picture
   * is a script with a picture's extension.
   */
  async function createMeta(req: Request, projectId: ProjectId): Promise<Response> {
    const mime = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (IMAGE_MIMES.has(mime)) return await uploadImage(req, projectId, mime);

    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;
    const type = body.type;
    if (type !== "note" && type !== "link" && type !== "group") {
      return json(
        {
          error: "invalid_type",
          detail:
            'type must be "note", "link" or "group" — a picture is posted as its own image/* body',
        },
        400,
      );
    }
    try {
      const row = registry.createMeta({
        type,
        projectId,
        label: typeof body.label === "string" ? body.label : null,
        body: typeof body.body === "string" ? body.body : "",
      } as never);
      return json(row, 201);
    } catch (error) {
      return metaError(error, type);
    }
  }

  async function uploadImage(req: Request, projectId: ProjectId, mime: string): Promise<Response> {
    const declared = Number(req.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
      return json(
        { error: "image_too_large", detail: `images are capped at ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB` },
        413,
      );
    }
    let data: Uint8Array;
    try {
      data = new Uint8Array(await req.arrayBuffer());
    } catch {
      return json({ error: "invalid_body", detail: "could not read the image body" }, 400);
    }
    // `?name=` is the file name the browser had; it is only ever shown and used
    // as alt text, so a long or odd one is trimmed rather than refused. `?group=`
    // is the entry (a `group` row) this picture is filed under; the registry
    // refuses one that is not this project's, and absent is a lone image.
    const params = new URL(req.url).searchParams;
    const name = params.get("name")?.trim() || "image";
    const groupId = params.get("group")?.trim() || null;
    try {
      return json(registry.createMeta({ type: "image", projectId, label: name, mime, data, groupId }), 201);
    } catch (error) {
      return metaError(error, "image");
    }
  }

  /**
   * One refusal per row kind, naming the thing a person can do about it.
   *
   * `too_many_notes` and `too_many_links` are one family and `too_many_images`
   * another, but they are all "this page has enough of these" — the detail says
   * which cap was hit rather than leaving a 409 with no number in it.
   */
  function metaError(error: unknown, type: string): Response {
    const message = detailOf(error);
    const plural = `${type}s`;
    if (message === `too_many_${plural}`) {
      const sized: Record<string, string> = {
        notes: "this project already has the most notes a page will list",
        links: "this project already has the most links a page can list",
        images: "this project already has the most images a page can show",
        groups: "this project already has the most image entries a page can show",
      };
      return json({ error: message, detail: sized[plural] ?? "this project already has the most of these" }, 409);
    }
    if (message === "group_not_found") {
      return json(
        {
          error: "group_not_found",
          detail: "that entry is not on this project — add the picture without one, or reload the page",
        },
        400,
      );
    }
    if (message === "group_note_too_long") {
      return json(
        { error: "group_note_too_long", detail: `an entry's note is capped at ${MAX_GROUP_NOTE} characters` },
        413,
      );
    }
    if (message === "invalid_url") {
      return json(
        { error: "invalid_url", detail: "url must be http://, https:// or mailto: — a bare host gets https://" },
        400,
      );
    }
    if (message === "unsupported_image_type") {
      return json({ error: "unsupported_image_type", detail: `expected one of ${[...IMAGE_MIMES].join(", ")}` }, 415);
    }
    if (message === "image_too_large") {
      return json(
        { error: "image_too_large", detail: `images are capped at ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB` },
        413,
      );
    }
    if (message === "empty_image") return json({ error: "empty_image", detail: "the file was empty" }, 400);
    if (message === "empty_note") return json({ error: "empty_note", detail: "a note needs something in it" }, 400);
    if (message === "note_too_long") {
      return json({ error: "note_too_long", detail: `a note is capped at ${MAX_NOTE_BODY} characters` }, 413);
    }
    if (message === "project_not_found") return json({ error: "project_not_found" }, 404);
    if (message === "image_not_editable") {
      return json({ error: "image_not_editable", detail: "an image is replaced, not edited: add the new one" }, 400);
    }
    if (message === "invalid_type") return json({ error: "invalid_type" }, 400);
    return json({ error: "internal", detail: message }, 500);
  }

  /**
   * A project's spaces — one machine and folder per row, one of them the default.
   *
   * `POST` adds a related space, `PATCH` changes its note or makes it the default,
   * `DELETE` removes it. They are rows rather than fields of the project PATCH for
   * the same reason links are: adding a folder does not rewrite the project, and
   * the note is about that folder, not about the project.
   */
  async function createSpace(req: Request, projectId: ProjectId): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;
    const result = registry.addSpace({
      projectId,
      machineId: typeof body.machineId === "string" ? body.machineId : "",
      path: typeof body.path === "string" ? body.path : "",
      branch: typeof body.branch === "string" ? body.branch : undefined,
      note: typeof body.note === "string" ? body.note : null,
      isDefault: body.isDefault === true,
    });
    if (!result.ok) {
      const status = result.error === "project_not_found" ? 404 : result.error === "anchor_project" || result.error === "too_many_spaces" ? 409 : 400;
      return json({ error: result.error, detail: result.detail }, status);
    }
    // The view, not the bare row: a space is read wherever the project is, and a
    // row that came back with no `run` would be a second shape for it.
    return json({ ...result.space, run: null }, 201);
  }

  /** Note and default are the two things a space owns; the address is add/remove. */
  async function patchSpace(req: Request, projectId: ProjectId, spaceId: string): Promise<Response> {
    let input: unknown;
    try {
      input = await req.json();
    } catch {
      return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
    }
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return json({ error: "invalid_body", detail: "body must be an object" }, 400);
    }
    const body = input as Record<string, unknown>;
    const patch: { note?: string | null; isDefault?: boolean } = {};
    if (body.note !== undefined) {
      if (body.note !== null && typeof body.note !== "string") {
        return json({ error: "invalid_body", detail: "note must be a string or null" }, 400);
      }
      const note = (body.note ?? "").trim();
      if (note.length > MAX_SPACE_NOTE) {
        return json({ error: "note_too_long", detail: `a note is at most ${MAX_SPACE_NOTE} characters` }, 400);
      }
      patch.note = note === "" ? null : note;
    }
    if (body.isDefault !== undefined) {
      if (typeof body.isDefault !== "boolean") {
        return json({ error: "invalid_body", detail: "isDefault must be true or false" }, 400);
      }
      // `false` is not "unset the default": a project with spaces always has one,
      // because the answer to "where does a session start" cannot be nothing.
      // Moving it is `true` on another space.
      if (body.isDefault) patch.isDefault = true;
    }
    if (patch.note === undefined && patch.isDefault === undefined) {
      return json({ error: "invalid_body", detail: "nothing to change: send note or isDefault" }, 400);
    }
    const space = registry.updateSpace(projectId, spaceId, patch);
    if (!space) return json({ error: "not_found", space: spaceId }, 404);
    return json({ ...space, run: null }, 200);
  }

  /**
   * A project's spaces: a machine and a folder each, one of them the default.
   *
   * `GET` is the same list the project read carries; it exists so a page can
   * re-read one project's spaces without the whole fleet. `POST` adds one,
   * `PATCH`/`DELETE` change or remove it by id.
   */
  async function spaceRoutes(
    req: Request,
    path: string,
    pathname: string,
    headOnly: boolean,
  ): Promise<Response | null> {
    const spaces = /^\/projects\/([A-Za-z0-9_]{1,64})\/workspaces$/.exec(path);
    if (spaces?.[1]) {
      const projectId = spaces[1];
      if (!registry.getProject(projectId)) return json({ error: "project_not_found", project: projectId }, 404);
      if (req.method === "GET" || headOnly) {
        return json(registry.listWorkspaces(projectId).map((space) => ({ ...space, run: null })), 200, headOnly);
      }
      if (req.method === "POST") return await createSpace(req, projectId);
      return methodNotAllowed(req.method, pathname, "GET, HEAD, POST");
    }

    const space = /^\/projects\/([A-Za-z0-9_]{1,64})\/workspaces\/([A-Za-z0-9_]{1,64})$/.exec(path);
    if (space?.[1] && space[2]) {
      const [projectId, spaceId] = [space[1], space[2]];
      if (!registry.getProject(projectId)) return json({ error: "project_not_found", project: projectId }, 404);
      if (req.method === "PATCH") return await patchSpace(req, projectId, spaceId);
      if (req.method === "DELETE") {
        const result = registry.deleteSpace(projectId, spaceId);
        if (result === "missing") return json({ error: "not_found", space: spaceId }, 404);
        if (result === "anchor") {
          return json(
            {
              error: "anchor_workspace",
              space: spaceId,
              detail:
                "this folder is the only copy of the project — promote the project to a repo before removing it",
            },
            409,
          );
        }
        return json({ deleted: spaceId }, 200);
      }
      return methodNotAllowed(req.method, pathname, "PATCH, DELETE");
    }

    return null;
  }

  /**
   * Everything a project page carries besides its record — one route family,
   * ids in the URL, and the `type` on the row decides what it is.
   *
   * `GET`/`POST /projects/<id>/meta`, `PATCH`/`DELETE /projects/<id>/meta/<id>`,
   * and `GET /projects/<id>/meta/<id>/data` for a picture's bytes. One family
   * rather than one per type: a note, a link and an image are the same kind of
   * row, and three families were three chances for them to drift apart. Answers
   * null for anything else so the routing below stays one chain.
   */
  async function metaRoutes(
    req: Request,
    path: string,
    pathname: string,
    headOnly: boolean,
  ): Promise<Response | null> {
    const list = /^\/projects\/([A-Za-z0-9_]{1,64})\/meta$/.exec(path);
    if (list?.[1]) {
      const projectId = list[1];
      if (!registry.getProject(projectId)) return json({ error: "project_not_found", project: projectId }, 404);
      if (req.method === "GET" || headOnly) {
        const type = new URL(req.url).searchParams.get("type")?.trim() || undefined;
        if (type && !PROJECT_META_TYPES.includes(type as never)) {
          return json({ error: "invalid_type", detail: `type must be one of ${PROJECT_META_TYPES.join(", ")}` }, 400);
        }
        return json(registry.listMeta(projectId, type as never), 200, headOnly);
      }
      if (req.method === "POST") return await createMeta(req, projectId);
      return methodNotAllowed(req.method, pathname, "GET, HEAD, POST");
    }

    // A picture's bytes: its own path, because a read of the list must carry no
    // bytes at all, however many screenshots a project has.
    const data = /^\/projects\/([A-Za-z0-9_]{1,64})\/meta\/([A-Za-z0-9_]{1,64})\/data$/.exec(path);
    if (data?.[1] && data[2]) {
      const [projectId, metaId] = [data[1], data[2]];
      if (req.method !== "GET" && req.method !== "HEAD") {
        return methodNotAllowed(req.method, pathname, "GET, HEAD");
      }
      const found = registry.getMetaData(projectId, metaId);
      if (!found) return json({ error: "not_found", meta: metaId }, 404);
      // `bun:sqlite` hands back a Uint8Array whose buffer it types as ArrayBufferLike,
      // and `Response` takes BufferSource. It is the same bytes either way — this is a
      // widening for the checker, not a copy and not a behaviour change.
      const body = req.method === "HEAD" ? null : (found.data as unknown as Uint8Array<ArrayBuffer>);
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": found.meta.mime ?? "application/octet-stream",
          "content-length": String(found.data.byteLength),
          // A row's bytes never change — replacing a picture is a new row, with
          // a new id — so this is the one read on this port a cache may keep. A
          // page of screenshots then costs nothing on the next poll.
          "cache-control": "private, max-age=86400, immutable",
        },
      });
    }

    const one = /^\/projects\/([A-Za-z0-9_]{1,64})\/meta\/([A-Za-z0-9_]{1,64})$/.exec(path);
    if (one?.[1] && one[2]) {
      const [projectId, metaId] = [one[1], one[2]];
      if (req.method === "DELETE") {
        if (!registry.deleteMeta(projectId, metaId)) return json({ error: "not_found", meta: metaId }, 404);
        return json({ deleted: metaId }, 200);
      }
      if (req.method === "PATCH") {
        let input: unknown;
        try {
          input = await req.json();
        } catch {
          return json({ error: "invalid_body", detail: "body must be JSON" }, 400);
        }
        if (typeof input !== "object" || input === null || Array.isArray(input)) {
          return json({ error: "invalid_body", detail: "body must be an object" }, 400);
        }
        const body = input as Record<string, unknown>;
        if (body.label === undefined && body.body === undefined) {
          return json({ error: "invalid_body", detail: "provide label or body" }, 400);
        }
        try {
          const updated = registry.patchMeta(projectId, metaId, {
            ...(body.label === undefined ? {} : { label: body.label === null ? null : String(body.label) }),
            ...(body.body === undefined ? {} : { body: body.body === null ? null : String(body.body) }),
          });
          if (!updated) return json({ error: "not_found", meta: metaId }, 404);
          return json(updated, 200);
        } catch (error) {
          const message = detailOf(error);
          if (
            message === "image_not_editable" ||
            message === "invalid_url" ||
            message === "empty_note" ||
            message === "note_too_long" ||
            message === "group_note_too_long"
          ) {
            return metaError(error, "note");
          }
          return json({ error: "internal", detail: message }, 500);
        }
      }
      return methodNotAllowed(req.method, pathname, "PATCH, DELETE");
    }

    return null;
  }

  return async function api(req: Request): Promise<Response> {
    // HEAD is served wherever GET is, minus the body — including on the error
    // paths, so a proxy that probes with HEAD gets no payload either way.
    const headOnly = req.method === "HEAD";

    // The token gate is first: before a route is chosen, before a body is read.
    // `/health` is behind it too — a probe that answers without the secret still
    // tells a stranger which service and contract are here.
    if (expectedToken) {
      const header = req.headers.get("authorization") ?? "";
      const presented = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
      if (!tokenMatches(presented, expectedToken)) {
        return json({ error: "unauthorized", detail: "this store requires WATCHTOWER_STORE_TOKEN" }, 401);
      }
    }

    try {
      const pathname = new URL(req.url).pathname;
      const path = normalisePath(pathname);

      // ── Write routes (the two POST/PATCH on this port) ───────────────

      if (path === "/projects" && req.method === "POST") {
        return await createOne(req);
      }

      // POST /machines — add a machine the fleet may place work on.
      if (path === "/machines" && req.method === "POST") {
        return await createMachine(req);
      }

      // PATCH /projects/<id> — promote to repo anchor
      const projectMatch = /^\/projects\/([A-Za-z0-9_]{1,64})$/.exec(path);
      if (projectMatch?.[1] && req.method === "PATCH") {
        return await patchProject(req, projectMatch[1]);
      }

      // A project page's meta rows (notes, links, images) and spaces. Answered
      // here, before the read table, because they are sub-resources with their
      // own verbs and their own ids — `/projects/<id>` stays one PATCH of the
      // record itself.
      const pageRoute = await metaRoutes(req, path, pathname, headOnly);
      if (pageRoute) return pageRoute;
      const spaces = await spaceRoutes(req, path, pathname, headOnly);
      if (spaces) return spaces;

      // A project's board. `?project=` narrows the read; the board UI always
      // sends it, and the unfiltered list is what the "needs me" queue reads.
      if (path === "/tasks" && req.method === "GET") {
        const params = new URL(req.url).searchParams;
        const projectId = params.get("project")?.trim() || undefined;
        // The board asks for the default (cards on it); the archive page asks
        // for `archived=1`; a session-row annotation asks for `archived=all`,
        // because a run started by a card does not stop being one when the card
        // leaves the board. Anything else is the default, never an error.
        const archivedParam = params.get("archived")?.trim().toLowerCase();
        const archived =
          archivedParam === "1" || archivedParam === "true"
            ? "only"
            : archivedParam === "all"
              ? "all"
              : "exclude";
        return json(registry.listTasks(projectId, { archived }), 200, headOnly);
      }
      if (path === "/tasks" && req.method === "POST") return await createTask(req);
      const taskMatch = /^\/tasks\/([A-Za-z0-9_]{1,64})$/.exec(path);
      if (taskMatch?.[1] && req.method === "PATCH") return await patchTask(req, taskMatch[1]);
      if (taskMatch?.[1] && req.method === "DELETE") {
        const settled = new URL(req.url).searchParams.get("runs") === "settled";
        return removeOne(taskMatch[1], settled);
      }

      const route = routes.get(path);

      if (!route) return json({ error: "not_found", path: pathname }, 404, headOnly);
      if (req.method !== "GET" && !headOnly) {
        return methodNotAllowed(
          req.method,
          pathname,
          path === "/machines" ? "GET, HEAD, POST" : path === "/projects" || path.startsWith("/projects/"),
        );
      }

      try {
        const body = await route();
        return json(body, 200, headOnly);
      } catch (error) {
        // A throw is one request's problem: it becomes a 500 and the process
        // keeps serving, so a bad row cannot take the gateway's only upstream
        // down with it.
        return json({ error: "internal", detail: detailOf(error) }, 500, headOnly);
      }
    } catch (error) {
      // Anything outside a route (an unparseable URL, a body that will not
      // serialise) still owes the caller JSON, never an escaped exception.
      return json({ error: "internal", detail: detailOf(error) }, 500);
    }
  };
}

function json(body: unknown, status: number, headOnly = false): Response {
  const text = JSON.stringify(body) ?? "null";
  return new Response(headOnly ? null : text, { status, headers: JSON_HEADERS });
}

function methodNotAllowed(method: string, pathname: string, writes: boolean | string = false): Response {
  const response = json({ error: "method_not_allowed", method, path: pathname }, 405);
  response.headers.set("allow", typeof writes === "string" ? writes : writes ? "GET, HEAD, POST, PATCH" : "GET, HEAD");
  return response;
}

/**
 * `/projects/` is the same route as `/projects`: the watchtower is not the only
 * caller this port will ever have, and a trailing slash is not a mistake worth
 * a 404. `/` stays `/` so the root remains an unknown path.
 */
function normalisePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * A short, single-line reason. The gateway shows `detail` verbatim, so a stack
 * trace must never be what it shows; the first line of the message is what a
 * human can act on.
 */
function detailOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const line = (message.split("\n")[0] ?? "").trim() || "unknown error";
  return line.length <= MAX_DETAIL ? line : `${line.slice(0, MAX_DETAIL - 1)}…`;
}