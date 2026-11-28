import { describe, expect, test } from 'bun:test';
import {
  holderFor,
  lineRanks,
  nextToStart,
  prune,
  queueSlot,
  reorderLine,
  type QueueCard,
  type QueueRow,
  type QueueSession,
  type QueueTerminal,
} from './queue';

// No preload: nothing here imports the cache, the core or a watchtower — the
// rules are pure, so this runs on `bun test` alone.

const row = (patch: Partial<QueueRow> = {}): QueueRow => ({
  cardId: 'card-waiting',
  machineId: 'local',
  cwd: '/home/you/projects/app',
  requestedAt: 1_000,
  ...patch,
});

const card = (patch: Partial<QueueCard> = {}): QueueCard => ({
  id: 'card-holder',
  title: 'the card that holds the checkout',
  state: 'doing',
  sessionId: 's1',
  machineId: 'local',
  cwd: '/home/you/projects/app',
  ...patch,
});

const terminal = (patch: Partial<QueueTerminal> = {}): QueueTerminal => ({
  machineId: 'local',
  paneId: 't7',
  name: 't7',
  cwd: '/home/you/projects/app',
  live: true,
  status: 'working',
  ...patch,
});

const session = (patch: Partial<QueueSession> = {}): QueueSession => ({ state: 'running', ...patch });

describe('holderFor', () => {
  test('a doing card in the same checkout blocks, and is named', () => {
    const holder = holderFor(row(), [card()], [], new Map([['s1', session()]]));
    expect(holder).toEqual({ id: 'card-holder', title: 'the card that holds the checkout' });
  });

  test('a free checkout blocks nothing', () => {
    const cards = [card({ state: 'ready' }), card({ id: 'other', cwd: '/home/you/elsewhere' })];
    expect(holderFor(row(), cards, [], new Map([['s1', session()]]))).toBe(null);
    expect(holderFor(row(), [], [], new Map())).toBe(null);
  });

  test('the same path on another machine is a different checkout', () => {
    const cards = [card({ machineId: 'machine-b' })];
    expect(holderFor(row(), cards, [terminal({ machineId: 'machine-b' })], new Map([['s1', session()]]))).toBe(null);
  });

  test('a run that ended frees the checkout, even though the card is still doing', () => {
    for (const state of ['closed', 'failed']) {
      const sessions = new Map([['s1', session({ state })]]);
      expect(holderFor(row(), [card()], [], sessions)).toBe(null);
    }
  });

  test('a holding card with no session row at all still blocks', () => {
    // Another instance's run has no row here, and "I cannot see it" is not
    // "nothing is running" — the terminal check is what corroborates it.
    expect(holderFor(row(), [card({ sessionId: null })], [], new Map())).not.toBe(null);
  });

  test('a working terminal in that directory holds it with no card involved', () => {
    // A person's own pi, or a card started by dev or argus.
    const holder = holderFor(row(), [], [terminal()], new Map());
    expect(holder).toEqual({ id: 't7', title: 't7' });
    expect(holderFor(row(), [], [terminal({ name: null })], new Map())?.title).toBe('/home/you/projects/app');
  });

  test('a settled or dead terminal does not hold it', () => {
    for (const patch of [{ status: 'done' }, { status: 'idle' }, { status: 'blocked' }, { live: false }]) {
      expect(holderFor(row(), [], [terminal(patch)], new Map())).toBe(null);
    }
  });

  test('a queued card is never its own holder', () => {
    const itself = card({ id: 'card-waiting' });
    expect(holderFor(row(), [itself], [], new Map([['s1', session()]]))).toBe(null);
  });
});

describe('nextToStart', () => {
  // The rows arrive in *list order* — `listQueue` reads `position, requested_at,
  // rowid` — so the first one is the head of the line, whatever its timestamp.
  const rows = [
    row({ cardId: 'first', requestedAt: 1_000 }),
    row({ cardId: 'second', requestedAt: 2_000 }),
  ];

  test('the first row in list order whose checkout is free goes first', () => {
    expect(nextToStart(rows, [], [], new Map())?.cardId).toBe('first');
  });

  test('a reordered line starts its new head, even though it asked later', () => {
    // The person moved the 09:05 card to the top; the clock no longer decides.
    const reordered = [
      row({ cardId: 'moved', requestedAt: 2_000 }),
      row({ cardId: 'asked-first', requestedAt: 1_000 }),
    ];
    expect(nextToStart(reordered, [], [], new Map())?.cardId).toBe('moved');
  });

  test('a held head does not block the row behind it: the skip stays', () => {
    const cards = [card({ id: 'blocking', cwd: '/home/you/projects/other' })];
    const busy = nextToStart(
      [
        row({ cardId: 'held', requestedAt: 1_000, cwd: '/home/you/projects/other' }),
        row({ cardId: 'free', requestedAt: 9_000 }),
      ],
      cards,
      [],
      new Map([['s1', session()]]),
    );
    expect(busy?.cardId).toBe('free');
  });

  test('nothing queued, or nothing free, is null', () => {
    expect(nextToStart([], [], [], new Map())).toBe(null);
    const cards = [card({ id: 'blocking', cwd: '/home/you/projects/other' })];
    const heads = rows.map((entry) => ({ ...entry, cwd: '/home/you/projects/other' }));
    expect(nextToStart(heads, cards, [], new Map([['s1', session()]]))).toBe(null);
  });
});

describe('reorderLine', () => {
  const line = ['a', 'b', 'c', 'd'].map((cardId) => ({ cardId }));
  const order = (rows: Array<{ cardId: string }>) => rows.map((entry) => entry.cardId);

  test('a card takes the rank it was given, and the rest close up', () => {
    expect(order(reorderLine(line, 'd', 1))).toEqual(['d', 'a', 'b', 'c']);
    expect(order(reorderLine(line, 'a', 3))).toEqual(['b', 'c', 'a', 'd']);
    expect(order(reorderLine(line, 'b', 2))).toEqual(['a', 'b', 'c', 'd']);
  });

  test('a rank past the end appends, and one before the head goes first', () => {
    expect(order(reorderLine(line, 'a', 99))).toEqual(['b', 'c', 'd', 'a']);
    expect(order(reorderLine(line, 'd', 0))).toEqual(['d', 'a', 'b', 'c']);
    expect(order(reorderLine(line, 'd', -4))).toEqual(['d', 'a', 'b', 'c']);
  });

  test('a card that is not in the line leaves it exactly as it was', () => {
    expect(order(reorderLine(line, 'elsewhere', 1))).toEqual(['a', 'b', 'c', 'd']);
    // A copy, not the caller's array: the answer is a new order, never a mutation.
    expect(reorderLine(line, 'elsewhere', 1)).not.toBe(line);
  });
});

describe('lineRanks', () => {
  const inLine = (cardId: string, cwd = '/home/you/projects/app', machineId = 'local') => ({
    cardId,
    machineId,
    cwd,
  });

  test('each row is numbered in its own checkout, head first', () => {
    const ranks = lineRanks([
      inLine('a'),
      inLine('b'),
      inLine('other-checkout', '/home/you/projects/other'),
      inLine('c'),
      inLine('another-machine', '/home/you/projects/app', 'machine-b'),
    ]);
    expect(ranks.get('a')).toEqual({ index: 1, total: 3 });
    expect(ranks.get('b')).toEqual({ index: 2, total: 3 });
    expect(ranks.get('c')).toEqual({ index: 3, total: 3 });
    // Another checkout's line is numbered on its own, from 1.
    expect(ranks.get('other-checkout')).toEqual({ index: 1, total: 1 });
    expect(ranks.get('another-machine')).toEqual({ index: 1, total: 1 });
  });

  test('two paths cannot share a line by running together', () => {
    // `/a` + `/b` and `/a/b` + `` must not collide: the key is not a concatenation
    // a path can spell.
    const ranks = lineRanks([
      { cardId: 'one', machineId: 'local', cwd: '/home/you/a' },
      { cardId: 'two', machineId: 'local', cwd: 'b' },
      { cardId: 'three', machineId: 'local', cwd: '/home/you/a/b' },
    ]);
    expect(ranks.get('one')).toEqual({ index: 1, total: 1 });
    expect(ranks.get('two')).toEqual({ index: 1, total: 1 });
    expect(ranks.get('three')).toEqual({ index: 1, total: 1 });
  });

  test('no rows, no ranks', () => {
    expect(lineRanks([]).size).toBe(0);
  });
});

describe('queueSlot', () => {
  test("the target is the row's checkout, not the card's run's", () => {
    // The bug this pins: a card only carries its *run's* target, so a board that
    // read the checkout off the card renumbered every queued card it could see as
    // one line. The slot carries the row's `(machine, cwd)` for that reason.
    const waiting = row({ machineId: 'machine-b', cwd: '/home/you/projects/wt', requestedAt: 7_000 });
    const slot = queueSlot(waiting, null, { index: 2, total: 3 });
    expect(slot).toEqual({
      requestedAt: 7_000,
      target: { machineId: 'machine-b', cwd: '/home/you/projects/wt' },
      holder: null,
      index: 2,
      total: 3,
    });
    // A card in hand says nothing about the wait: `queueSlot` never reads it.
    const card = { id: 'card-waiting', machineId: 'local', cwd: '/home/you/elsewhere' };
    expect(queueSlot(waiting, null, { index: 1, total: 1 }).target).not.toEqual({
      machineId: card.machineId,
      cwd: card.cwd,
    });
  });

  test('the holder and the rank are passed through as the read derived them', () => {
    const holder = { id: 'card-holder', title: 'the card that holds the checkout' };
    const slot = queueSlot(row(), holder, { index: 3, total: 4 });
    expect(slot.holder).toBe(holder);
    expect(slot.index).toBe(3);
    expect(slot.total).toBe(4);
  });

  test('a copy every read, so a stored row cannot be mutated through a slot', () => {
    const waiting = row();
    const slot = queueSlot(waiting, null, { index: 1, total: 1 });
    expect(slot.target).not.toBe(waiting);
    expect(slot.target).toEqual({ machineId: waiting.machineId, cwd: waiting.cwd });
  });
});

describe('prune', () => {
  test('keeps a card that is still waiting, and one whose state moved back to ready', () => {
    const cards = [card({ id: 'a', state: 'ready' }), card({ id: 'b', state: 'backlog' })];
    const rows = [row({ cardId: 'a' }), row({ cardId: 'b' })];
    expect(prune(rows, cards).map((r) => r.cardId)).toEqual(['a', 'b']);
  });

  test('drops a card that already moved on, and one watchtower no longer has', () => {
    const cards = [
      card({ id: 'doing-card', state: 'doing' }),
      card({ id: 'done-card', state: 'done' }),
      card({ id: 'review-card', state: 'review' }),
      card({ id: 'still-waiting', state: 'ready' }),
    ];
    const rows = [
      row({ cardId: 'doing-card' }),
      row({ cardId: 'done-card' }),
      row({ cardId: 'review-card' }),
      // A card deleted in watchtower: nothing could ever clear this row.
      row({ cardId: 'deleted-card' }),
      row({ cardId: 'still-waiting' }),
    ];
    expect(prune(rows, cards).map((r) => r.cardId)).toEqual(['still-waiting']);
  });
});
