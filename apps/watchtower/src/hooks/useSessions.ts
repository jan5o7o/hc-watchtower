// Session tracking: creating, listing and closing app-owned sessions.
//
// A session is a named herdr workspace holding one pi agent. Creation spans
// several remote round trips, so the mutation is slow on purpose — the UI must
// show it as pending (the row is written before the first remote call, so a
// reload mid-create still shows it) rather than appearing to hang.
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { RunUsage } from '../lib/usage';

export type SessionState = 'pending' | 'created' | 'running' | 'failed' | 'closed';

export interface SessionRecord {
  id: string;
  machine_id: string;
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
  agent_name: string | null;
  session_path: string | null;
  state: SessionState;
  state_seq: number | null;
  title: string | null;
  error: string | null;
  /** The watchtower project this session belongs to; null for a direct session. */
  project_id: string | null;
  /** `pi`, or `terminal` for a shell with no model and no transcript. */
  kind?: string;
  project_name: string | null;
  /**
   * The worktree this session was created in, when it was created in one — the
   * gateway resolves it from the cwd, so every creator is tagged, not just the
   * form that offers the choice.
   */
  worktree_id?: string | null;
  /** That worktree's branch, as a snapshot: the row can be removed with its change. */
  worktree_branch?: string | null;
  /**
   * What the run cost, recorded by the gateway when it ended (and refreshed on
   * a settled turn). Null is "not recorded" — a shell, a run whose log was gone,
   * or an old row — which reads as nothing rather than as zero.
   */
  usage?: RunUsage | null;
  created_at: number | null;
  last_seen: number | null;
}

export interface CreateResult {
  ok: boolean;
  session?: SessionRecord;
  error?: string;
}

export interface UseSessionsOptions {
  /**
   * An archive row asks for the list only when it is opened, so the caller can
   * turn the read off until then. The key stays `['sessions']`: this is the same
   * answer every other reader shares, only observed on request.
   */
  enabled?: boolean;
  /**
   * `false` for a settled session (an archived card's run): its row and its log
   * are final, so polling the machine for them is a remote read for nothing.
   */
  refetchInterval?: number | false;
}

export function useSessions(options: UseSessionsOptions = {}) {
  return useQuery({
    queryKey: ['sessions'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/sessions', { headers: { accept: 'application/json' }, signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return (await res.json()) as SessionRecord[];
    },
    enabled: options.enabled ?? true,
    refetchInterval: options.refetchInterval ?? 10_000,
  });
}

/**
 * Writes a session the server has just answered with into the list cache.
 *
 * Creating a session ends by navigating to its chat, and that navigation
 * happens the moment the POST resolves — before the list refetch can carry the
 * new row. Without this, the chat route mounts with a session id the cache has
 * never seen, so `SessionsView` cannot resolve its open session and falls back
 * to rendering the *index*: the reader saw the session list flash and then the
 * chat appear, which is the jank this exists to remove.
 *
 * The row is never invented here: it is the one the gateway returned, which
 * already reflects backend state (`running`, with a pane id), because the POST
 * does not answer until the terminal exists.
 */
function upsertSessionRow(client: QueryClient, session: SessionRecord): void {
  client.setQueryData<SessionRecord[]>(['sessions'], (rows) => {
    // No list yet: leave it alone and let the query's own fetch fill it in.
    // `SessionsView` holds a panel for exactly that case.
    if (!rows) return rows;
    const at = rows.findIndex((row) => row.id === session.id);
    if (at === -1) return [session, ...rows];
    const next = rows.slice();
    next[at] = { ...next[at], ...session };
    return next;
  });
}

export function useCreateSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      machineId: string;
      name: string;
      cwd?: string;
      projectId?: string | null;
      projectName?: string | null;
      kind?: 'pi' | 'terminal';
    }): Promise<CreateResult> => {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      // 4xx carries a useful reason in the body, so parse before throwing.
      return (await res.json()) as CreateResult;
    },
    onSuccess: (result) => {
      if (result.ok && result.session) upsertSessionRow(client, result.session);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['fleet'] });
    },
  });
}

export function useCloseSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/close`, { method: 'POST' });
      return (await res.json()) as CreateResult;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['fleet'] });
    },
  });
}

/**
 * Removes a **failed** session's row.
 *
 * Deliberately not a synonym for close: a failed row is one whose create never
 * finished (or whose terminal died under it), so there is no transcript to
 * resume and no record to keep — `close` would turn it into one, which is a
 * claim about a session that never ran. The gateway owns the rule (only a failed
 * row, and only once its terminal is gone), so a refusal is a normal answer with
 * the reason in it: the caller shows that line and the row stays where it was.
 */
export function useDeleteSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      return (await res.json()) as { ok: boolean; error?: string; code?: string };
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['fleet'] });
    },
  });
}

/**
 * Cancels the running turn. The server sends Escape into the pi TUI and reports
 * the agent status afterwards, so the UI can show that it really stopped.
 */
/**
 * Reopens a closed session on the machine that owns its transcript. The server
 * refuses if another live agent already reports that path, or if the log is gone.
 */
export function useResumeSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/resume`, { method: 'POST' });
      return (await res.json()) as CreateResult & { code?: string };
    },
    onSuccess: (result) => {
      // A resumed session is a row the cache already has in state `closed`;
      // replacing it keeps the chat from opening onto "closed" and then
      // correcting itself on the next poll.
      if (result.ok && result.session) upsertSessionRow(client, result.session);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['fleet'] });
    },
  });
}

export function useCancelSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      return (await res.json()) as CreateResult;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['transcript'] });
    },
  });
}

/**
 * Brings a session the app did not create under management so it can be read.
 *
 * `code: 'log_unavailable'` means there is nothing readable to show — a rotated
 * or deleted log, or an unreachable machine — and the UI should say so plainly
 * rather than opening an empty panel.
 */
export function useAdoptSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      machineId: string;
      sessionPath: string;
      paneId?: string | null;
      agentName?: string | null;
      title?: string | null;
    }) => {
      const res = await fetch('/api/sessions/adopt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return (await res.json()) as CreateResult & { code?: string };
    },
    onSuccess: (result) => {
      // Adopted outside the app, so the list has never seen it; writing it in
      // means the chat opens on the row instead of flashing the index first.
      if (result.ok && result.session) upsertSessionRow(client, result.session);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}

export function useReconcileSessions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/sessions/reconcile', { method: 'POST' });
      return (await res.json()) as { checked: number; changed: number };
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: ['fleet'] });
    },
  });
}
