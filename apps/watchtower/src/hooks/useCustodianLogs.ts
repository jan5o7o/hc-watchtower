// The custodian's history for one project, newest first.
//
// The custodian itself keeps no memory — pi runs with `--no-session` and the next
// question starts from the project's facts again — so this is a *record*, not a
// conversation: the gateway writes one row per question (`custodian_log` in
// `server/db.ts`) and this reads them back in the order the tab shows.
//
// One key, exported, because two readers will want it: the tab renders the list,
// and the custodian panel above the tabs invalidates it so the answer it just got
// is already in the history when the person switches tabs.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

/** One question the custodian was asked, and what came back. */
export interface CustodianLogEntry {
  id: number;
  project_id: string;
  /** `state` | `stale` | `next` | `free`. */
  preset: string;
  /** The exact question that was asked — a preset's wording, or the person's own. */
  question: string;
  /** Markdown; null when the call failed. */
  answer: string | null;
  /** Why it failed; null when it answered. */
  error: string | null;
  /** `provider/model` pi reported for this answer, when it reported one. */
  model: string | null;
  /** The hc machine that ran pi; null is the core's own host. */
  machine: string | null;
  ms: number | null;
  /** Epoch ms. */
  asked_at: number;
}

export const custodianLogsKey = (projectId: string) => ['custodian', 'logs', projectId] as const;

/**
 * Reads the log, tolerantly.
 *
 * The gateway and this bundle ship together, but a page can outlive a deploy: a
 * reader that trusts `logs` to be an array turns an older gateway's answer into a
 * render-time throw. Unknown rows are dropped rather than rendered half-empty —
 * a row without a question is not an answer anyone can read.
 */
async function fetchLogs(projectId: string, signal?: AbortSignal): Promise<CustodianLogEntry[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custodian/logs?limit=200`, {
    headers: { accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const body = (await res.json()) as { logs?: unknown } | null;
  const rows = Array.isArray(body?.logs) ? body.logs : [];
  return rows
    .filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object')
    .map((row): CustodianLogEntry => ({
      id: typeof row.id === 'number' ? row.id : 0,
      project_id: typeof row.project_id === 'string' ? row.project_id : projectId,
      preset: typeof row.preset === 'string' ? row.preset : 'free',
      question: typeof row.question === 'string' ? row.question : '',
      answer: typeof row.answer === 'string' ? row.answer : null,
      error: typeof row.error === 'string' ? row.error : null,
      model: typeof row.model === 'string' ? row.model : null,
      machine: typeof row.machine === 'string' ? row.machine : null,
      ms: typeof row.ms === 'number' ? row.ms : null,
      asked_at: typeof row.asked_at === 'number' ? row.asked_at : 0,
    }))
    .filter((entry) => entry.question.length > 0);
}

/**
 * The history of one project's questions.
 *
 * Not polled: an answer is written by a person pressing a button on this page, so
 * the only thing that can add a row is the mutation that invalidates this key.
 * A read that never changes on its own does not need an interval.
 */
export function useCustodianLogs(projectId: string) {
  return useQuery({
    queryKey: custodianLogsKey(projectId),
    queryFn: ({ signal }) => fetchLogs(projectId, signal),
    retry: false,
  });
}

/**
 * Drops one row from the log.
 *
 * The answer is read as text before it is trusted: the gateway is behind nginx
 * and a Cloudflare-fronted instance answers an `/api/` call whose origin is down
 * with an HTML page, so `res.json()` blind is what threw `Unexpected token '<'`
 * on the custodian panel once already. A refusal is the row still being there,
 * and the caller shows the reason instead of pretending it went.
 *
 * The list is invalidated whichever way it ended: a delete that failed changed
 * nothing, and a delete that worked is the row the cache must stop holding.
 */
export function useDeleteCustodianLog(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/custodian/logs/${encodeURIComponent(String(id))}`,
        { method: 'DELETE', headers: { accept: 'application/json' } },
      );
      const text = await res.text();
      let body: { ok?: boolean; error?: string; detail?: string } | null = null;
      try {
        body = text ? (JSON.parse(text) as { ok?: boolean; error?: string; detail?: string }) : null;
      } catch {
        body = null;
      }
      if (!res.ok || body?.ok !== true) {
        throw new Error(
          body?.detail ??
            body?.error ??
            (text && !body ? `the gateway answered ${res.status} with a non-JSON body` : `the gateway answered ${res.status}`),
        );
      }
      return id;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: custodianLogsKey(projectId) });
    },
  });
}
