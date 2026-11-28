// The session list, mapped down to what a *ranking* needs.
//
// Two readers need the same fact — when was this project last used — and they
// must get it from one read: the projects index (which fills its three tabs) and
// the shell's rail (which decides which projects are still active). One query
// key, `['sessions','summary']`, so the two can never disagree about a project's
// newest session.
//
// It is deliberately *not* `['sessions']`: that key carries the full
// `SessionRecord` (with `kind`, `session_path`, …) and is read by the sessions
// view and the chat. Sharing it once meant whichever fetch landed last decided
// what the other saw, and a chat opened without its `kind`. The summary is a
// separate shape for a separate question.
//
// The parse is tolerant on purpose: `/api/sessions` comes from this gateway, but
// an older one can be a version behind, and a row that is missing a field must
// degrade to "less", not throw inside a render.
import { useQuery } from '@tanstack/react-query';
import { usageOf, type RunUsage } from '../lib/usage';

export interface SessionSummary {
  id: string;
  /** The watchtower project this session belongs to; null for a direct session. */
  project_id: string | null;
  machine_id: string;
  agent_name: string | null;
  title: string | null;
  /** `pi` or `terminal`: a terminal session is a shell with no model. */
  kind: string | null;
  state: string;
  /** When the gateway last saw the terminal alive. */
  last_seen: number | null;
  /** When the row was written — the only timestamp a session that never came up has. */
  created_at: number | null;
  /** What the run cost, when the gateway recorded it; null is "not recorded". */
  usage?: RunUsage | null;
}

const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const asNullableString = (value: unknown): string | null => {
  const text = asString(value);
  return text.length > 0 ? text : null;
};

/** One `/api/sessions` entry, or null when it has no id to key it by. */
export function toSessionSummary(value: unknown): SessionSummary | null {
  const session = asRecord(value);
  if (!session) return null;
  const id = asString(session.id);
  if (!id) return null;
  return {
    id,
    project_id: asNullableString(session.project_id),
    machine_id: asString(session.machine_id, 'unknown machine'),
    agent_name: asNullableString(session.agent_name),
    title: asNullableString(session.title),
    kind: asNullableString(session.kind),
    state: asString(session.state, 'unknown'),
    last_seen: asNumber(session.last_seen),
    created_at: asNumber(session.created_at),
    usage: usageOf(session.usage),
  };
}

/**
 * Two entries with the same id — or two with no id at all — would become one
 * React key for two rows, and a row's own toggle would then land on a different
 * project than the one it shows. Ids are made unique here rather than trusted.
 */
function uniqueId(wanted: string, seen: Set<string>): string {
  let id = wanted;
  let n = 1;
  while (seen.has(id)) id = `${wanted}#${++n}`;
  seen.add(id);
  return id;
}

export async function fetchSessionSummaries(signal: AbortSignal): Promise<SessionSummary[]> {
  const res = await fetch('/api/sessions', { headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error('/api/sessions did not return JSON');
  }
  if (!Array.isArray(body)) {
    throw new Error('/api/sessions did not return a list of sessions');
  }

  const seen = new Set<string>();
  const rows: SessionSummary[] = [];
  for (const entry of body) {
    const session = toSessionSummary(entry);
    if (!session) continue;
    rows.push({ ...session, id: uniqueId(session.id, seen) });
  }
  return rows;
}

/**
 * The shared read. A failure here is deliberately quiet at its call sites: the
 * project list still knows the projects, so a project with no session activity
 * reads as "nothing recorded" rather than as an error page.
 */
export function useSessionsSummary() {
  return useQuery({
    queryKey: ['sessions', 'summary'],
    queryFn: ({ signal }) => fetchSessionSummaries(signal),
    retry: false,
    refetchInterval: 10_000,
  });
}
