import { describe, expect, test } from 'bun:test';
import {
  STALL_GRACE_MS,
  deleteVerdict,
  deriveRun,
  stalledRun,
  handoffOf,
  needsPerson,
  proposalsOf,
  proposalSourceOf,
  PROPOSAL_CAP,
  type CardRun,
  type RunCard,
  type RunSession,
  type RunTerminal,
} from './board';

const card = (patch: Partial<RunCard> = {}): RunCard => ({ state: 'doing', sessionId: 's1', ...patch });
const session = (patch: Partial<RunSession> = {}): RunSession => ({
  state: 'running',
  kind: 'pi',
  created_at: 1_000,
  error: null,
  ...patch,
});
const terminal = (patch: Partial<RunTerminal> = {}): RunTerminal => ({
  live: true,
  status: 'working',
  turn: 3,
  statusMs: 2_000,
  reason: null,
  exitCode: null,
  ...patch,
});

describe('deriveRun', () => {
  test('a card in doing with no session is broken, not waiting', () => {
    const run = deriveRun(card({ sessionId: null }), null, null);
    expect(run.state).toBe('broken');
    expect(needsPerson(card({ sessionId: null }), run)).toBe(true);
  });

  test('a ready card with no session has no run at all', () => {
    expect(deriveRun(card({ state: 'ready', sessionId: null }), null, null).state).toBe('none');
  });

  test('a shell is not a run that ended', () => {
    expect(deriveRun(card(), session({ kind: 'terminal' }), terminal()).state).toBe('none');
  });

  test('working carries the turn and does not claim to be settled', () => {
    const run = deriveRun(card(), session(), terminal({ status: 'working', turn: 7, statusMs: 5_000 }));
    expect(run).toMatchObject({ state: 'working', turn: 7, settledAt: null, startedAt: 1_000 });
    expect(needsPerson(card(), run)).toBe(false);
  });

  test('done and idle are finished, settled at the status change', () => {
    for (const status of ['done', 'idle']) {
      const run = deriveRun(card(), session(), terminal({ status, statusMs: 9_000 }));
      expect(run).toMatchObject({ state: 'finished', settledAt: 9_000, turn: 3 });
      expect(needsPerson(card(), run)).toBe(true);
    }
  });

  test('a done status with no turn is starting, not finished', () => {
    expect(deriveRun(card(), session(), terminal({ status: 'done', turn: 0 })).state).toBe('starting');
  });

  test('blocked is its own state, with the answer it waits on', () => {
    const run = deriveRun(card(), session(), terminal({ status: 'blocked', statusMs: 4_000 }));
    expect(run).toMatchObject({ state: 'blocked', detail: 'waiting for an answer' });
    expect(needsPerson(card(), run)).toBe(true);
  });

  test('a missing OSC report is starting before the first turn, working after', () => {
    expect(deriveRun(card(), session(), terminal({ status: null, turn: 0 })).state).toBe('starting');
    expect(deriveRun(card(), session(), terminal({ status: null, turn: 2 })).state).toBe('working');
  });

  test('a killed terminal is ended, and says so', () => {
    const run = deriveRun(card(), session(), terminal({ live: false, reason: 'killed' }));
    expect(run).toMatchObject({ state: 'ended', detail: 'killed' });
    expect(needsPerson(card(), run)).toBe(true);
  });

  test('an exit code is reported rather than collapsed into "ended"', () => {
    expect(deriveRun(card(), session(), terminal({ live: false, exitCode: 1 })).detail).toBe('exited with 1');
    expect(deriveRun(card(), session(), terminal({ live: false, exitCode: null })).detail).toBe('the process exited');
  });

  test('a failed session keeps the reason that made it actionable', () => {
    const run = deriveRun(card(), session({ state: 'failed', error: 'spawn_failed' }), terminal());
    expect(run).toMatchObject({ state: 'ended', detail: 'spawn_failed' });
  });

  test('a closed session and a vanished terminal are both ended, differently said', () => {
    expect(deriveRun(card(), session({ state: 'closed' }), terminal()).detail).toBe('the run ended');
    expect(deriveRun(card(), session(), null).detail).toBe('its terminal is gone');
  });

  test('a closed session on a card that moved on is a finished run, not a failure', () => {
    // A queued start closes the settled holder before the next card runs in the
    // same checkout, so `review` must not turn red the moment that happens.
    const run = deriveRun(card({ state: 'review' }), session({ state: 'closed', last_seen: 7_000 }), null);
    expect(run).toMatchObject({ state: 'finished', settledAt: 7_000, detail: 'its session was closed' });
  });

  test('a run outside doing is not waiting on a person', () => {
    const run = deriveRun(card({ state: 'review' }), session(), terminal({ status: 'done' }));
    expect(run.state).toBe('finished');
    expect(needsPerson(card({ state: 'review' }), run)).toBe(false);
  });
});

describe('proposalsOf — the cards an agent asked for', () => {
  const say = (text: string, kind = 'assistant') => ({ kind, text });

  test('reads title, scope and done test from one line', () => {
    expect(proposalsOf([say('CARD: fix the redirect :: it bounces twice :: bun test login')])).toEqual([
      { title: 'fix the redirect', brief: 'it bounces twice', acceptance: 'bun test login' },
    ]);
  });

  test('the scope and the done test are optional, in that order', () => {
    expect(proposalsOf([say('CARD: only a title')])).toEqual([{ title: 'only a title', brief: '', acceptance: null }]);
    expect(proposalsOf([say('CARD: a title :: a scope')])).toEqual([
      { title: 'a title', brief: 'a scope', acceptance: null },
    ]);
  });

  test('several lines, in the order they were written', () => {
    const text = ['CARD: one :: first', 'CARD: two :: second', 'CARD: three'].join('\n');
    expect(proposalsOf([say(text)]).map((proposal) => proposal.title)).toEqual(['one', 'two', 'three']);
  });

  test('an agent bolds the whole line about as often as not', () => {
    const text = ['**CARD: bolded :: and scoped**', '- CARD: `dashed and backticked`', '> CARD: quoted'].join('\n');
    // The emphasis is stripped from the ends of every field, not the middle: a
    // bolded line that also uses `::` still splits where it says it does.
    expect(proposalsOf([say(text)])).toEqual([
      { title: 'bolded', brief: 'and scoped', acceptance: null },
      { title: 'dashed and backticked', brief: '', acceptance: null },
      { title: 'quoted', brief: '', acceptance: null },
    ]);
  });

  test('the format written inside a fence is an explanation, not a proposal', () => {
    const text = ['Here is the shape to use:', '```', 'CARD: <title> :: <scope> :: <done test>', '```'].join('\n');
    expect(proposalsOf([say(text)])).toEqual([]);
  });

  test('only the final message counts, and a user message never does', () => {
    expect(proposalsOf([say('CARD: yesterday'), say('nothing to add')])).toEqual([]);
    expect(proposalsOf([say('CARD: from the brief', 'user')])).toEqual([]);
    expect(proposalsOf([])).toEqual([]);
  });

  test('a line with no title is skipped rather than refused', () => {
    const text = ['CARD:  :: a scope with no title', 'CARD: a real one'].join('\n');
    expect(proposalsOf([say(text)]).map((proposal) => proposal.title)).toEqual(['a real one']);
  });

  test(`at most ${PROPOSAL_CAP} cards from one message`, () => {
    const text = Array.from({ length: PROPOSAL_CAP + 3 }, (_, index) => `CARD: card ${index}`).join('\n');
    const proposals = proposalsOf([say(text)]);
    expect(proposals).toHaveLength(PROPOSAL_CAP);
    // The first ones win: a proposal is a note to a person, not a feed.
    expect(proposals.at(-1)?.title).toBe(`card ${PROPOSAL_CAP - 1}`);
  });

  test('the lengths the rest of the app can store', () => {
    const long = 'x'.repeat(500);
    const [proposal] = proposalsOf([say(`CARD: ${long} :: ${long} :: ${long}`)]);
    expect(proposal!.title).toHaveLength(200);
    expect(proposal!.brief.length).toBeLessThanOrEqual(8_000);
    expect(proposal!.acceptance!.length).toBeLessThanOrEqual(400);
  });
});

describe('proposalSourceOf — which message asked, so a card is filed once', () => {
  test('the claim is the assistant message, not the turn', () => {
    const items = [
      { kind: 'user', id: 'aaaaaaaa', text: 'fix the board' },
      { kind: 'assistant', id: 'b1c2d3e4', text: 'CARD: one :: here :: bun test' },
    ];
    expect(proposalSourceOf(items)).toEqual({
      id: 'b1c2d3e4',
      proposals: [{ title: 'one', brief: 'here', acceptance: 'bun test' }],
    });
  });

  test('the same message has the same identity however often it is read', () => {
    // Two shapes of the same reply: the parser merges each content part into the
    // message it belongs to, so a reply that grew by a part keeps this id. A
    // turn counter would have moved; the identity of the card does not.
    const growing = [
      { kind: 'user', id: 'aaaaaaaa', text: 'go' },
      { kind: 'assistant', id: 'b1c2d3e4', text: 'CARD: one' },
    ];
    const grown = [
      { kind: 'user', id: 'aaaaaaaa', text: 'go' },
      { kind: 'assistant', id: 'b1c2d3e4', text: 'CARD: one\nand the rest of the reply' },
    ];
    expect(proposalSourceOf(growing)?.id).toBe('b1c2d3e4');
    expect(proposalSourceOf(grown)?.id).toBe(proposalSourceOf(growing)?.id);
  });

  test("an id the parser invented is not an identity, and the text is", () => {
    const invented = { kind: 'assistant', id: '~e12', text: 'CARD: one' };
    const again = proposalSourceOf([invented]);
    const same = proposalSourceOf([{ ...invented }]);
    expect(again?.id.startsWith('text:')).toBe(true);
    expect(same?.id).toBe(again?.id);
    // A different message is a different identity, never the same claim.
    expect(proposalSourceOf([{ ...invented, text: 'CARD: two' }])?.id).not.toBe(again?.id);
  });

  test('an empty transcript, or one with no assistant reply, has no source', () => {
    expect(proposalSourceOf([])).toBeNull();
    expect(proposalSourceOf([{ kind: 'user', id: 'aaaaaaaa', text: 'CARD: from the brief' }])).toBeNull();
  });
});

describe('handoffOf', () => {
  const say = (text: string, kind = 'assistant') => ({ kind, text });

  test('reads the claim from the end of the last assistant message', () => {
    expect(handoffOf([say('did the thing\n\nHANDOFF: review')])).toBe('review');
    expect(handoffOf([say('stuck on the token\nHANDOFF: blocked')])).toBe('blocked');
  });

  test('accepts the markdown an agent actually writes', () => {
    expect(handoffOf([say('done\n\n- **HANDOFF: review**')])).toBe('review');
    expect(handoffOf([say('done\n`HANDOFF: review`')])).toBe('review');
  });

  test('a quoted instruction in the middle is not a claim', () => {
    const quoted = ['The brief says to end with HANDOFF: review.', '', 'I cannot proceed: the token is missing.', '', ...Array(8).fill('explanation')].join('\n');
    expect(handoffOf([say(quoted)])).toBe(null);
  });

  test('only the last assistant message decides', () => {
    expect(handoffOf([say('HANDOFF: review'), say('actually no, reverted it')])).toBe(null);
  });

  test('the brief itself is a user message and never counts', () => {
    expect(handoffOf([say('end your final message with HANDOFF: review', 'user')])).toBe(null);
    expect(handoffOf([say('nothing to see')])).toBe(null);
    expect(handoffOf([])).toBe(null);
  });
});

// ── deleteVerdict: what a DELETE may do with a card, by its run ─────────────
// The judgment is the run, not the card's age and not its lane: a `doing` card
// whose agent stopped is exactly what a person wants to clear, and a two-week-old
// brief can still be the only record of a decision.
describe('deleteVerdict', () => {
  test('refuses while an agent is mid-turn', () => {
    expect(deleteVerdict('starting')).toBe('refuse');
    expect(deleteVerdict('working')).toBe('refuse');
  });

  test('asks before dropping a question a blocked agent is waiting on', () => {
    expect(deleteVerdict('blocked')).toBe('confirm');
  });

  test('closes a settled run rather than leaving an idle pi in the checkout', () => {
    expect(deleteVerdict('finished')).toBe('close');
  });

  test('allows a card with nothing running behind it', () => {
    expect(deleteVerdict('ended')).toBe('allow');
    expect(deleteVerdict('broken')).toBe('allow');
    expect(deleteVerdict('none')).toBe('allow');
  });
});

// ── stalledRun: a settled run nobody claimed, and nobody moved ──────────────
// The hand-off is the agent volunteering; this is the board refusing to leave a
// card in `doing` for ever because it did not. A `doing` card holds its checkout,
// so the queue behind it is refused until it leaves the lane — measured on the
// live board as one run, two queued cards, an hour of nothing moving.
describe('stalledRun', () => {
  const NOW = 1_000_000_000_000;
  const card = (state = 'doing'): RunCard => ({ state, sessionId: 's1' });
  const run = (over: Partial<CardRun> = {}): CardRun => ({
    state: 'finished',
    startedAt: NOW - 30 * 60_000,
    settledAt: NOW - STALL_GRACE_MS,
    turn: 3,
    detail: null,
    handoff: null,
    ...over,
  });

  test('a run settled past the grace window is stalled', () => {
    expect(stalledRun(card(), run(), NOW)).toBe(true);
    expect(stalledRun(card(), run({ settledAt: NOW - STALL_GRACE_MS - 1 }), NOW)).toBe(true);
  });

  test('inside the grace window a person still has the time to look', () => {
    // Exactly at the boundary is stalled (the cutoff is inclusive), so the
    // assertion that matters is one millisecond inside it.
    expect(stalledRun(card(), run({ settledAt: NOW - STALL_GRACE_MS + 1 }), NOW)).toBe(false);
    expect(stalledRun(card(), run({ settledAt: NOW - 60_000 }), NOW)).toBe(false);
  });

  test('a turn in progress is not stalled, however long it runs', () => {
    expect(stalledRun(card(), run({ state: 'working', settledAt: null }), NOW)).toBe(false);
    expect(stalledRun(card(), run({ state: 'starting', settledAt: null }), NOW)).toBe(false);
  });

  test('a blocked agent is a question in the chat, not a stall', () => {
    // Moving this card to review would answer the question by hiding it.
    expect(stalledRun(card(), run({ state: 'blocked' }), NOW)).toBe(false);
  });

  test('only `doing` can be stalled: the other lanes are already decided', () => {
    for (const lane of ['backlog', 'ready', 'review', 'done']) {
      expect(stalledRun(card(lane), run(), NOW)).toBe(false);
    }
  });

  test('ended and broken settle the same way finished does', () => {
    expect(stalledRun(card(), run({ state: 'ended' }), NOW)).toBe(true);
    expect(stalledRun(card(), run({ state: 'broken' }), NOW)).toBe(true);
  });

  test('a state with no settledAt is "not yet", not "now"', () => {
    expect(stalledRun(card(), run({ settledAt: null }), NOW)).toBe(false);
    expect(stalledRun(card(), run({ state: 'none', settledAt: null }), NOW)).toBe(false);
  });

  test('the clock is the run\u2019s, so editing the card does not restart it', () => {
    // `updatedAt` is not an input at all: that is the point. A person typing in a
    // stalled card must not buy it another ten minutes of holding a checkout.
    const stalled = run({ settledAt: NOW - 3 * STALL_GRACE_MS });
    expect(stalledRun(card(), stalled, NOW)).toBe(true);
  });
});
