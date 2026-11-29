import { describe, expect, it } from 'bun:test';
import { STALE_AFTER_MS } from './activity';
import { railProjects, type RailProject } from './navProjects';

const DAY = 24 * 60 * 60 * 1_000;
const NOW = 1_800_000_000_000;

const project = (over: Partial<RailProject> & { id: string }): RailProject => ({
  name: over.id,
  state: 'active',
  createdAt: NOW - 40 * DAY,
  updatedAt: NOW - DAY,
  ...over,
});

const rail = (projects: RailProject[], over: Partial<Parameters<typeof railProjects>[0]> = {}) =>
  railProjects({
    projects,
    sessionsByProject: new Map(),
    now: NOW,
    ...over,
  });

describe('railProjects', () => {
  it('keeps a project edited inside five days', () => {
    const rows = rail([project({ id: 'fresh', updatedAt: NOW - 2 * DAY })]);
    expect(rows.map((row) => row.id)).toEqual(['fresh']);
  });

  it('drops a stale project — the rail is not the index', () => {
    const rows = rail([project({ id: 'old', updatedAt: NOW - STALE_AFTER_MS })]);
    expect(rows).toEqual([]);
  });

  it('drops an archived project even when it was just touched', () => {
    // Archiving writes the project's own record, so `updatedAt` is *now* for a
    // project that was archived a second ago. The bucket is a decision, not a
    // measurement, and it has to win.
    const rows = rail([project({ id: 'put-away', state: 'archived', updatedAt: NOW })]);
    expect(rows).toEqual([]);
  });

  it('keeps a project whose only activity is a recent session', () => {
    // A project renamed a month ago, used yesterday: the tab calls it active and
    // the rail has to agree.
    const rows = rail([project({ id: 'used', updatedAt: NOW - 30 * DAY })], {
      sessionsByProject: new Map([['used', [{ state: 'closed', last_seen: NOW - DAY }]]]),
    });
    expect(rows.map((row) => row.id)).toEqual(['used']);
  });

  it('keeps a project whose only activity is a live workspace', () => {
    const rows = rail([
      project({
        id: 'checkout',
        updatedAt: null,
        createdAt: null,
        workspaces: [{ state: 'live', createdAt: NOW - 60 * DAY, lastSeenAt: NOW - 60 * DAY }],
      }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['checkout']);
  });

  it('always keeps the project whose page is open', () => {
    const rows = rail(
      [
        project({ id: 'open', state: 'archived', updatedAt: NOW - 60 * DAY }),
        project({ id: 'fresh', updatedAt: NOW }),
      ],
      { activeProjectId: 'open' },
    );
    expect(rows.map((row) => row.id).sort()).toEqual(['fresh', 'open']);
  });

  it('orders live first, then newest, like the Active tab', () => {
    const rows = rail(
      [
        project({ id: 'older', updatedAt: NOW - 2 * DAY }),
        project({ id: 'newer', updatedAt: NOW - DAY }),
        project({ id: 'running', updatedAt: NOW - 4 * DAY }),
      ],
      {
        sessionsByProject: new Map([
          ['running', [{ state: 'running', last_seen: NOW - 4 * DAY }]],
        ]),
      },
    );
    expect(rows.map((row) => row.id)).toEqual(['running', 'newer', 'older']);
  });

  it('caps the rail, because the rail is the short path', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      project({ id: `p${i}`, updatedAt: NOW - (i + 1) * 1_000 }),
    );
    const rows = rail(many);
    expect(rows).toHaveLength(8);
    expect(rows[0].id).toBe('p0');
    expect(rows[7].id).toBe('p7');
  });

  it('carries the board counts through, and zero when there are none', () => {
    const rows = rail([project({ id: 'busy' }), project({ id: 'quiet', updatedAt: NOW - 2 * DAY })], {
      counts: new Map([['busy', { live: 2, attention: 1 }]]),
    });
    expect(rows.find((row) => row.id === 'busy')).toMatchObject({ live: 2, attention: 1 });
    expect(rows.find((row) => row.id === 'quiet')).toMatchObject({ live: 0, attention: 0 });
  });

  it('treats an unknown state as active, not archived', () => {
    // An older store may not report `state` at all; the flag is opt-in, so
    // "missing" must never read as "put away".
    const rows = rail([project({ id: 'old-store', state: null })]);
    expect(rows.map((row) => row.id)).toEqual(['old-store']);
  });

  it('breaks ties by name, so two reads that changed nothing never reshuffle', () => {
    const rows = rail([
      project({ id: 'b', name: 'beta', updatedAt: NOW - DAY }),
      project({ id: 'a', name: 'alpha', updatedAt: NOW - DAY }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['a', 'b']);
  });
});
