// A failed session's row is removable, and only a failed one is.
//
// The rule is what this file pins, because the rule is the whole feature: a
// failed row has no transcript to read and no process to resume, while every
// other row is either work in progress (terminate it) or a record the archive
// still reads (leave it). The gateway's own call to hc is not exercised here —
// a row with no `pane_id` is the normal failed row (nothing was ever started),
// and the liveness branch is the pure rule below it.
//
// Runs against the scratch cache from `tests/preload.ts`, like every db-backed
// suite.
import { afterEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import { deleteSession, removalRefusal } from './lifecycle';

const created: string[] = [];

function row(state: string, patch: { pane?: string | null; error?: string | null } = {}): string {
  const id = `delete-test-${crypto.randomUUID()}`;
  db.run(
    `INSERT INTO session (id, machine_id, state, created_at, last_seen, pane_id, error, kind)
     VALUES (?, 'local', ?, ?, ?, ?, ?, 'pi')`,
    [id, state, Date.now(), Date.now(), patch.pane ?? null, patch.error ?? null],
  );
  created.push(id);
  return id;
}

const exists = (id: string): boolean => db.query('SELECT id FROM session WHERE id = ?').get(id) !== null;

afterEach(() => {
  const ids = created.splice(0);
  if (ids.length === 0) return;
  db.run(`DELETE FROM session WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
});

describe('what a removal may take', () => {
  test('a failed row whose terminal is over is removable', () => {
    expect(removalRefusal('failed', false)).toBeNull();
  });

  test('a failed row that still owns a live terminal is refused, so nothing is orphaned', () => {
    // A terminal hc is still running is a handle this app would lose: the row is
    // the only place its address is written down.
    const refusal = removalRefusal('failed', true);
    expect(refusal?.code).toBe('run_active');
    expect(refusal?.error).toContain('still live');
  });

  test('every other state is refused, and says which fact it is', () => {
    for (const state of ['pending', 'created', 'running']) {
      expect(removalRefusal(state, false)?.code).toBe('session_is_live');
    }
    // A closed row is not clutter: its transcript is what a closed card's log
    // and the archive read, and `resume` is the way back into it.
    expect(removalRefusal('closed', false)?.code).toBe('session_is_closed');
  });
});

describe('deleteSession', () => {
  test('takes the failed row, and leaves every other row where it was', async () => {
    const doomed = row('failed', { error: 'hc run failed: spawn_failed' });
    const live = row('running');
    const closed = row('closed');

    const result = await deleteSession(doomed);

    expect(result.ok).toBe(true);
    expect(result.removed).toBe(doomed);
    expect(exists(doomed)).toBe(false);
    expect(exists(live)).toBe(true);
    expect(exists(closed)).toBe(true);
  });

  test('refuses a live session by name, and the row stays', async () => {
    const live = row('running');

    const result = await deleteSession(live);

    expect(result.ok).toBe(false);
    expect(result.code).toBe('session_is_live');
    expect(exists(live)).toBe(true);
  });

  test('an id that is not here is an answer, not a crash', async () => {
    const result = await deleteSession('never-existed-here');
    expect(result.ok).toBe(false);
    expect(result.code).toBe('unknown_session');
  });
});
