// A worktree: one card's run (or one session) in a checkout of its own.
//
// Today a project has one shared space, so a second run in the same directory is
// refused (`checkout_busy`) and waits in the queue — two agents editing one tree
// is unrecoverable. A worktree is the way out that git already provides: the same
// repository, a second checkout, its own branch, its own `node_modules`.
//
// Three rules shape this file.
//
//   * **Git owns the truth, this gateway owns the record.** The row in `worktree`
//     (`db.ts`) exists so a directory *we created* can be removed by us, and so a
//     second create cannot cut the same branch twice. Whether the directory is
//     still there is asked of the machine on every read; a row whose directory is
//     gone is reported as `missing`, never as a worktree.
//   * **Cutting one is a remote act.** The repo may live on another machine, so
//     every git call goes through `hc exec --on <machine> --cwd <repo>`, in the
//     same shape the custodian uses (login PATH from the machine's own shell, absolute `git`
//     resolved by the shell). Nothing here runs git on this host by accident.
//   * **A worktree is not a space.** A space is where the project lives (a
//     person's checkout, years); a worktree is where one run lived (machinery,
//     swept). So worktrees are not written into the project's `workspace` rows,
//     they never become the default space, and their paths are not validated by
//     the store's `validateSpacePath` — they live under `WORKTREES_ROOT`, which
//     the store knows nothing about.
//
// The preview half of a worktree (a clean, and then a heavier install/build) is
// not here: this module creates, lists and removes checkouts, and nothing else.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { WORKTREES_ROOT, storeBase } from './config';
import { storeFetch } from './store';
import {
  db,
  deleteWorktreeRow,
  setWorktreePreview,
  findWorktreeByPath,
  insertWorktree,
  listAllWorktreeRows,
  listWorktreeRows,
  listMachines,
  type MachineRow,
  type WorktreeRecord,
} from './db';
import { expandHome, resolvePath, runHcText } from './fleet/hc';

/** The machine a worktree lives on, as hc and the store each name it. */
function machineRow(id: string): MachineRow | undefined {
  return listMachines().find((machine) => machine.id === id && machine.enabled === 1);
}

/** Git, on the machine that holds the repo, with a login PATH. */
async function git(
  machine: MachineRow,
  cwd: string,
  args: string[],
  timeoutMs = 60_000,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const path = await resolvePath(machine.hc_name);
  const res = await runHcText(
    [
      'exec',
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--cwd',
      cwd,
      '--',
      'env',
      `PATH=${path ?? '/usr/bin:/bin'}`,
      'git',
      ...args,
    ],
    timeoutMs,
  );
  if (res.ok) return { ok: true, text: res.text.trim() };
  return { ok: false, error: res.error.trim() || 'git failed' };
}

/**
 * Is that directory there — and if the machine cannot be asked, say so.
 *
 * `isDirectory` answers `false` for an unreachable machine, which for a *list* is
 * the one wrong reading: "this worktree's checkout is gone" and "I could not dial
 * machine-a" are different facts, and the second must never prune a row or offer to
 * delete work. `null` is the third answer, and the callers here treat it as a
 * refusal rather than as an absence.
 */
async function directoryState(machine: MachineRow, path: string): Promise<boolean | null> {
  const res = await runHcText(
    [
      'exec',
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--',
      'sh',
      '-c',
      'if [ -d "$1" ]; then echo YES; else echo NO; fi',
      'sh',
      path,
    ],
    10_000,
  );
  if (!res.ok) return null;
  return res.text.includes('YES');
}

/** `mkdir -p` on that machine. `git worktree add` will not create the parents. */
async function makeDir(machine: MachineRow, path: string): Promise<boolean> {
  const res = await runHcText(
    [
      'exec',
      ...(machine.hc_name ? ['--on', machine.hc_name] : []),
      '--',
      'sh',
      '-c',
      'mkdir -p -- "$1" && echo YES',
      'sh',
      path,
    ],
    15_000,
  );
  return res.ok && res.text.includes('YES');
}

/**
 * A branch name that git will accept, checked before anything is created.
 *
 * Not an exhaustive copy of `git check-ref-format` — it is the set of mistakes a
 * person makes in a text field (a space, a `..`, a leading dash, a trailing
 * slash), refused with a sentence rather than a git error. Git still has the last
 * word: a name that passes here and a branch that already exists is handled by
 * checking out the existing one instead of failing.
 */
export function validateBranch(raw: string): string | null {
  const branch = raw.trim();
  if (!branch) return 'a worktree needs a branch name';
  if (branch.length > 100) return 'that branch name is longer than git allows';
  if (/^[-/]/.test(branch)) return 'a branch name cannot start with "-" or "/"';
  if (/[/.]$/.test(branch)) return 'a branch name cannot end with "/" or "."';
  if (branch.includes('..') || branch.includes('//')) return 'a branch name cannot contain ".." or "//"';
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) {
    return 'a branch name may only use letters, digits, ".", "_", "-" and "/"';
  }
  return null;
}

/**
 * The directory name a branch gets.
 *
 * `card/build-the-shell` → `card-build-the-shell`: one path segment, so the
 * worktree root stays flat and two branches of different kinds cannot nest into
 * each other. Sliced to 60 characters and never empty — a path that is a branch
 * name with a slash in it is a directory tree, not a checkouts root.
 */
export function worktreeSlug(branch: string): string {
  const slug = branch
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
    .replace(/[-.]+$/, '');
  return slug || 'worktree';
}

/** A project's name as a path segment — the store's name, slugified. */
export function projectSlug(name: string, id: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40)
    .replace(/[-.]+$/, '');
  return slug || `project-${id}`;
}

/** One line of `git worktree list --porcelain`, as the list the machine has. */
export interface GitWorktree {
  path: string;
  /** Short branch name, or null for a detached HEAD. */
  branch: string | null;
  head: string | null;
  bare: boolean;
}

/**
 * `git worktree list --porcelain` → rows.
 *
 * Blocks are separated by a blank line; `worktree <path>` opens one, `branch
 * refs/heads/x` names its branch, `detached` means there is no branch. This is
 * what makes the difference between "we cut this" (a row in our table) and "it is
 * checked out on that machine" (git's answer) visible instead of assumed.
 */
export function parseWorktreeList(text: string): GitWorktree[] {
  const rows: GitWorktree[] = [];
  let current: GitWorktree | null = null;
  const flush = () => {
    if (current?.path) rows.push(current);
    current = null;
  };
  for (const line of text.split('\n')) {
    const trimmed = line.trimEnd();
    if (!trimmed) {
      flush();
      continue;
    }
    if (trimmed.startsWith('worktree ')) {
      flush();
      current = { path: trimmed.slice('worktree '.length), branch: null, head: null, bare: false };
      continue;
    }
    if (!current) continue;
    if (trimmed.startsWith('branch ')) {
      const ref = trimmed.slice('branch '.length);
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } else if (trimmed.startsWith('HEAD ')) {
      current.head = trimmed.slice('HEAD '.length);
    } else if (trimmed === 'detached') {
      current.branch = null;
    } else if (trimmed === 'bare') {
      current.bare = true;
    }
  }
  flush();
  return rows;
}

/**
 * What `git status --porcelain` says, as the reason a removal is refused.
 *
 * A dirty worktree is a run's uncommitted work: `git worktree remove` would take
 * it, and no later step could bring it back. So the refusal carries the files,
 * because "it is dirty" is a fact and "these three files would be deleted" is a
 * decision.
 */
export function dirtyFiles(status: string): string[] {
  return status
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter(Boolean)
    .slice(0, 8);
}

/** The project as the store has it, or null when the store is down or does not know it. */
async function storeProject(projectId: string): Promise<StoreProject | null> {
  try {
    const res = await storeFetch(`/projects`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as StoreProject[];
    return (rows ?? []).find((row) => row?.id === projectId) ?? null;
  } catch {
    return null;
  }
}

/** The shape of a row on the store's `/projects` that a worktree needs. */
interface StoreProject {
  id: string;
  name: string;
  /** Null for a workspace-anchored project: the checkout is the only copy. */
  repo: string | null;
  defaultBranch?: string;
  anchor?: string;
  workspaces?: Array<{ machineId: string; path: string | null; isDefault?: boolean }>;
}

/**
 * A preview URL, or the reason it is not one.
 *
 * Only `http`/`https` reach an `<a href>` and an agent's shell: a `javascript:`
 * URL is a script somebody else wrote, and `file:` is a local path pretending to
 * be an address. The store normalises project links the same way (a bare host gets
 * `https://`), because a person typing `localhost:3001` means the obvious thing.
 */
export function normalisePreviewUrl(raw: string): { ok: true; url: string | null } | { ok: false; detail: string } {
  const text = raw.trim();
  if (!text) return { ok: true, url: null };
  if (text.length > 500) return { ok: false, detail: 'that URL is longer than 500 characters' };
  // `host:port` looks exactly like a scheme to a naive test (`example.com:8444`), so
  // the two are told apart by what follows the colon: a port is digits, a scheme
  // that is not `http(s)://` is a protocol we refuse by name. Without this,
  // `watchtower.example.com:8444` was rejected as "not http or https, but
  // watchtower.example.com:" — a sentence that names the right string and the
  // wrong reason.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  const hasSlashes = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (scheme && !hasSlashes) {
    const rest = text.slice(scheme[0].length);
    if (!/^\d+(\/|$)/.test(rest)) {
      return { ok: false, detail: `only http and https URLs can be previewed, not ${scheme[1]}:` };
    }
  }
  // Only `x://…` is a scheme as far as `new URL` should see it; `host:port` is a
  // host, and gets https because that is what a person meant.
  const withScheme = hasSlashes ? text : `https://${text}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, detail: `"${text}" is not a URL` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, detail: `only http and https URLs can be previewed, not ${parsed.protocol}` };
  }
  return { ok: true, url: parsed.toString().replace(/\/$/, '') };
}

/** Where a worktree is served, or null. Best effort: a bad id is not an error here. */
export function setWorktreePreviewUrl(id: string, raw: string): { ok: true; url: string | null } | { ok: false; detail: string } {
  const parsed = normalisePreviewUrl(raw);
  if (!parsed.ok) return parsed;
  const row = listAllWorktreeRows().find((entry) => entry.id === id);
  if (!row) return { ok: false, detail: `no worktree ${id}` };
  setWorktreePreview(id, parsed.url);
  console.log(`[worktree] preview ${parsed.url ?? '(cleared)'} for ${row.branch}`);
  return { ok: true, url: parsed.url };
}

export type WorktreeFailure = { ok: false; status: 400 | 404 | 409 | 502; error: string; detail: string };

export interface WorktreeView extends WorktreeRecord {
  /** The gateway's machine id, the label a person reads, and hc's name. */
  machineLabel: string;
  hcMachine: string | null;
  /** Sessions created in this worktree (this gateway's own table, live or ended). */
  sessions: number;
  /**
   * Whether anything answers at `preview_url` — `null` when there is no URL, or
   * when it could not be asked. Never "the preview is broken": only "nothing is
   * answering right now", which is what a closed port or a stopped server is.
   */
  preview_live: boolean | null;
  /**
   * Asked of the machine on every read: `true` there, `false` gone, **`null`
   * could not be asked** — three answers, because "the directory is missing" and
   * "that machine is not reachable" are different facts and only the first is a
   * reason to forget a row.
   */
  exists: boolean | null;
}

/**
 * Is anything answering at that URL, and if it cannot be asked, say nothing.
 *
 * A preview URL is a person's word: the app does not host the server, so nothing
 * here can prove the address is the *right* checkout — but it can stop the row
 * from claiming a link is usable when the port is closed. `HEAD`, 2.5 s, follow
 * redirects, and **any** answer counts as up: 401/403/404 still prove something
 * is listening, which is the only fact this can honestly establish. `null` means
 * "not asked" (no URL, or the probe itself failed in a way that is not an answer).
 *
 * Cached for 30 s per URL: the list is read on a board, and a probe per row per
 * render would be a request to a machine for a fact that changes on the scale of
 * minutes.
 */
const previewProbes = new Map<string, { at: number; live: boolean | null }>();
const PREVIEW_PROBE_TTL_MS = 30_000;

export async function probePreview(url: string | null | undefined): Promise<boolean | null> {
  if (!url) return null;
  const cached = previewProbes.get(url);
  if (cached && Date.now() - cached.at < PREVIEW_PROBE_TTL_MS) return cached.live;
  let live: boolean | null;
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(2_500),
      headers: { 'user-agent': 'watchtower-preview-probe' },
    });
    // A dev server that only serves GET answers 405 — still up.
    live = res.status < 500 || res.status === 501;
  } catch {
    // DNS, a closed port, a TLS refusal: no answer at all.
    live = false;
  }
  previewProbes.set(url, { at: Date.now(), live });
  return live;
}

/** How many sessions were created in one worktree. */
function sessionCountFor(worktreeId: string): number {
  return (
    db.query<{ c: number }, [string]>('SELECT COUNT(*) AS c FROM session WHERE worktree_id = ?').get(worktreeId)?.c ?? 0
  );
}

/** One project's worktrees, newest first, each with its directory checked. */
export async function listWorktrees(projectId: string): Promise<WorktreeView[]> {
  const rows = listWorktreeRows(projectId);
  const views: WorktreeView[] = [];
  for (const row of rows) {
    const machine = machineRow(row.machine_id);
    if (!machine) continue;
    views.push({
      ...row,
      machineLabel: machine.label,
      hcMachine: machine.hc_name,
      sessions: sessionCountFor(row.id),
      preview_live: await probePreview(row.preview_url),
      exists: await directoryState(machine, row.path),
    });
  }
  return views;
}

/**
 * Cuts a worktree for a project on a machine, from that project's own checkout.
 *
 * The repo is the project's space on that machine (its default space first): a
 * worktree is `git worktree add` *from a checkout*, so a project with no space
 * there cannot have one, and the refusal says which machines do have it.
 *
 * `branch` is created from `base` when it does not exist; when it does, that
 * branch is checked out instead — which is what "put this card in the existing
 * branch's worktree" means, and why a refused `-b` is not an error.
 */
export async function createWorktree(input: {
  projectId: string;
  machineId: string;
  branch: string;
  base?: string | null;
  title?: string | null;
  /** Optional: where this checkout will be served. See `normalisePreviewUrl`. */
  previewUrl?: string | null;
}): Promise<{ ok: true; worktree: WorktreeView } | WorktreeFailure> {
  const machine = machineRow(input.machineId);
  if (!machine) return { ok: false, status: 400, error: 'machine_unknown', detail: `no machine ${input.machineId}` };

  const branchError = validateBranch(input.branch);
  if (branchError) return { ok: false, status: 400, error: 'branch_invalid', detail: branchError };
  const branch = input.branch.trim();

  const base = (input.base ?? '').trim();
  if (base) {
    const baseError = validateBranch(base);
    if (baseError) return { ok: false, status: 400, error: 'base_invalid', detail: baseError };
  }

  // The project, for its name (a path segment) and its checkouts on this machine.
  const found = await storeProject(input.projectId);
  if (!found) {
    return { ok: false, status: 404, error: 'project_not_found', detail: 'the store does not know that project' };
  }

  // A worktree needs a repository to be a worktree *of*. A project whose checkout
  // is the only copy (a workspace anchor) has no repo to cut from, and git's own
  // "fatal: not a git repository" would name the directory rather than the reason.
  if (!found.repo) {
    return {
      ok: false,
      status: 400,
      error: 'not_a_repo',
      detail: `${found.name} has no repo yet — its checkout is the only copy, so there is nothing to cut a worktree from (promote it in the details tab)`,
    };
  }

  const storeId = machine.watchtower_id;
  const spaces = (found.workspaces ?? []).filter((space) => space.path && space.machineId === storeId);
  const repo = spaces.find((space) => space.isDefault) ?? spaces[0];
  if (!repo?.path) {
    // Say which machines *could* take it: "no checkout" on the one you picked is
    // half an answer, and the other half is a place the project does have one.
    const elseWhere = (found.workspaces ?? [])
      .filter((space) => space.path)
      .map((space) => listMachines().find((row) => row.watchtower_id === space.machineId)?.label ?? space.machineId);
    return {
      ok: false,
      status: 400,
      error: 'no_checkout',
      detail:
        `this project has no checkout on ${machine.label} to cut a worktree from` +
        (elseWhere.length > 0 ? ` — it has one on ${[...new Set(elseWhere)].join(', ')}` : ' — add one in its workspaces tab'),
    };
  }

  const root = await expandHome(machine.hc_name, WORKTREES_ROOT);
  if (!root) {
    return { ok: false, status: 400, error: 'worktrees_root_unresolved', detail: `could not resolve ${WORKTREES_ROOT} on ${machine.label}` };
  }
  const target = join(root, projectSlug(found.name, found.id), worktreeSlug(branch));

  // A worktrees root misconfigured to point into a checkout would make git cut a
  // worktree inside a working tree — the one layout where "which directory is this
  // card in" stops being answerable. Refuse by name rather than let git decide.
  for (const space of found.workspaces ?? []) {
    if (!space.path) continue;
    if (target === space.path || target.startsWith(`${space.path.replace(/\/+$/, '')}/`)) {
      return {
        ok: false,
        status: 400,
        error: 'worktree_inside_checkout',
        detail: `${target} is inside this project's own checkout (${space.path}) — set WORKTREES_ROOT somewhere else`,
      };
    }
  }

  const taken = findWorktreeByPath(machine.id, target);
  if (taken) {
    return { ok: false, status: 409, error: 'worktree_exists', detail: `${target} is already a worktree of this project (${taken.branch})` };
  }

  if (!(await makeDir(machine, join(root, projectSlug(found.name, found.id))))) {
    return { ok: false, status: 502, error: 'worktrees_root_failed', detail: `could not create ${root} on ${machine.label}` };
  }

  // Does the branch already exist? `git worktree add -b X` fails on an existing
  // X, and that failure is not the interesting one: checking out the branch that
  // is already there is a legitimate answer.
  const exists = await git(machine, repo.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  const existsLocally = exists.ok && exists.text.length > 0;

  // A new branch starts from `base` when one was asked for, else from the
  // project's default branch *if that branch exists on that machine* — the
  // checkout's own HEAD is whatever a person last had checked out there, which is
  // not a base a card should inherit. An unresolvable default falls back to HEAD.
  let startPoint = base;
  if (!existsLocally && !startPoint && found.defaultBranch) {
    const resolvable = await git(machine, repo.path, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${found.defaultBranch}`,
    ]);
    if (resolvable.ok && resolvable.text.length > 0) startPoint = found.defaultBranch;
  }

  const args = existsLocally
    ? ['worktree', 'add', target, branch]
    : ['worktree', 'add', target, '-b', branch, ...(startPoint ? [startPoint] : [])];

  const added = await git(machine, repo.path, args, 120_000);
  if (!added.ok) {
    return {
      ok: false,
      status: 409,
      error: 'worktree_add_failed',
      // Whatever git said, in git's words: "already checked out at", "not a
      // valid object name", a permissions problem. A paraphrase here would be
      // worse than a line from the tool that knows.
      detail: added.error.split('\n').slice(0, 3).join(' · ').slice(0, 400),
    };
  }

  const preview = normalisePreviewUrl(input.previewUrl ?? '');
  if (!preview.ok) return { ok: false, status: 400, error: 'preview_invalid', detail: preview.detail };

  const row: WorktreeRecord = {
    id: randomUUID(),
    project_id: found.id,
    machine_id: machine.id,
    repo_path: repo.path,
    path: target,
    branch,
    base_branch: base || null,
    title: (input.title ?? '').trim().slice(0, 120) || null,
    preview_url: preview.url,
    created_at: Date.now(),
  };
  insertWorktree(row);
  console.log(
    `[worktree] created project=${row.project_id} machine=${machine.id} branch=${branch} path=${target}`,
  );
  return {
    ok: true,
    worktree: {
      ...row,
      machineLabel: machine.label,
      hcMachine: machine.hc_name,
      sessions: 0,
      preview_live: null,
      exists: true,
    },
  };
}

/**
 * Removes a worktree — but only one that is ours, and only when it holds nothing.
 *
 * Two refusals, both deliberate:
 *
 *   * **not ours** — a directory under the root that no row names is somebody
 *     else's checkout (a person's own `git worktree add`), and this is not the
 *     tool that deletes it.
 *   * **dirty** — uncommitted work is the run's only copy. `--force` is what a
 *     person says once they have read the file list; nothing here forces on its
 *     own, because "it looked abandoned" is how a morning of work disappears.
 *
 * A row whose directory is already gone is a removal too: the record is dropped
 * and `git worktree prune` clears git's half of it.
 */
export async function removeWorktree(
  id: string,
  options: { force?: boolean } = {},
): Promise<{ ok: true; removed: { id: string; path: string; branch: string } } | WorktreeFailure> {
  const row = listAllWorktreeRows().find((entry) => entry.id === id);
  if (!row) return { ok: false, status: 404, error: 'worktree_not_found', detail: `no worktree ${id}` };

  const machine = machineRow(row.machine_id);
  if (!machine) {
    return { ok: false, status: 400, error: 'machine_unknown', detail: `no machine ${row.machine_id}` };
  }

  const here = await directoryState(machine, row.path);
  if (here === null) {
    // "Could not check" is not "it is gone": pruning on an unreachable machine
    // would forget a live worktree and leave the directory unowned.
    return {
      ok: false,
      status: 502,
      error: 'machine_unreachable',
      detail: `could not ask ${machine.label} about ${row.path} — nothing was removed`,
    };
  }
  // Gone already: drop the record, and let git forget the path it still lists.
  if (!here) {
    await git(machine, row.repo_path, ['worktree', 'prune'], 30_000);
    deleteWorktreeRow(row.id);
    console.log(`[worktree] pruned a record whose directory was gone: ${row.path}`);
    return { ok: true, removed: { id: row.id, path: row.path, branch: row.branch } };
  }

  const status = await git(machine, row.path, ['status', '--porcelain'], 30_000);
  if (!status.ok) {
    return { ok: false, status: 502, error: 'worktree_unreadable', detail: status.error.slice(0, 300) };
  }
  if (status.text && !options.force) {
    const files = dirtyFiles(status.text);
    return {
      ok: false,
      status: 409,
      error: 'worktree_dirty',
      detail: `${row.path} holds uncommitted work: ${files.join(', ')}${files.length >= 8 ? '…' : ''}`,
    };
  }

  const removed = await git(
    machine,
    row.repo_path,
    ['worktree', 'remove', ...(options.force ? ['--force'] : []), row.path],
    60_000,
  );
  if (!removed.ok) {
    return { ok: false, status: 409, error: 'worktree_remove_failed', detail: removed.error.split('\n').slice(0, 3).join(' · ').slice(0, 400) };
  }

  deleteWorktreeRow(row.id);
  console.log(`[worktree] removed project=${row.project_id} branch=${row.branch} path=${row.path}`);
  return { ok: true, removed: { id: row.id, path: row.path, branch: row.branch } };
}

/**
 * What git says that machine has checked out, next to what this gateway cut.
 *
 * Used by the list's "existing" section: a worktree a person made by hand in a
 * session (`git worktree add`) is a checkout a card can be started in, and it is
 * honest to show it without pretending this gateway could remove it.
 *
 * The repo is the project's **default space** — so this answers before this
 * gateway has cut anything, which is the state a new project is in. A project
 * with no space (or whose space is the only copy, with no repo) has no checkouts
 * to list, and that is not an error.
 */
/** Whether the project has a repo to cut from, for the panel's own copy. */
export async function projectHasRepo(projectId: string): Promise<boolean> {
  const project = await storeProject(projectId);
  return Boolean(project?.repo);
}

export async function gitWorktreesFor(projectId: string): Promise<GitWorktree[]> {
  const project = await storeProject(projectId);
  if (!project?.repo) return [];
  const space = (project.workspaces ?? []).find((entry) => entry.path);
  if (!space?.path) return [];
  const machine = listMachines().find((row) => row.watchtower_id === space.machineId && row.enabled === 1);
  if (!machine) return [];
  const listed = await git(machine, space.path, ['worktree', 'list', '--porcelain'], 30_000);
  if (!listed.ok) return [];
  return parseWorktreeList(listed.text);
}
