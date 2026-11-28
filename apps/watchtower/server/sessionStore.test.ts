// Logged-out sessions are remembered until their token would have expired.
//
// Runs against the scratch cache from `tests/preload.ts`, the same one every
// db-backed suite uses. The point of the test is the *pruning* as much as the
// refusal: a revocation list that only grows is a slow leak in a long-lived
// process.
import { beforeEach, describe, expect, test } from 'bun:test';
import { db, isSessionRevoked, revokeSession } from './db';

describe('session revocation', () => {
  beforeEach(() => {
    db.run('DELETE FROM session_revoked');
  });

  test('a token id is unknown until it is revoked', () => {
    expect(isSessionRevoked('never-seen')).toBe(false);
    revokeSession('jti-1', Math.floor(Date.now() / 1000) + 3600);
    expect(isSessionRevoked('jti-1')).toBe(true);
    expect(isSessionRevoked('jti-2')).toBe(false);
  });

  test('revoking twice is the same row, not an error', () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    revokeSession('jti-1', exp);
    revokeSession('jti-1', exp);
    const rows = db.query('SELECT jti FROM session_revoked').all();
    expect(rows.length).toBe(1);
  });

  test('expired entries are pruned on the next write', () => {
    const now = 1_800_000_000_000;
    revokeSession('old', Math.floor(now / 1000), now);
    expect(isSessionRevoked('old')).toBe(true);
    revokeSession('new', Math.floor(now / 1000) + 60, now + 1000);
    expect(isSessionRevoked('old')).toBe(false);
    expect(isSessionRevoked('new')).toBe(true);
  });
});
