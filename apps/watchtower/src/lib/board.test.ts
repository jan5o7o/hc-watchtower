import { describe, expect, test } from 'bun:test';
import {
  checkoutHolder,
  createChoices,
  createStateFor,
  doingCounts,
  doneTestChoices,
  drawnLane,
  isQueued,
  isPendingCard,
  needsPerson,
  newlyListed,
  optimisticCard,
  promisedCard,
  queueCanMove,
  queueLabel,
  queueTone,
  queueTitle,
  removeCard,
  runEdge,
  runLabel,
  runTone,
  sinceText,
  startOffer,
  unqueuedCard,
  upsertCard,
  withCardState,
  withQueueRank,
  type CardRun,
  type CardQueue,
} from './board';

const run = (patch: Partial<CardRun> = {}): CardRun => ({
  state: 'working',
  startedAt: 1_000,
  settledAt: null,
  turn: 3,
  detail: null,
  handoff: null,
  ...patch,
});

const NOW = 10 * 60 * 1000; // ten minutes in

/** The checkout a queue row waits on — the row's own target, never the card's. */
const TARGET = { machineId: 'machine-b', cwd: '/home/you/projects/wt' };

/** A queue row as the gateway sends one, with the fields a pill reads. */
const wait = (patch: Partial<CardQueue> = {}): CardQueue => ({
  requestedAt: NOW,
  target: TARGET,
  holder: null,
  ...patch,
});

describe('needsPerson', () => {
  test('review and blocked cards want a person, whatever the run says', () => {
    expect(needsPerson({ state: 'review' })).toBe(true);
    expect(needsPerson({ state: 'ready', blockedReason: 'waiting on a key' })).toBe(true);
  });

  test('a doing card whose run stopped wants a person', () => {
    for (const state of ['finished', 'blocked', 'ended', 'broken'] as const) {
      expect(needsPerson({ state: 'doing', run: run({ state }) })).toBe(true);
    }
  });

  test('a running card does not, and neither does a settled one already in review', () => {
    expect(needsPerson({ state: 'doing', run: run({ state: 'working' }) })).toBe(false);
    expect(needsPerson({ state: 'doing', run: run({ state: 'starting' }) })).toBe(false);
    expect(needsPerson({ state: 'review', run: run({ state: 'finished' }) })).toBe(true);
  });

  test('a doing card whose run is unknown is not guessed at', () => {
    expect(needsPerson({ state: 'doing' })).toBe(false);
    expect(needsPerson({ state: 'doing', run: run({ state: 'none' }) })).toBe(false);
  });

  test('a queued card waits on a checkout, not on a person', () => {
    const queue: CardQueue = wait({ requestedAt: NOW - 60_000, holder: { id: 'other', title: 'other' } });
    expect(needsPerson({ state: 'ready', queue })).toBe(false);
  });
});

describe('sinceText', () => {
  test('picks the smallest honest unit', () => {
    const now = 2 * 24 * 60 * 60 * 1000;
    expect(sinceText(now - 5_000, now)).toBe('5s');
    expect(sinceText(now - 4 * 60_000, now)).toBe('4m');
    expect(sinceText(now - 3 * 60 * 60_000, now)).toBe('3h');
    expect(sinceText(now - 3 * 24 * 60 * 60_000, now)).toBe('3d');
  });

  test('a clock that went backwards is not a negative age', () => {
    expect(sinceText(NOW + 5_000, NOW)).toBe('0s');
  });
});

describe('runLabel', () => {
  test('nothing for a card with no run', () => {
    expect(runLabel(null)).toBe(null);
    expect(runLabel(run({ state: 'none' }))).toBe(null);
  });

  test('the turn counter is the progress number while it works', () => {
    expect(runLabel(run({ state: 'working', turn: 7 }), NOW)).toBe('running · turn 7');
    expect(runLabel(run({ state: 'working', turn: null }), NOW)).toBe('running');
  });

  test('finished says how long, because that is what decides if you look now', () => {
    expect(runLabel(run({ state: 'finished', settledAt: NOW - 4 * 60_000 }), NOW)).toBe('finished 4m');
    expect(runLabel(run({ state: 'finished', settledAt: null }), NOW)).toBe('finished');
  });

  test('blocked, ended and broken each say what they wait on', () => {
    expect(runLabel(run({ state: 'blocked' }), NOW)).toBe('needs an answer');
    expect(runLabel(run({ state: 'ended', detail: 'killed' }), NOW)).toBe('ended · killed');
    expect(runLabel(run({ state: 'broken' }), NOW)).toBe('no session');
  });
});

describe('queueLabel', () => {
  test('nothing for a card that is not queued', () => {
    expect(queueLabel(null)).toBe(null);
    expect(queueLabel(undefined)).toBe(null);
  });

  test('the pill is the state and the place in line', () => {
    expect(queueLabel(wait({ requestedAt: NOW - 60_000, index: 2, total: 3 }))).toBe('queued 2/3');
    expect(queueLabel(wait({ requestedAt: NOW - 60_000, index: 1, total: 1 }))).toBe('queued 1/1');
  });

  test('a row the gateway has not numbered yet is only the state', () => {
    // The optimistic row a tap paints: queued is true, the rank is not known.
    expect(queueLabel(wait({ requestedAt: NOW - 60_000, holder: { id: 'c1', title: 'fix the login flow' } }))).toBe('queued');
    expect(queueLabel(wait({ requestedAt: NOW - 60_000 }))).toBe('queued');
  });
});

describe('queueTitle', () => {
  test('nothing for a card that is not queued', () => {
    expect(queueTitle(null)).toBe(null);
    expect(queueTitle(undefined)).toBe(null);
  });

  test('a named holder is the point: it says who to go look at', () => {
    expect(
      queueTitle(wait({ requestedAt: NOW - 60_000, holder: { id: 'c1', title: 'fix the login flow' } }), NOW),
    ).toBe('queued 1m — behind "fix the login flow"');
  });

  test('a long title arrives whole, because a tooltip has the room a pill does not', () => {
    const title = 'x'.repeat(40);
    expect(queueTitle(wait({ requestedAt: NOW - 4 * 60_000, holder: { id: 'c1', title } }), NOW)).toBe(
      `queued 4m — behind "${title}"`,
    );
  });

  test('nobody in the way names the checkout instead of a card', () => {
    expect(queueTitle(wait({ requestedAt: NOW - 4 * 60_000 }), NOW)).toBe(
      'queued 4m — waiting for the checkout to be free',
    );
  });

  test('the rank and the length of the line, so next and last stop reading alike', () => {
    const now = NOW;
    const head = queueTitle(wait({ requestedAt: now - 7_200_000, index: 1, total: 3 }), now);
    const last = queueTitle(wait({ requestedAt: now - 7_200_000, index: 3, total: 3 }), now);
    expect(head).toBe('queued 2h — 1st of 3 for this checkout');
    expect(last).toBe('queued 2h — 3rd of 3 for this checkout');
    expect(head).not.toBe(last);
  });

  test('a holder is named after the place, in the order the question is asked', () => {
    expect(
      queueTitle(wait({ requestedAt: NOW - 60_000, index: 2, total: 3, holder: { id: 'c1', title: 'the other one' } }), NOW),
    ).toBe('queued 1m — 2nd of 3 for this checkout, behind "the other one"');
  });

  test('the ordinals a line actually reaches', () => {
    const at = (index: number) => queueTitle(wait({ requestedAt: NOW, index, total: 22 }), NOW);
    expect(at(2)).toBe('queued 0s — 2nd of 22 for this checkout');
    expect(at(11)).toBe('queued 0s — 11th of 22 for this checkout');
    expect(at(12)).toBe('queued 0s — 12th of 22 for this checkout');
    expect(at(21)).toBe('queued 0s — 21st of 22 for this checkout');
    expect(at(22)).toBe('queued 0s — 22nd of 22 for this checkout');
  });
});

describe('queueCanMove', () => {
  test('the ends of the line are the ends: the head cannot go up, the last cannot go down', () => {
    expect(queueCanMove(wait({ index: 1, total: 3 }))).toEqual({ up: false, down: true });
    expect(queueCanMove(wait({ index: 2, total: 3 }))).toEqual({ up: true, down: true });
    expect(queueCanMove(wait({ index: 3, total: 3 }))).toEqual({ up: true, down: false });
  });

  test('a line of one moves nowhere, and an unranked row has no line to move in', () => {
    expect(queueCanMove(wait({ index: 1, total: 1 }))).toEqual({ up: false, down: false });
    expect(queueCanMove(wait())).toEqual({ up: false, down: false });
    expect(queueCanMove(null)).toEqual({ up: false, down: false });
  });
});

describe('queueTone', () => {
  test('yellow while it waits, and empty when there is no queue to colour', () => {
    expect(queueTone(wait())).toBe('border border-warning/50 text-warning');
    expect(queueTone(null)).toBe('');
  });
});

describe('runTone', () => {
  test('a running run is green; a settled one is orange; failures are destructive', () => {
    expect(runTone(run({ state: 'working' }))).toBe('border border-success/50 text-success');
    expect(runTone(run({ state: 'finished' }))).toContain('text-orange');
    expect(runTone(run({ state: 'blocked' }))).toContain('text-destructive');
    expect(runTone(run({ state: 'ended' }))).toContain('text-destructive');
  });

  test('starting is not yet running, so it stays plain', () => {
    expect(runTone(run({ state: 'starting' }))).toBe('border border-border text-muted-foreground');
  });
});

describe('runEdge', () => {
  const borderOf = (classes: string) => classes.split(' ').filter((c) => c.startsWith('border-'));

  test("a running card wears the running pill's own border", () => {
    const running = run({ state: 'working' });
    const edge = runEdge(running);
    expect(borderOf(edge)).toEqual(['border-success/50']);
    // One colour, two places: the pill on the card and the card itself. Pinned
    // against the pill so a change to one is a change to both.
    expect(borderOf(runTone(running))).toEqual(borderOf(edge));
  });

  test('it keeps its hover, or the running green greys out under a finger', () => {
    expect(runEdge(run({ state: 'working' }))).toBe('border-success/50 hover:border-success/70');
  });

  test('every other run keeps the plain hairline and the hover the board had', () => {
    for (const state of ['starting', 'finished', 'blocked', 'ended', 'broken', 'none'] as const) {
      expect(runEdge(run({ state }))).toBe('border-border hover:border-foreground/30');
    }
    expect(runEdge(null)).toBe('border-border hover:border-foreground/30');
  });
});

describe('optimisticCard', () => {
  const draft = { title: '  ship it  ', brief: ' do the thing ', acceptance: ' bun test x ', branch: '  ' };

  test('is the card the store would write, in backlog, with trimmed fields', () => {
    const card = optimisticCard('pending_1', 'p1', draft, [], { now: NOW });
    expect(card).toMatchObject({
      id: 'pending_1',
      projectId: 'p1',
      title: 'ship it',
      brief: 'do the thing',
      acceptance: 'bun test x',
      branch: null,
      state: 'backlog',
      sessionId: null,
      position: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  test('lands after the last backlog card, ignoring the other lanes', () => {
    const cards = [
      { state: 'backlog', position: 2 },
      { state: 'done', position: 40 },
      { state: 'backlog', position: 7 },
    ];
    expect(optimisticCard('pending_1', 'p1', draft, cards, { now: NOW }).position).toBe(8);
  });

  test('a lane with no cards starts at 0, like the store', () => {
    expect(optimisticCard('pending_1', 'p1', draft, [{ state: 'ready', position: 9 }], { now: NOW }).position).toBe(0);
  });

  test('a create that writes ready lands at the end of ready, not of backlog', () => {
    const cards = [
      { state: 'backlog', position: 7 },
      { state: 'ready', position: 2 },
    ];
    const card = optimisticCard('pending_1', 'p1', draft, cards, { state: 'ready', now: NOW });
    expect(card.state).toBe('ready');
    expect(card.position).toBe(3);
  });
});

describe('createChoices', () => {
  const ready = { acceptance: 'bun test x', brief: 'touch only src/a.ts', cwd: '/home/you/p' };

  test('four ways to add, in the order they are read', () => {
    expect(createChoices(ready).map((choice) => choice.action)).toEqual(['backlog', 'ready', 'start', 'queue']);
    expect(createChoices(ready)[0]!.label).toBe('add to backlog');
  });

  test('backlog and ready are always available', () => {
    const nothing = createChoices({ acceptance: '', brief: '', cwd: '' });
    expect(nothing.filter((choice) => choice.blocked === null).map((choice) => choice.action)).toEqual([
      'backlog',
      'ready',
    ]);
  });

  test("a start needs the done test, then the scope, then a folder — the gateway's own order", () => {
    const noTest = createChoices({ ...ready, acceptance: '  ' });
    expect(noTest[2]!.blocked).toContain('done test');
    expect(noTest[3]!.blocked).toContain('done test');

    const noBrief = createChoices({ ...ready, brief: '' });
    expect(noBrief[2]!.blocked).toContain('scope');

    const noFolder = createChoices({ ...ready, cwd: '' });
    expect(noFolder[2]!.blocked).toContain('folder');
    expect(noFolder[3]!.blocked).toContain('folder');
  });

  test('a busy checkout blocks the start only — the queue is what it is for', () => {
    const held = createChoices({ ...ready, held: { title: 'wire the login' } });
    expect(held[2]!.blocked).toContain('wire the login');
    expect(held[3]!.blocked).toBeNull();
  });

  test('a free checkout blocks neither', () => {
    expect(createChoices({ ...ready, held: null })[2]!.blocked).toBeNull();
    expect(createChoices({ ...ready, held: null })[3]!.blocked).toBeNull();
  });

  test('start and queue both write ready, so a refused run leaves a ready card', () => {
    expect(createStateFor('backlog')).toBe('backlog');
    expect(createStateFor('ready')).toBe('ready');
    expect(createStateFor('start')).toBe('ready');
    expect(createStateFor('queue')).toBe('ready');
  });
});

describe('doneTestChoices', () => {
  test('a value used more often comes first — the project habit before the one-off', () => {
    expect(
      doneTestChoices(['bun run test', 'prod is deployed', 'bun run test', 'bun run typecheck']),
    ).toEqual(['bun run test', 'prod is deployed', 'bun run typecheck']);
  });

  test('ties keep the order they were met in, so a poll cannot reshuffle the list', () => {
    const values = ['c is deployed', 'a passes', 'b builds'];
    expect(doneTestChoices(values)).toEqual(values);
    expect(doneTestChoices([...values].reverse())).toEqual([...values].reverse());
  });

  test('duplicates collapse and whitespace is trimmed to the value the store stores', () => {
    expect(doneTestChoices(['  bun run test  ', 'bun run test', '\n'])).toEqual(['bun run test']);
  });

  test('one thing meant once: case, spacing and a trailing full stop are the same test', () => {
    const values = ['Prod is deployed', 'prod is deployed', 'Prod  is  deployed.', 'prod is deployed'];
    // Four cards, one answer, and the first spelling is the one carried.
    expect(doneTestChoices(values)).toEqual(['Prod is deployed']);
    // Merged counts, so the habit outranks a one-off whichever way it was typed.
    expect(doneTestChoices(['Prod is deployed', 'Prod is deployed.', 'deployed to prod'])).toEqual([
      'Prod is deployed',
      'deployed to prod',
    ]);
  });

  test('a paragraph is not a suggestion — an option row is one line', () => {
    const short = 'bun run test';
    expect(doneTestChoices([`${'a'.repeat(200)}`])).toEqual([]);
    expect(doneTestChoices(['first line\nsecond line'])).toEqual([]);
    expect(doneTestChoices([short, 'a'.repeat(200)])).toEqual([short]);
  });

  test('blank values are not suggestions — a card with no done test lends no vocabulary', () => {
    expect(doneTestChoices(['', '   ', null, undefined])).toEqual([]);
    expect(doneTestChoices([])).toEqual([]);
  });

  test('what the field already holds is not offered back', () => {
    expect(doneTestChoices(['a', 'b'], '  a ')).toEqual(['b']);
    expect(doneTestChoices(['a'], 'A.')).toEqual([]);
  });

  test('the list is capped, so a long-lived project does not open a wall of rows', () => {
    const many = Array.from({ length: 20 }, (_, index) => `test ${index}`);
    expect(doneTestChoices(many)).toHaveLength(8);
    expect(doneTestChoices(many, '', 2)).toEqual(['test 0', 'test 1']);
  });
});

describe('upsertCard', () => {
  const a = { id: 'a', title: 'one' };
  const b = { id: 'b', title: 'two' };

  test('appends an unseen card and keeps the order of the rest', () => {
    expect(upsertCard([a], b)).toEqual([a, b]);
  });

  test('replaces in place, so the lane does not reorder under the pointer', () => {
    expect(upsertCard([a, b], { id: 'a', title: 'one, saved' })).toEqual([
      { id: 'a', title: 'one, saved' },
      b,
    ]);
  });

  test('does not mutate the list it was given', () => {
    const cards = [a];
    upsertCard(cards, b);
    expect(cards).toEqual([a]);
  });
});

describe('removeCard', () => {
  test('takes exactly one card out and leaves the rest', () => {
    expect(removeCard([{ id: 'a' }, { id: 'b' }], 'a')).toEqual([{ id: 'b' }]);
    expect(removeCard([{ id: 'a' }], 'missing')).toEqual([{ id: 'a' }]);
  });
});

describe('isQueued', () => {
  const queue: CardQueue = wait();

  test('a queue row on a ready card is the wait, and nothing else is', () => {
    expect(isQueued({ state: 'ready', queue })).toBe(true);
    expect(isQueued({ state: 'ready' })).toBe(false);
    expect(isQueued({ state: 'ready', queue: null })).toBe(false);
    // A card already running is not queued for itself.
    expect(isQueued({ state: 'doing', queue })).toBe(false);
    expect(isQueued({ state: 'backlog', queue })).toBe(false);
  });
});

describe('drawnLane', () => {
  test('the only card drawn outside its own lane is the queued one', () => {
    expect(drawnLane({ state: 'ready', queue: wait() })).toBe('doing');
    expect(drawnLane({ state: 'ready' })).toBe('ready');
    expect(drawnLane({ state: 'doing' })).toBe('doing');
    expect(drawnLane({ state: 'review' })).toBe('review');
  });
});

describe('doingCounts', () => {
  test('counts the running lane and the queue behind it separately', () => {
    const queue: CardQueue = wait();
    const cards = [
      { state: 'doing' },
      { state: 'doing' },
      { state: 'ready', queue },
      { state: 'ready', queue },
      { state: 'ready' },
      { state: 'backlog' },
      { state: 'done' },
    ];
    expect(doingCounts(cards)).toEqual({ running: 2, queued: 2 });
  });

  test('an empty board counts nothing, and a queue with no run still counts', () => {
    expect(doingCounts([])).toEqual({ running: 0, queued: 0 });
    expect(doingCounts([{ state: 'ready', queue: wait() }])).toEqual({ running: 0, queued: 1 });
  });
});

describe('checkoutHolder', () => {
  const at = (patch: Partial<{ id: string; state: string; machineId: string | null; cwd: string | null }>) => ({
    id: 'c1',
    state: 'doing',
    machineId: 'local',
    cwd: '/home/you/projects/wt',
    ...patch,
  });

  test('a doing card on the same machine in the same directory holds it', () => {
    const card = at({});
    expect(checkoutHolder([card], { machineId: 'local', cwd: '/home/you/projects/wt' })).toBe(card);
  });

  test('every other card is no holder at all', () => {
    const target = { machineId: 'local', cwd: '/home/you/projects/wt' };
    // wrong lane: a queued card is stored ready, and waiting is not occupying
    expect(checkoutHolder([at({ state: 'ready' })], target)).toBeNull();
    expect(checkoutHolder([at({ state: 'backlog' })], target)).toBeNull();
    expect(checkoutHolder([at({ state: 'review' })], target)).toBeNull();
    // another machine, another directory
    expect(checkoutHolder([at({ machineId: 'machine-b' })], target)).toBeNull();
    expect(checkoutHolder([at({ cwd: '/home/you/projects/other' })], target)).toBeNull();
    // an unstarted card has no checkout to occupy
    expect(checkoutHolder([at({ machineId: null, cwd: null })], target)).toBeNull();
  });

  test('a target with no checkout names nothing, so nothing is busy', () => {
    // The path comparison is byte-equal, like the refusal it mirrors: a card with
    // no cwd would otherwise match the empty string and report itself as a holder.
    expect(checkoutHolder([at({ cwd: '' })], { machineId: 'local', cwd: '' })).toBeNull();
    expect(checkoutHolder([at({ cwd: '' })], { machineId: 'local', cwd: '  ' })).toBeNull();
    expect(checkoutHolder([at({ cwd: '/a/' })], { machineId: 'local', cwd: '/a' })).toBeNull();
  });

  test('the first holder wins, and the answer is the card itself', () => {
    const first = at({ id: 'first', cwd: '/x' });
    const second = at({ id: 'second', cwd: '/x' });
    expect(checkoutHolder([first, second], { machineId: 'local', cwd: '/x' })?.id).toBe('first');
  });
});

describe('startOffer', () => {
  const card = (patch: Partial<{ state: string; acceptance: string | null; queued: boolean; held: boolean }>) => ({
    state: 'ready',
    acceptance: 'bun run test',
    queued: false,
    held: false,
    ...patch,
  });

  test('a free checkout starts, a held one queues — no refusal in between', () => {
    expect(startOffer(card({}))).toBe('start');
    expect(startOffer(card({ held: true }))).toBe('queue');
  });

  test('no done test opens the editor, held or not: neither button could work', () => {
    // `startTask` and `enqueueTask` both refuse `acceptance_required`, so the
    // queue is not an alternative here — the card itself has to be fixed.
    expect(startOffer(card({ acceptance: null }))).toBe('edit');
    expect(startOffer(card({ acceptance: '   ' }))).toBe('edit');
    expect(startOffer(card({ acceptance: null, held: true }))).toBe('edit');
  });

  test('the queue row is the request: a queued card keeps neither button', () => {
    expect(startOffer(card({ queued: true }))).toBeNull();
    expect(startOffer(card({ queued: true, held: true }))).toBeNull();
  });

  test('only a ready card offers anything', () => {
    for (const state of ['backlog', 'doing', 'review', 'done']) {
      expect(startOffer(card({ state }))).toBeNull();
      expect(startOffer(card({ state, held: true }))).toBeNull();
    }
  });
});

describe('withCardState', () => {
  const cards = [
    { id: 'a', state: 'backlog', position: 0 },
    { id: 'b', state: 'ready', position: 1 },
  ];

  test('moves exactly the named card, and only its state', () => {
    const next = withCardState(cards, 'a', 'ready');
    expect(next).toEqual([
      { id: 'a', state: 'ready', position: 0 },
      { id: 'b', state: 'ready', position: 1 },
    ]);
    // The input is not the cache: the snapshot kept for a rollback still says
    // the card was in backlog.
    expect(cards[0]!.state).toBe('backlog');
    expect(next).not.toBe(cards);
  });

  test('a card already in that lane is left untouched', () => {
    const next = withCardState(cards, 'b', 'ready');
    expect(next).toEqual(cards);
    // One object identity per card, so a repeated tap does not re-render a lane.
    expect(next[1]).toBe(cards[1]!);
  });

  test('an id this board does not hold moves nothing — a move is never a create', () => {
    expect(withCardState(cards, 'gone', 'done')).toEqual(cards);
  });
});

describe('promisedCard', () => {
  interface TestCard {
    id: string;
    title: string;
    state: string;
    machineId: string | null;
    cwd: string | null;
    acceptance: string;
    queue?: CardQueue | null;
    run?: CardRun | null;
    position: number;
  }

  const ready = (patch: Partial<TestCard> = {}): TestCard => ({
    id: 'task_1',
    title: 'ship the thing',
    state: 'ready',
    machineId: null,
    cwd: null,
    acceptance: 'bun run test',
    queue: null,
    run: null,
    position: 3,
    ...patch,
  });
  const target = { machineId: 'machine-b', cwd: '/home/you/projects/wt' };

  test('a start is drawn in doing, under a starting pill, at the target it asked for', () => {
    const card = promisedCard(ready(), 'start', target, { now: NOW });
    expect(card.state).toBe('doing');
    expect(card.machineId).toBe('machine-b');
    expect(card.cwd).toBe('/home/you/projects/wt');
    expect(card.run).toEqual({
      state: 'starting',
      startedAt: NOW,
      settledAt: null,
      turn: null,
      detail: null,
      handoff: null,
    });
    expect(card.queue).toBeNull();
    // The pill the board draws, and the footer it must close: both read the same
    // two rules the saved card is read by, so nothing here is a second renderer.
    expect(runLabel(card.run)).toBe('starting');
    expect(
      startOffer({ state: card.state, acceptance: card.acceptance, queued: isQueued(card), held: false }),
    ).toBeNull();
    expect(doingCounts([card])).toEqual({ running: 1, queued: 0 });
  });

  test('only what the request says is guessed — the rest of the card is untouched', () => {
    const before = ready();
    const after = promisedCard(before, 'start', target, { now: NOW });
    expect(after.position).toBe(before.position);
    expect(after.title).toBe(before.title);
    expect(after.acceptance).toBe(before.acceptance);
    // The snapshot the caller keeps for a rollback still says `ready`: nothing is
    // mutated in place.
    expect(before.state).toBe('ready');
    expect(before.run).toBeNull();
    expect(after).not.toBe(before);
  });

  test('a start takes back a queue row: a running card is not a queued one', () => {
    const queued = ready({ queue: wait({ requestedAt: 1 }) });
    expect(promisedCard(queued, 'start', target, { now: NOW }).queue).toBeNull();
    expect(promisedCard(queued, 'queue', target, { now: NOW }).queue?.requestedAt).toBe(NOW);
  });

  test('a queue is a row on a card that stays ready, drawn in doing', () => {
    const card = promisedCard(ready(), 'queue', target, { now: NOW });
    // The lane is the store's, not the queue's: the row is what the request made.
    expect(card.state).toBe('ready');
    // The request's target goes in the row, and the card keeps no run target: a
    // queued card that has not started has nowhere it is running.
    expect(card.queue).toEqual({ requestedAt: NOW, target, holder: null });
    expect(card.machineId).toBeNull();
    expect(isQueued(card)).toBe(true);
    expect(drawnLane(card)).toBe('doing');
    expect(doingCounts([card])).toEqual({ running: 0, queued: 1 });
    expect(queueLabel(card.queue)).toBe('queued');
    expect(queueTone(card.queue)).toBe(queueTone(wait()));
  });

  test('the optimistic row names the card the board can already see in that checkout', () => {
    const board = [
      ready({ id: 'task_holder', title: 'the other one', state: 'doing', machineId: 'machine-b', cwd: target.cwd }),
    ];
    const card = promisedCard(ready(), 'queue', target, { board, now: NOW });
    expect(card.queue?.holder).toEqual({ id: 'task_holder', title: 'the other one' });
    expect(queueTitle(card.queue, NOW)).toBe('queued 0s — behind "the other one"');
  });

  test('a checkout this board cannot see busy is not invented', () => {
    const board = [
      ready({ id: 'task_elsewhere', state: 'doing', machineId: 'machine-b', cwd: '/home/you/projects/other' }),
    ];
    const card = promisedCard(ready(), 'queue', target, { board, now: NOW });
    expect(card.queue?.holder).toBeNull();
    expect(queueTitle(card.queue, NOW)).toBe('queued 0s — waiting for the checkout to be free');
  });
});

describe('unqueuedCard', () => {
  const card = {
    id: 'task_1',
    state: 'ready',
    title: 'ship the thing',
    machineId: null as string | null,
    cwd: null as string | null,
    position: 2,
    queue: wait({ requestedAt: 1 }) as CardQueue | null,
  };

  test('takes the row back and leaves the lane to the store', () => {
    const next = unqueuedCard(card);
    expect(next.queue).toBeNull();
    // The card was stored `ready` the whole time the pill covered the lane, so
    // taking the row away is the whole revert.
    expect(next.state).toBe('ready');
    expect(next.title).toBe(card.title);
    expect(isQueued(next)).toBe(false);
    expect(drawnLane(next)).toBe('ready');
    expect(card.queue).not.toBeNull();
  });

  test('a card with no row is returned as the same object', () => {
    const bare = { ...card, queue: null };
    expect(unqueuedCard(bare)).toBe(bare);
  });
});

describe('withQueueRank', () => {
  // Every row names its own checkout: that is the field the move is scoped by.
  const queued = (id: string, index: number, total = 3, target = TARGET) => ({
    id,
    queue: { requestedAt: 1_000 - index, target, index, total, holder: null } as CardQueue | null,
  });
  const line = [queued('a', 1), queued('b', 2), queued('c', 3)];
  // The list order the board draws is the rank order, so the helper reads it that
  // way: the array itself keeps its identity (the sheet, the lane groups) and only
  // the numbers move.
  const order = (cards: Array<{ id: string; queue?: CardQueue | null }>) =>
    cards
      .filter((card) => card.queue)
      .slice()
      .sort((a, b) => (a.queue!.index ?? 0) - (b.queue!.index ?? 0))
      .map((card) => card.id);
  const rankOf = (cards: Array<{ id: string; queue?: CardQueue | null }>, id: string) => {
    const queue = cards.find((card) => card.id === id)?.queue;
    return queue ? { index: queue.index, total: queue.total } : null;
  };

  test('a move up puts the card above its neighbour and renumbers the line', () => {
    const next = withQueueRank(line, 'c', 2);
    expect(order(next)).toEqual(['a', 'c', 'b']);
    expect(rankOf(next, 'a')).toEqual({ index: 1, total: 3 });
    expect(rankOf(next, 'c')).toEqual({ index: 2, total: 3 });
    expect(rankOf(next, 'b')).toEqual({ index: 3, total: 3 });
    // The snapshot a rollback keeps still says what it said: nothing mutates.
    expect(line[2]!.queue?.index).toBe(3);
  });

  test('a move to the head is the head', () => {
    expect(order(withQueueRank(line, 'c', 1))).toEqual(['c', 'a', 'b']);
  });

  test('a rank past either end is clamped, never a new line length', () => {
    expect(order(withQueueRank(line, 'a', 99))).toEqual(['b', 'c', 'a']);
    expect(order(withQueueRank(line, 'c', 0))).toEqual(['c', 'a', 'b']);
  });

  test('a card already at that rank, or with no row, is the same list', () => {
    const same = withQueueRank(line, 'b', 2);
    expect(order(same)).toEqual(['a', 'b', 'c']);
    expect(same).not.toBe(line);
    expect(order(withQueueRank([...line, { id: 'ready', queue: null }], 'ready', 1))).toEqual(['a', 'b', 'c']);
  });

  test('a card that is not in the list at all changes nothing', () => {
    expect(order(withQueueRank(line, 'elsewhere', 1))).toEqual(['a', 'b', 'c']);
  });

  test('another checkout\'s line is not repainted: one move moves one line', () => {
    // Two checkouts waiting at once. Moving `c` in the first must leave the second
    // line's pills exactly as the gateway wrote them — a board that numbered every
    // queued card it could see would say `1/2` and `2/2` for a write it never made.
    const other = { machineId: 'machine-b', cwd: '/home/you/projects/other' };
    const cards = [...line, queued('x', 1, 2, other), queued('y', 2, 2, other)];

    const next = withQueueRank(cards, 'c', 1);

    expect(rankOf(next, 'c')).toEqual({ index: 1, total: 3 });
    expect(rankOf(next, 'a')).toEqual({ index: 2, total: 3 });
    expect(rankOf(next, 'x')).toEqual({ index: 1, total: 2 });
    expect(rankOf(next, 'y')).toEqual({ index: 2, total: 2 });
    // Untouched means the same object: a re-render of that lane is waste, and one
    // is what a land-on-a-different-line bug would also produce.
    expect(next[3]).toBe(cards[3]!);
    expect(next[4]).toBe(cards[4]!);
  });

  test('the same path on another machine is a different line', () => {
    const elsewhere = { machineId: 'pike', cwd: TARGET.cwd };
    const cards = [...line, queued('x', 1, 1, elsewhere)];
    const next = withQueueRank(cards, 'a', 3);
    expect(rankOf(next, 'x')).toEqual({ index: 1, total: 1 });
    expect(next[3]).toBe(cards[3]!);
  });

  test('two rows waiting on a different checkout keep both their numbers', () => {
    // The line is byte-equal on the path, the same comparison the write makes, so a
    // trailing slash is the other checkout it is in the table.
    const slashed = { machineId: TARGET.machineId, cwd: `${TARGET.cwd}/` };
    const cards = [...line, queued('x', 1, 1, slashed)];
    expect(rankOf(withQueueRank(cards, 'b', 1), 'x')).toEqual({ index: 1, total: 1 });
  });
});

describe('newlyListed', () => {
  test('only ids that were not in the last read', () => {
    expect(newlyListed(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c']);
    expect(newlyListed([], ['a'])).toEqual(['a']);
  });

  test('a reorder or a card moving lane is not an addition', () => {
    // Same set, different order: the lane grouping re-sorts on every poll.
    expect(newlyListed(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([]);
    // A card that left the board is a removal, not an addition of the rest.
    expect(newlyListed(['a', 'b'], ['a'])).toEqual([]);
  });
});

describe('isPendingCard', () => {
  test('the id a create invents is told apart from one the store assigned', () => {
    expect(isPendingCard('pending_2b8e4d10-7c3f-4a92-b5e6-9f1a3c7d5e80')).toBe(true);
    expect(isPendingCard('task_4eed1d1b4b81')).toBe(false);
    // Not a substring test: a card whose title or slug mentions "pending" is a
    // real card, and its id starts with `task_`.
    expect(isPendingCard('task_pending_1')).toBe(false);
  });
});
