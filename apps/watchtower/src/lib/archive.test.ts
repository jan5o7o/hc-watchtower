import { describe, expect, it } from 'bun:test';
import {
  ARCHIVE_PAGE_SIZE,
  archiveCountIsDrawn,
  archivePageOf,
  archivedCardsOf,
  archivedListWith,
  archivedListWithout,
  archivedRowOf,
} from './archive';

describe('archivedCardsOf', () => {
  it('keeps the rows a card can be drawn from, with the archive stamp', () => {
    const rows = archivedCardsOf([
      {
        id: 'task_a',
        projectId: '13',
        title: 'archived work',
        archivedAt: 1_794_468_445_378,
        updatedAt: 1_794_468_445_000,
        sessionId: 's-1',
        // Fields no row draws are ignored, not carried. The done test is one of
        // them now: an archived row used to repeat it ("prod is deployed") on
        // every card, in a list where nobody can act on it.
        acceptance: 'prod is deployed',
        brief: 'a brief',
        state: 'done',
      },
    ]);
    expect(rows).toEqual([
      {
        id: 'task_a',
        projectId: '13',
        title: 'archived work',
        archivedAt: 1_794_468_445_378,
        updatedAt: 1_794_468_445_000,
        sessionId: 's-1',
        // The store recorded no cost for this card's run (an older card, or a run
        // whose transcript was gone) — which is not the same as a free one.
        usage: null,
      },
    ]);
    expect(rows[0]).not.toHaveProperty('acceptance');
  });

  it('drops a row with no archive stamp, which is what an older store answers', () => {
    // Pre-v9 store: the cards come back, but nothing says when they were put
    // away. A list that claimed otherwise would be inventing the one fact the
    // page exists to show.
    const rows = archivedCardsOf([{ id: 'task_a', projectId: '13', title: 'done, not archived' }]);
    expect(rows).toEqual([]);
  });

  it('drops rows it cannot address or place, and survives rubbish', () => {
    expect(archivedCardsOf(null)).toEqual([]);
    expect(archivedCardsOf({ cards: [] })).toEqual([]);
    expect(archivedCardsOf(['nope', 42, null])).toEqual([]);
    const rows = archivedCardsOf([
      { projectId: '13', archivedAt: 1 },
      { id: 'task_b', archivedAt: 1 },
      { id: 'task_c', projectId: '13', archivedAt: 'yesterday' },
      { id: 'task_d', projectId: '13', archivedAt: 7 },
    ]);
    expect(rows.map((row) => row.id)).toEqual(['task_d']);
  });

  it('falls back to the id for a title and the stamp for an edit time', () => {
    const [row] = archivedCardsOf([{ id: 'task_a', projectId: '13', archivedAt: 99 }]);
    expect(row).toEqual({
      id: 'task_a',
      projectId: '13',
      title: 'task_a',
      archivedAt: 99,
      updatedAt: 99,
      sessionId: null,
      usage: null,
    });
  });

  it('carries the card\'s recorded cost when it has one', () => {
    const usage = {
      model: 'commandcode/deepseek/v4',
      models: ['commandcode/deepseek/v4'],
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 120,
      costUsd: 0.0002,
      estimated: true,
      messages: 1,
      readAt: 5,
    };
    const [row] = archivedCardsOf([{ id: 'task_a', projectId: '13', archivedAt: 9, usage }]);
    expect(row!.usage?.totalTokens).toBe(120);
  });
});

describe('archiveCountIsDrawn', () => {
  it('waits until there is something in the archive', () => {
    expect(archiveCountIsDrawn(0, false)).toBe(false);
    expect(archiveCountIsDrawn(6, false)).toBe(true);
  });

  it('stays drawn while the archive is open, so the list says how long it is', () => {
    // The last card restored: the open list has no rows, and the count is how it
    // says so. (The `archived` label is what brings the archive up and is always
    // drawn, so it can never be the thing that vanishes.)
    expect(archiveCountIsDrawn(0, true)).toBe(true);
  });
});

describe('archivedRowOf', () => {
  const card = {
    id: 'task_a',
    projectId: '13',
    title: 'the work',
    sessionId: 's-1',
    updatedAt: 1_000,
  };

  it('is the row an archived card becomes, stamped with the tap', () => {
    expect(archivedRowOf(card, 5_000)).toEqual({
      id: 'task_a',
      projectId: '13',
      title: 'the work',
      archivedAt: 5_000,
      updatedAt: 1_000,
      sessionId: 's-1',
      usage: null,
    });
  });

  it('drops the done test a board card carries', () => {
    // The board hands this function a card with everything on it; the archive row
    // is drawn without the `acceptance` tag, so the copy must not come along.
    const boardCard = { ...card, acceptance: 'prod is deployed' };
    const row = archivedRowOf(boardCard, 5_000);
    expect(row).not.toHaveProperty('acceptance');
  });

  it('falls back to the tap when the card carries no edit time', () => {
    // A board card the client built has no `updatedAt`; the row draws the
    // archive stamp, so the edit time only has to be a number.
    const { updatedAt: _drop, ...bare } = card;
    expect(archivedRowOf(bare, 7_000).updatedAt).toBe(7_000);
  });
});

describe('archivedListWith / archivedListWithout', () => {
  const row = (id: string, archivedAt: number) => ({
    id,
    projectId: '13',
    title: id,
    archivedAt,
    updatedAt: archivedAt,
    sessionId: null,
  });

  it('puts a new row where the store will: newest first', () => {
    const rows = [row('old', 1_000), row('middle', 2_000)];
    expect(archivedListWith(rows, row('new', 3_000)).map((r) => r.id)).toEqual(['new', 'middle', 'old']);
  });

  it('replaces a row instead of showing it twice', () => {
    const rows = [row('a', 1_000), row('b', 2_000)];
    const next = archivedListWith(rows, row('a', 3_000));
    expect(next.map((r) => r.id)).toEqual(['a', 'b']);
    expect(next[0]!.archivedAt).toBe(3_000);
  });

  it('removes one row by id and leaves the others alone', () => {
    const rows = [row('a', 1_000), row('b', 2_000)];
    expect(archivedListWithout(rows, 'a').map((r) => r.id)).toEqual(['b']);
    // Restoring a row another surface already removed changes nothing, and does
    // not re-render a list that is already right.
    expect(archivedListWithout(rows, 'gone')).toEqual(rows);
  });
});

describe('archivePageOf', () => {
  const row = (id: string) => ({
    id,
    projectId: '13',
    title: id,
    archivedAt: 1_000,
    updatedAt: 1_000,
    sessionId: null,
  });
  const rows = (count: number) => Array.from({ length: count }, (_, index) => row(`task_${index}`));

  it('holds thirty rows a page', () => {
    expect(ARCHIVE_PAGE_SIZE).toBe(30);
    expect(archivePageOf(rows(31), 0).rows).toHaveLength(30);
    expect(archivePageOf(rows(31), 0).pages).toBe(2);
    expect(archivePageOf(rows(31), 1).rows.map((r) => r.id)).toEqual(['task_30']);
  });

  it('says where the page sits in the whole list', () => {
    const first = archivePageOf(rows(48), 0);
    expect([first.from, first.to, first.total, first.pages]).toEqual([1, 30, 48, 2]);
    const second = archivePageOf(rows(48), 1);
    expect([second.from, second.to]).toEqual([31, 48]);
    // An exact multiple does not leave an empty page behind it.
    expect(archivePageOf(rows(60), 1).to).toBe(60);
    expect(archivePageOf(rows(60), 1).pages).toBe(2);
  });

  it('clamps a page past either end, because a restore shortens the list', () => {
    // Page 2 of a list that was cut down to one page lands on the page that has
    // rows instead of drawing an empty one.
    expect(archivePageOf(rows(12), 3).page).toBe(0);
    expect(archivePageOf(rows(12), 3).rows).toHaveLength(12);
    expect(archivePageOf(rows(12), -1).page).toBe(0);
  });

  it('answers an empty list with one page and no range', () => {
    const empty = archivePageOf([], 0);
    expect(empty).toEqual({ rows: [], page: 0, pages: 1, total: 0, from: 0, to: 0 });
    // A stale page number cannot make an empty list claim a second page.
    expect(archivePageOf([], 4).page).toBe(0);
  });

  it('takes a page size, for the pins and for a future list', () => {
    const paged = archivePageOf(rows(7), 1, 3);
    expect(paged.rows.map((r) => r.id)).toEqual(['task_3', 'task_4', 'task_5']);
    expect(paged.pages).toBe(3);
    expect([paged.from, paged.to]).toEqual([4, 6]);
  });
});
