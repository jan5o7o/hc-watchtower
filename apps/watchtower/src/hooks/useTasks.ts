// The cards, read for the one fact a session row needs: which session a card
// started.
//
// `/api/tasks` is a plain forward to the store. Deliberately not `/api/board`:
// that read joins each card to hc, applies hand-offs and can start a queued
// card, and none of that belongs on a page whose only question is "what kind of
// session is this row". The pointer (`sessionId`) already lives on the card, so
// this is a projection of the store's truth, not a second copy of it: a deleted
// card stops claiming a session, and a run started before this list had icons
// is still a task run.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

export const TASKS_KEY = ['tasks'] as const;

/** A card's id, title and the session it points at. Everything else is noise here. */
interface TaskRow {
  id?: unknown;
  title?: unknown;
  sessionId?: unknown;
}

export interface TaskSession {
  taskId: string;
  title: string;
}

async function fetchTasks(signal?: AbortSignal): Promise<TaskRow[]> {
  // `archived=all`: a run started by a card does not stop being that card's run
  // when the card leaves the board, and an archived card's session must keep its
  // task icon in the sessions list.
  const res = await fetch('/api/tasks?archived=all', { headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? (body as TaskRow[]) : [];
}

/**
 * Session id → the card that started it.
 *
 * Tolerant by design: a gateway or store that answers a shape this build does not
 * know leaves the map short, which only means a row falls back to the kind
 * stored on the session — never a render-time throw from an icon.
 */
export function useTaskSessions(enabled = true): Map<string, TaskSession> {
  const query = useQuery({
    queryKey: TASKS_KEY,
    queryFn: ({ signal }) => fetchTasks(signal),
    enabled,
    retry: false,
    // The list it annotates is polled every 10 s; a card's `sessionId` only
    // changes when a run starts, so a slower read is enough to keep up.
    refetchInterval: 30_000,
  });

  return useMemo(() => {
    const map = new Map<string, TaskSession>();
    for (const row of query.data ?? []) {
      if (typeof row.sessionId !== 'string' || row.sessionId.length === 0) continue;
      const taskId = typeof row.id === 'string' ? row.id : '';
      map.set(row.sessionId, {
        taskId,
        title: typeof row.title === 'string' ? row.title : taskId,
      });
    }
    return map;
  }, [query.data]);
}
