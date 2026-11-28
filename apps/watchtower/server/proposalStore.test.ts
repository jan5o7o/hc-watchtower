// A proposal is claimed once.
//
// The row is the lock: `(session, turn, index)` is the identity of "the third CARD
// line of that turn", and the insert happens *before* the card is created so two
// board reads (or a read and the 60 s tick) cannot both create it. Everything
// here runs against the scratch cache `tests/preload.ts` points `WATCHTOWER_DATA`
// at, never a live instance.
import { beforeEach, describe, expect, test } from 'bun:test';

import { claimProposal, confirmProposal, db, proposalsBy, releaseProposal } from './db';

const clear = () => db.run('DELETE FROM proposal');

beforeEach(clear);

describe('proposal claims', () => {
  test('one claim per (session, turn, line)', () => {
    const claim = { sessionId: 's1', turn: 4, idx: 0 };
    expect(claimProposal(claim)).toBe(true);
    // A second reader of the same transcript loses: that is the whole rule.
    expect(claimProposal(claim)).toBe(false);
    // A different line, or the same line in a later turn, is a new proposal.
    expect(claimProposal({ ...claim, idx: 1 })).toBe(true);
    expect(claimProposal({ ...claim, turn: 5 })).toBe(true);
    expect(proposalsBy('s1')).toHaveLength(3);
  });

  test('the card id is recorded on the claim that made it', () => {
    const claim = { sessionId: 's2', turn: 1, idx: 0 };
    claimProposal(claim);
    expect(proposalsBy('s2')[0]?.cardId).toBeNull();
    confirmProposal({ ...claim, cardId: 'task_abc' });
    expect(proposalsBy('s2')[0]?.cardId).toBe('task_abc');
  });

  test('a released claim is retried, not lost', () => {
    const claim = { sessionId: 's3', turn: 2, idx: 0 };
    expect(claimProposal(claim)).toBe(true);
    releaseProposal(claim);
    expect(claimProposal(claim)).toBe(true);
  });

  test('a session with no proposals reads as an empty list, not an error', () => {
    expect(proposalsBy('never-proposed-anything')).toEqual([]);
  });
});
