import { describe, expect, it } from 'bun:test';
import {
  isActivityTab,
  partitionSessions,
  sessionTabCounts,
  SESSION_TABS,
  type SessionTab,
} from './sessionTabs';
import { STALE_AFTER_MS } from './activity';

const DAY = 24 * 60 * 60 * 1_000;
const NOW = 1_800_000_000_000;

/** A minimal session row with every field the partition reads. */
function row(over: {
  id: string;
  state?: string;
  project_id?: string | null;
  last_seen?: number | null;
  created_at?: number | null;
}) {
  return { state: over.state ?? 'running', project_id: over.project_id ?? null, ...over };
}

describe('SESSION_TABS', () => {
  it('is five tabs in the order they are shown, activity first', () => {
    expect(SESSION_TABS).toEqual(['active', 'stale', 'archived', 'closed', 'untracked']);
  });
});

describe('isActivityTab', () => {
  it('names the first three as activity buckets and the other two as not', () => {
    for (const tab of ['active', 'stale', 'archived'] as SessionTab[]) expect(isActivityTab(tab)).toBe(true);
    for (const tab of ['closed', 'untracked'] as SessionTab[]) expect(isActivityTab(tab)).toBe(false);
  });
});

describe('partitionSessions', () => {
  it('takes every closed row out of the activity list', () => {
    const rows = [
      row({ id: 'a', state: 'running', last_seen: NOW }),
      row({ id: 'b', state: 'closed', last_seen: NOW - DAY }),
    ];
    const { activity, closed } = partitionSessions(rows, undefined, NOW);
    expect(activity.map((r) => r.row.id)).toEqual(['a']);
    expect(closed.map((r) => r.row.id)).toEqual(['b']);
  });

  it('ranks the activity list newest first, live before settled', () => {
    const rows = [
      row({ id: 'old', state: 'failed', last_seen: NOW - 3 * DAY }),
      row({ id: 'live', last_seen: NOW - 30 * DAY }),
      row({ id: 'new', state: 'failed', last_seen: NOW - DAY }),
    ];
    // Only `live` is still running, so it stays live however old its last event
    // is and sorts to the front; the settled two fall back to newest first.
    const { activity } = partitionSessions(rows, undefined, NOW);
    expect(activity.map((r) => r.row.id)).toEqual(['live', 'new', 'old']);
  });

  it('ranks closed newest first like activity', () => {
    const rows = [
      row({ id: 'old', state: 'closed', last_seen: NOW - 3 * DAY }),
      row({ id: 'new', state: 'closed', last_seen: NOW - DAY }),
    ];
    const { closed } = partitionSessions(rows, undefined, NOW);
    expect(closed.map((r) => r.row.id)).toEqual(['new', 'old']);
  });

  it('puts a closed session in closed even when its activity would be active', () => {
    const rows = [row({ id: 'c', state: 'closed', last_seen: NOW })];
    const { activity, closed } = partitionSessions(rows, undefined, NOW);
    expect(activity).toEqual([]);
    expect(closed.map((r) => r.row.id)).toEqual(['c']);
    // It is still classified, so the closed tab could rank it if it re-opened.
    expect(closed[0].bucket).toBe('active');
  });

  it('makes an archived project\'s non-closed session archived', () => {
    const projectStateById = new Map([['p1', 'archived']]);
    const { activity } = partitionSessions(
      [row({ id: 'a', state: 'running', project_id: 'p1', last_seen: NOW })],
      projectStateById,
      NOW,
    );
    expect(activity[0].bucket).toBe('archived');
  });

  it('only buckets a closed row by activity for ranking, not membership', () => {
    const projectStateById = new Map([['p1', 'archived']]);
    const { closed } = partitionSessions(
      [row({ id: 'c', state: 'closed', project_id: 'p1', last_seen: NOW })],
      projectStateById,
      NOW,
    );
    expect(closed.map((r) => r.row.id)).toEqual(['c']);
  });

  it('treats a missing project state as active (nothing archivally claimed)', () => {
    const { activity } = partitionSessions(
      [row({ id: 'a', state: 'running', project_id: 'p1', last_seen: NOW })],
      new Map(), // no row for p1
      NOW,
    );
    expect(activity[0].bucket).toBe('active');
  });

  it('is empty for no rows and no panes', () => {
    expect(partitionSessions([], undefined, NOW)).toEqual({ activity: [], closed: [] });
  });
});

describe('sessionTabCounts', () => {
  it('counts the three activity buckets plus closed and untracked separately', () => {
    const projectId = 'p1';
    const partition = partitionSessions(
      [
        row({ id: 'a', state: 'running', last_seen: NOW, project_id: projectId }),
        // active would be my first thought; closed takes it out of activity.
        row({ id: 'b', state: 'closed', last_seen: NOW - DAY, project_id: projectId }),
        row({ id: 'c', state: 'failed', last_seen: NOW - 10 * DAY, project_id: projectId }),
      ],
      new Map(),
      NOW,
    );
    // b is running -> active, c failed 10 days ago -> stale.
    expect(sessionTabCounts(partition, 3)).toEqual({
      active: 1,
      stale: 1,
      archived: 0,
      closed: 1,
      untracked: 3,
    });
  });

  it('counts the boundary as stale, like the shared rule', () => {
    const partition = partitionSessions(
      [row({ id: 'old', state: 'failed', last_seen: NOW - STALE_AFTER_MS })],
      new Map(),
      NOW,
    );
    expect(sessionTabCounts(partition)).toEqual({ active: 0, stale: 1, archived: 0, closed: 0, untracked: 0 });
  });
});