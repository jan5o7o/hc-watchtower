// A proposal is claimed once.
//
// The row is the lock: `(session, message, index)` is the identity of "the third
// CARD line of that assistant message", and the insert happens *before* the card is
// created so two board reads (or a read and the 60 s tick) cannot both create it.
// Everything here runs against the scratch cache `tests/preload.ts` points
// `WATCHTOWER_DATA` at, never a live instance.
import { beforeEach, describe, expect, test } from 'bun:test';

import { claimProposal, confirmProposal, db, proposalsBy, releaseProposal } from './db';

const clear = () => db.run('DELETE FROM proposal');

beforeEach(clear);

/** One claim on `message` — the transcript id pi wrote for that reply. */
const claim = (
  overrides: { sessionId?: string; message?: string; idx?: number; turn?: number; sessionClosed?: boolean } = {},
) => ({
  sessionId: 's1',
  message: 'a1b2c3d4',
  idx: 0,
  turn: 4,
  ...overrides,
});

describe('proposal claims', () => {
  test('one claim per (session, message, line)', () => {
    expect(claimProposal(claim())).toBe(true);
    // A second reader of the same transcript loses: that is the whole rule.
    expect(claimProposal(claim())).toBe(false);
    // A different line of the same message, or the same line of a later
    // message, is a new proposal.
    expect(claimProposal(claim({ idx: 1 }))).toBe(true);
    expect(claimProposal(claim({ message: 'b5c6d7e8' }))).toBe(true);
    expect(proposalsBy('s1')).toHaveLength(3);
  });

  test('a message read again under a different turn is still one card', () => {
    // The doubled-card bug: a live session is read at hc's turn counter (3), and
    // the same transcript is read once more after it closes, when the terminal —
    // and the counter — are gone, so the turn is `-1`. The card is the message's,
    // not the turn's, so the second read must not create another one.
    expect(claimProposal(claim({ turn: 3 }))).toBe(true);
    expect(claimProposal(claim({ turn: -1 }))).toBe(false);
    expect(claimProposal(claim({ turn: 7 }))).toBe(false);
    expect(proposalsBy('s1')).toHaveLength(1);
  });

  test('two sessions may propose the same sentence', () => {
    expect(claimProposal(claim({ sessionId: 's1' }))).toBe(true);
    expect(claimProposal(claim({ sessionId: 's2' }))).toBe(true);
  });

  test('the card id is recorded on the claim that made it', () => {
    claimProposal(claim({ sessionId: 's2', turn: 1 }));
    expect(proposalsBy('s2')[0]?.cardId).toBeNull();
    confirmProposal({ ...claim({ sessionId: 's2', turn: 1 }), cardId: 'task_abc' });
    expect(proposalsBy('s2')[0]?.cardId).toBe('task_abc');
  });

  test('a released claim is retried, not lost', () => {
    const row = claim({ sessionId: 's3', turn: 2 });
    expect(claimProposal(row)).toBe(true);
    releaseProposal(row);
    expect(claimProposal(row)).toBe(true);
  });

  test('a claim written before the identity was the message still holds its card', () => {
    // The migration carries old rows over as `turn:<n>`; the first board read after
    // the deploy must read that as "this message was already filed".
    db.run(
      "INSERT INTO proposal (session_id, message, idx, turn, card_id, created_at) VALUES ('s4', 'turn:1', 0, 1, 'task_old', 1)",
    );
    // A running session is read at the turn its terminal reports, which is the
    // turn the old row wrote.
    expect(claimProposal(claim({ sessionId: 's4', turn: 1 }))).toBe(false);
    expect(proposalsBy('s4')).toHaveLength(1);
    // A later turn is a new message, and the old row never said which message it
    // read: a session that is still running must not lose the proposal it made
    // since.
    expect(claimProposal(claim({ sessionId: 's4', turn: 2 }))).toBe(true);
    // A closed session is different: its last message is final, and its re-read
    // happens at `turn -1` (the terminal is gone), so the line is what matches.
    db.run(
      "INSERT INTO proposal (session_id, message, idx, turn, card_id, created_at) VALUES ('s5', 'turn:3', 1, 3, 'task_old', 1)",
    );
    expect(claimProposal(claim({ sessionId: 's5', idx: 1, turn: -1, sessionClosed: true }))).toBe(false);
    expect(proposalsBy('s5')).toHaveLength(1);
  });

  test('a session with no proposals reads as an empty list, not an error', () => {
    expect(proposalsBy('never-proposed-anything')).toEqual([]);
  });
});
