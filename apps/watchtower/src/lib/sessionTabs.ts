// The sessions index's five tabs, decided here.
//
// The projects index keeps the shared three-tab rule from `activity.ts`. The
// sessions list adds two more buckets that are not doors into the same rule:
// a **closed** session is a record (it left the activity list, wherever its
// last activity would have placed it), and a pane herdr can see but this app
// does *not* track is not a session row at all. So this lib owns the
// five-way partition and counts, pure and testable without a server.
//
// The one rule shared with the projects page — the three activity buckets from
// `bucketOf` — is reused unchanged, because a session's activity should answer
// the same way a project's does. Only the *membership* differs: closed rows
// are classified too but never counted toward activity; they live in `closed`.
import {
  bucketOf,
  compareActivity,
  sessionActivity,
  type Activity,
  type Bucket,
} from './activity';

/** The five tabs, in the order they are shown. */
export type SessionTab = Bucket | 'closed' | 'untracked';

export const SESSION_TABS: readonly SessionTab[] = ['active', 'stale', 'archived', 'closed', 'untracked'];

/** The first three are activity buckets (the shared `Bucket`); the last two are not. */
export function isActivityTab(tab: SessionTab): tab is Bucket {
  return tab === 'active' || tab === 'stale' || tab === 'archived';
}

/** A row the index ranked: its activity and the activity bucket it belongs in. */
export interface RankedRow<R extends SessionRowLike = SessionRowLike> {
  row: R;
  activity: Activity;
  bucket: Bucket;
}

/** The slice of a session row this lib reads (kept thin so tests need no wire type). */
export interface SessionRowLike {
  state?: string | null;
  project_id?: string | null;
}

export interface SessionPartition<R extends SessionRowLike> {
  /** Non-closed sessions, ranked newest-first (the three activity tabs). */
  activity: RankedRow<R>[];
  /** Closed sessions only, ranked the same way (the exclusive home of closed). */
  closed: RankedRow<R>[];
}

/**
 * Split tracked rows into the two lists the five-tab bar reads.
 *
 * `closed` is measured first and taken out of the activity list, so a session
 * is either a record (closed) or an activity row — never both, and never in
 * an activity tab by accident of when it closed. The activity list only holds
 * non-closed rows; archiving still wins over activity, exactly as it does for
 * a project.
 */
export function partitionSessions<R extends SessionRowLike>(
  rows: R[],
  projectStateById: ReadonlyMap<string, string | undefined> | undefined,
  now: number,
): SessionPartition<R> {
  const activity: RankedRow<R>[] = [];
  const closed: RankedRow<R>[] = [];
  for (const row of rows) {
    const act = sessionActivity(row);
    const archived = row.project_id ? projectStateById?.get(row.project_id) === 'archived' : false;
    const entry: RankedRow<R> = { row, activity: act, bucket: bucketOf(act, now, archived) };
    (row.state === 'closed' ? closed : activity).push(entry);
  }
  activity.sort((a, b) => compareActivity(a.activity, b.activity));
  closed.sort((a, b) => compareActivity(a.activity, b.activity));
  return { activity, closed };
}

/** How many rows each of the five tabs holds. */
export function sessionTabCounts<R extends SessionRowLike>(
  partition: SessionPartition<R>,
  untracked = 0,
): Record<SessionTab, number> {
  const counts: Record<SessionTab, number> = { active: 0, stale: 0, archived: 0, closed: 0, untracked };
  for (const entry of partition.activity) counts[entry.bucket] += 1;
  counts.closed = partition.closed.length;
  return counts;
}