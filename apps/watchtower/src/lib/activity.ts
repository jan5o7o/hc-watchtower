// What "activity" means, and when a thing has gone stale — in one place.
//
// Both indexes (projects and sessions) answer the same three-way question, and
// they must answer it the same way: the tab a row is in is a claim about the
// world, so two copies of the rule would be two different claims about the same
// project. Nothing here renders; it is a pure function of the rows a page has
// already read, so it can be tested without a server or a DOM.
//
// The rule (the owner's): a thing nobody has touched for five days is **stale**.
// Five days covers a weekend plus a bit — long enough that a project you paused
// on Friday is not called abandoned on Monday, short enough that one you walked
// away from reads as walked away from within a week.
export const STALE_AFTER_DAYS = 5;
export const STALE_AFTER_MS = STALE_AFTER_DAYS * 24 * 60 * 60 * 1_000;

/** The three tabs. `archived` is a decision; the other two are a measurement. */
export type Bucket = 'active' | 'stale' | 'archived';

export const BUCKETS: readonly Bucket[] = ['active', 'stale', 'archived'];

export const BUCKET_LABEL: Record<Bucket, string> = {
  active: 'Active',
  stale: 'Stale',
  archived: 'Archived',
};

/** What a page knows about one row's life: the newest event, and whether one is happening now. */
export interface Activity {
  /** Something is happening right now (a running session, a live checkout). */
  live: boolean;
  /**
   * Epoch ms of the newest *recorded* event. `0` means "nothing was ever
   * recorded", which is deliberately older than any real timestamp — a row with
   * no history is stale, not fresh.
   */
  at: number;
}

export const NO_ACTIVITY: Activity = { live: false, at: 0 };

const LIVE_SESSION_STATES = new Set(['running', 'pending', 'created']);
const LIVE_WORKSPACE_STATES = new Set(['live', 'provisioning']);

/** The newest of several readings, keeping "live" if any of them is. */
export function newest(readings: Array<Activity | null | undefined>): Activity {
  let live = false;
  let at = 0;
  for (const reading of readings) {
    if (!reading) continue;
    if (reading.live) live = true;
    if (reading.at > at) at = reading.at;
  }
  return { live, at };
}

/** A time that may be `null` from the wire, in epoch ms or `0`. */
const time = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

export interface ActivitySession {
  state?: string | null;
  /** When the gateway last saw the terminal alive. */
  last_seen?: number | null;
  /** When the row was written — the only timestamp a session that never came up has. */
  created_at?: number | null;
}

/**
 * A session's activity is its own: the newest moment it was seen, and whether it
 * is live. A closed session is not stale because it was closed — a chat you
 * finished yesterday is activity from yesterday, and calling it stale tomorrow
 * would be a lie about when you used it.
 */
export function sessionActivity(session: ActivitySession): Activity {
  return {
    live: LIVE_SESSION_STATES.has(String(session.state ?? '')),
    at: Math.max(time(session.last_seen), time(session.created_at)),
  };
}

export interface ActivityWorkspace {
  state?: string | null;
  createdAt?: number | null;
  lastSeenAt?: number | null;
}

export interface ActivityProject {
  /** `'active' | 'archived'` on the wire; anything else counts as active. */
  state?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  workspaces?: ActivityWorkspace[];
  /** The sessions filed under this project, when the caller has them. */
  sessions?: ActivitySession[];
}

/**
 * A project's activity is the newest thing that happened *to it or inside it*:
 * its own record (created, renamed, archived), any workspace touch, and any of
 * its sessions.
 *
 * The project's own `updatedAt` is the edit time and starting a session does not
 * bump it — which is why it is not the whole answer (the rail's liveness rule
 * says the same thing). It is still *an* answer: a project you renamed yesterday
 * was worked on yesterday, and a project created a minute ago has activity even
 * though it has no sessions and no checkout yet.
 */
export function projectActivity(project: ActivityProject): Activity {
  const readings: Activity[] = [
    { live: false, at: Math.max(time(project.createdAt), time(project.updatedAt)) },
  ];
  for (const workspace of project.workspaces ?? []) {
    readings.push({
      live: LIVE_WORKSPACE_STATES.has(String(workspace.state ?? '')),
      at: Math.max(time(workspace.lastSeenAt), time(workspace.createdAt)),
    });
  }
  for (const session of project.sessions ?? []) readings.push(sessionActivity(session));
  return newest(readings);
}

/**
 * The tab a row belongs in.
 *
 * Order matters: **archived wins over any activity**, because it is a decision a
 * person made about where the row should be, and a project you archived an hour
 * ago must not reappear in Active just because archiving touched its timestamp.
 */
export function bucketOf(activity: Activity, now: number, archived = false): Bucket {
  if (archived) return 'archived';
  if (activity.live) return 'active';
  return now - activity.at < STALE_AFTER_MS ? 'active' : 'stale';
}

/**
 * Newest first, live before settled — within a tab, "what is happening" then
 * "what did I do last", which is the same order the project page's session list
 * uses. Ties fall back to the caller's name comparison so the list never
 * reshuffles between two reads that changed nothing.
 */
export function compareActivity(a: Activity, b: Activity): number {
  if (a.live !== b.live) return a.live ? -1 : 1;
  return b.at - a.at;
}

/** How many rows each tab holds, for the labels. */
export function countBuckets(rows: Array<{ bucket: Bucket }>): Record<Bucket, number> {
  const counts: Record<Bucket, number> = { active: 0, stale: 0, archived: 0 };
  for (const row of rows) counts[row.bucket] += 1;
  return counts;
}
