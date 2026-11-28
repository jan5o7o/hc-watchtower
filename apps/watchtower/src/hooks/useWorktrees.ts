// A project's worktrees: the checkouts this gateway cut, and the ones git has.
//
// Two reads in one answer (`GET /api/worktrees?project=`): the rows this gateway
// created — removable, because it made them — and `git worktree list` on that
// machine, which is what a person's own `git worktree add` leaves behind. Both are
// checkouts a card can be started in; only the first is ours to delete, and the
// list keeps the difference visible rather than merging them.
//
// A worktree row is `exists: boolean | null` — **three** answers. `false` is "the
// directory is gone", `null` is "that machine could not be asked", and the two are
// not the same fact: one is a reason to forget the row, the other a reason to
// leave it alone. Nothing in this file treats `null` as gone.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { worktreesKey } from '../lib/worktrees';

export interface WorktreeEntry {
  id: string;
  project_id: string;
  machine_id: string;
  machineLabel: string;
  hcMachine: string | null;
  /** The checkout it was cut from, on that machine. */
  repo_path: string;
  path: string;
  branch: string;
  base_branch: string | null;
  title: string | null;
  created_at: number;
  /** Where it is served, when someone said so (the app does not host it). */
  preview_url?: string | null;
  /**
   * Whether anything answers there: `true`/`false`, or `null` when there is no URL
   * (or it could not be asked). It is a probe of the *address*, not a claim that
   * the right checkout is behind it.
   */
  preview_live?: boolean | null;
  /** There / gone / could not be asked. See the note above. */
  exists: boolean | null;
  /** How many cards of this project name this directory (`cwd`). */
  cards?: number;
  /** How many sessions were created in it (live or ended). */
  sessions?: number;
}

/** One checkout git knows about, whether this gateway cut it or a person did. */
export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
}

export interface WorktreesAnswer {
  worktrees: WorktreeEntry[];
  git: GitWorktreeEntry[];
  /** False for a workspace-anchored project: no repo, so nothing to cut from. */
  repo: boolean;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function errorOf(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (typeof record.detail === 'string' && record.detail) return record.detail;
    if (typeof record.error === 'string' && record.error) return record.error;
  }
  return fallback;
}

export function useWorktrees(projectId: string, enabled = true) {
  return useQuery({
    queryKey: worktreesKey(projectId),
    queryFn: async ({ signal }): Promise<WorktreesAnswer> => {
      const res = await fetch(`/api/worktrees?project=${encodeURIComponent(projectId)}`, {
        headers: { accept: 'application/json' },
        signal,
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body, `worktrees answered ${res.status}`));
      const record = (body ?? {}) as { worktrees?: unknown; git?: unknown; repo?: unknown };
      const rows = Array.isArray(record.worktrees) ? record.worktrees : [];
      const git = Array.isArray(record.git) ? record.git : [];
      return {
        worktrees: rows.filter(
          (row): row is WorktreeEntry => !!row && typeof row === 'object' && typeof (row as WorktreeEntry).id === 'string',
        ),
        git: git.filter(
          (row): row is GitWorktreeEntry => !!row && typeof row === 'object' && typeof (row as GitWorktreeEntry).path === 'string',
        ),
        // An older gateway does not say: assume it can, so the form stays.
        repo: record.repo !== false,
      };
    },
    enabled,
    retry: false,
    // Not polled: nothing else creates these, and a list that re-read itself while
    // a person was naming a branch would be a second answer to their question.
    staleTime: 15_000,
  });
}

export function useCreateWorktree(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      machineId: string;
      branch: string;
      base?: string;
      title?: string;
      previewUrl?: string;
    }) => {
      const res = await fetch('/api/worktrees', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, ...input }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body, `the gateway answered ${res.status}`));
      return (body as { worktree?: WorktreeEntry }).worktree ?? null;
    },
    onSettled: () => client.invalidateQueries({ queryKey: worktreesKey(projectId) }),
  });
}

/**
 * Records where a worktree is being served, or clears it.
 *
 * The app never hosts the preview: a dev server or a built instance does. This is
 * the one place its address is kept, so the panel can link it and the agent can be
 * told to look at it.
 */
export function useSetWorktreePreview(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; previewUrl: string }) => {
      const res = await fetch(`/api/worktrees/${encodeURIComponent(input.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ previewUrl: input.previewUrl }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body, `the gateway answered ${res.status}`));
      return (body as { previewUrl: string | null }).previewUrl;
    },
    onSettled: () => client.invalidateQueries({ queryKey: worktreesKey(projectId) }),
  });
}

/**
 * Removes a worktree, or refuses with the files that would be lost.
 *
 * `force` is the second press, after that list has been read. A removal also
 * refreshes the board: a card that named the directory keeps its own record, but
 * the checkout it started in is gone, and the list is the page that says so.
 */
export function useRemoveWorktree(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; force?: boolean }) => {
      const res = await fetch(`/api/worktrees/${encodeURIComponent(input.id)}${input.force ? '?force=1' : ''}`, {
        method: 'DELETE',
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body, `the gateway answered ${res.status}`));
      return body as { id: string; path: string; branch: string };
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: worktreesKey(projectId) });
      void client.invalidateQueries({ queryKey: ['board', projectId] });
    },
  });
}
