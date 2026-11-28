import { describe, expect, it } from 'bun:test';
import {
  BUCKETS,
  compareActivity,
  countBuckets,
  NO_ACTIVITY,
  projectActivity,
  sessionActivity,
  bucketOf,
  newest,
  STALE_AFTER_DAYS,
  STALE_AFTER_MS,
} from './activity';

const DAY = 24 * 60 * 60 * 1_000;
const NOW = 1_800_000_000_000;

describe('stale', () => {
  it('is five days, because that is the rule the tabs name', () => {
    expect(STALE_AFTER_DAYS).toBe(5);
    expect(STALE_AFTER_MS).toBe(5 * DAY);
  });

  it('has exactly the three tabs, in the order they are shown', () => {
    expect(BUCKETS).toEqual(['active', 'stale', 'archived']);
  });
});

describe('bucketOf', () => {
  it('calls anything touched inside five days active', () => {
    expect(bucketOf({ live: false, at: NOW - 4 * DAY }, NOW)).toBe('active');
    // Just inside the line: four days and twenty-three hours.
    expect(bucketOf({ live: false, at: NOW - (STALE_AFTER_MS - 1) }, NOW)).toBe('active');
  });

  it('calls exactly five days stale — the boundary is not active', () => {
    expect(bucketOf({ live: false, at: NOW - STALE_AFTER_MS }, NOW)).toBe('stale');
    expect(bucketOf({ live: false, at: NOW - 6 * DAY }, NOW)).toBe('stale');
  });

  it('never calls something with no history active', () => {
    expect(bucketOf(NO_ACTIVITY, NOW)).toBe('stale');
  });

  it('keeps something live active however old its last recorded event is', () => {
    // A terminal that has been running since last week is not stale: it is the
    // most active thing on the page.
    expect(bucketOf({ live: true, at: NOW - 30 * DAY }, NOW)).toBe('active');
  });

  it('puts archived above activity, so an archive is not undone by its own timestamp', () => {
    expect(bucketOf({ live: true, at: NOW }, NOW, true)).toBe('archived');
    expect(bucketOf(NO_ACTIVITY, NOW, true)).toBe('archived');
  });
});

describe('newest', () => {
  it('keeps the newest time and any live reading', () => {
    expect(newest([{ live: false, at: 5 }, null, { live: true, at: 1 }, { live: false, at: 9 }])).toEqual({
      live: true,
      at: 9,
    });
  });

  it('is no activity at all when there is nothing to read', () => {
    expect(newest([])).toEqual(NO_ACTIVITY);
  });
});

describe('sessionActivity', () => {
  it('is the newest of seen and written', () => {
    expect(sessionActivity({ state: 'closed', last_seen: 300, created_at: 100 })).toEqual({
      live: false,
      at: 300,
    });
    // A session that never came up has only its creation time.
    expect(sessionActivity({ state: 'failed', last_seen: null, created_at: 100 })).toEqual({
      live: false,
      at: 100,
    });
  });

  it('counts a session that is still coming up as live', () => {
    for (const state of ['running', 'pending', 'created']) {
      expect(sessionActivity({ state, last_seen: NOW - 30 * DAY }).live).toBe(true);
    }
    for (const state of ['closed', 'failed', 'unknown']) {
      expect(sessionActivity({ state, last_seen: NOW - 30 * DAY }).live).toBe(false);
    }
  });

  it('says stale for a session with no timestamps at all', () => {
    expect(bucketOf(sessionActivity({ state: 'closed' }), NOW)).toBe('stale');
  });
});

describe('projectActivity', () => {
  it('reads its own record, so a project made a minute ago is active', () => {
    const activity = projectActivity({ state: 'active', createdAt: NOW - 60_000, updatedAt: NOW - 60_000 });
    expect(activity).toEqual({ live: false, at: NOW - 60_000 });
    expect(bucketOf(activity, NOW)).toBe('active');
  });

  it('follows a workspace touch past everything else', () => {
    const activity = projectActivity({
      state: 'active',
      createdAt: NOW - 40 * DAY,
      updatedAt: NOW - 40 * DAY,
      workspaces: [{ state: 'ready', createdAt: NOW - 40 * DAY, lastSeenAt: NOW - DAY }],
    });
    expect(activity.at).toBe(NOW - DAY);
    expect(bucketOf(activity, NOW)).toBe('active');
  });

  it('follows its sessions, because editing the project is not the only work', () => {
    const activity = projectActivity({
      state: 'active',
      createdAt: NOW - 40 * DAY,
      updatedAt: NOW - 40 * DAY,
      sessions: [{ state: 'closed', last_seen: NOW - 2 * DAY }],
    });
    expect(bucketOf(activity, NOW)).toBe('active');
  });

  it('calls a live checkout live, so a long run is never stale', () => {
    const activity = projectActivity({
      state: 'active',
      createdAt: NOW - 40 * DAY,
      workspaces: [{ state: 'live', lastSeenAt: NOW - 30 * DAY }],
    });
    expect(activity.live).toBe(true);
    expect(bucketOf(activity, NOW)).toBe('active');
  });

  it('calls a project with nothing for six weeks stale', () => {
    const activity = projectActivity({ state: 'active', createdAt: NOW - 42 * DAY, updatedAt: NOW - 42 * DAY });
    expect(bucketOf(activity, NOW)).toBe('stale');
  });

  it('puts an archived project in archived whichever way it is busy', () => {
    const activity = projectActivity({
      state: 'archived',
      createdAt: NOW - 42 * DAY,
      workspaces: [{ state: 'live' }],
      sessions: [{ state: 'running', last_seen: NOW }],
    });
    expect(bucketOf(activity, NOW, true)).toBe('archived');
  });

  it('tolerates a row from a gateway that sent less than it promises', () => {
    expect(projectActivity({})).toEqual(NO_ACTIVITY);
    expect(projectActivity({ workspaces: [{}, {}], sessions: [{}] })).toEqual(NO_ACTIVITY);
  });
});

describe('compareActivity', () => {
  it('puts live first, then newest first', () => {
    const rows = [
      { name: 'old', activity: { live: false, at: 10 } },
      { name: 'live', activity: { live: true, at: 1 } },
      { name: 'new', activity: { live: false, at: 99 } },
    ];
    const sorted = [...rows].sort((a, b) => compareActivity(a.activity, b.activity));
    expect(sorted.map((row) => row.name)).toEqual(['live', 'new', 'old']);
  });

  it('is a stable no-op when two rows look the same', () => {
    const same = { live: false, at: 10 };
    expect(compareActivity(same, { ...same })).toBe(0);
  });
});

describe('countBuckets', () => {
  it('counts every tab, including the empty ones', () => {
    expect(
      countBuckets([{ bucket: 'active' }, { bucket: 'active' }, { bucket: 'archived' }]),
    ).toEqual({ active: 2, stale: 0, archived: 1 });
  });
});
