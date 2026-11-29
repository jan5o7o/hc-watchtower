// The archive's shape, read tolerantly and in one place.
//
// Two surfaces read the same store rows — the global `/archive` page and a
// project's board, behind its `archived N` link — so the parsing is here rather
// than in both components. It is deliberately forgiving: an older store has no
// `archivedAt` at all, and a row without one cannot be drawn as archived (there
// is nothing to say about when it left), so the list comes back short instead of
// throwing inside a render.

import { usageOf, type RunUsage } from './usage';

/**
 * One archived card, as the store reports it. Only the fields a row draws.
 *
 * The done test is deliberately not among them: a finished card's `acceptance`
 * is what made it startable, and every archived row would repeat it ("prod is
 * deployed") in a list where nobody can act on it. The card's own sheet on the
 * board is where a done test is read.
 */
export interface ArchivedCard {
  id: string;
  projectId: string;
  title: string;
  archivedAt: number;
  updatedAt: number;
  sessionId: string | null;
  /**
   * What the card's run cost, recorded while it was still on the board.
   *
   * Null is "not recorded" — an old card, a run started by another instance, a
   * sweep that happened before any gateway read the transcript. The row then
   * falls back to the session's own record (`ArchivedSessionRead`), which is the
   * same fact kept one level down; when neither has it, the facts block is not
   * drawn at all rather than drawn as zero.
   */
  usage?: RunUsage | null;
}

/**
 * Narrow whatever the store answered to the rows this page can draw.
 *
 * A card without an id, a project or an archive stamp is not a row: the stamp is
 * what makes it *archived* rather than merely done, and a missing id would make
 * the restore address nothing.
 */
export function archivedCardsOf(body: unknown): ArchivedCard[] {
  if (!Array.isArray(body)) return [];
  const out: ArchivedCard[] = [];
  for (const entry of body) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.projectId !== 'string') continue;
    if (typeof row.archivedAt !== 'number') continue;
    out.push({
      id: row.id,
      projectId: row.projectId,
      title: typeof row.title === 'string' ? row.title : row.id,
      archivedAt: row.archivedAt,
      updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : row.archivedAt,
      sessionId: typeof row.sessionId === 'string' ? row.sessionId : null,
      usage: usageOf(row.usage),
    });
  }
  return out;
}

/**
 * Whether a board draws the `archived N` count inside its `archived` label.
 *
 * It is a count, not the control — the board's two labels (`tasks`, `archived`)
 * are always drawn, because they are the way to ask for either list. So this is
 * only about the *claim*: drawn when there is something to count (`archived 0`
 * would be a claim the read has not made), and drawn while the archive is open
 * regardless, because a list that is on screen should say how long it is even
 * when the answer is none.
 */
export function archiveCountIsDrawn(count: number, open: boolean): boolean {
  return open || count > 0;
}

/**
 * How many archived rows one page holds.
 *
 * The read is whole — the store answers every archived card for a page or a
 * project in one list — and the cut is here, because both surfaces draw the
 * same rows and a page that ends at a different place would be two answers to
 * "where was that card". Thirty is a screenful a person can scan without
 * scrolling a phone through a year of finished work, and it is the number the
 * board's own card asked for.
 */
export const ARCHIVE_PAGE_SIZE = 30;

/** One page of an archive list, and where it sits in the whole. */
export interface ArchivePage {
  /** The rows of this page, in the order they arrived (newest first). */
  rows: ArchivedCard[];
  /** 0-based page, clamped to the pages that exist. */
  page: number;
  /** How many pages there are; at least one, so `page + 1` is always printable. */
  pages: number;
  /** How many rows the list holds altogether. */
  total: number;
  /** 1-based first and last row on this page, both 0 when the list is empty. */
  from: number;
  to: number;
}

/**
 * Cut an archive list into a page.
 *
 * The page is clamped rather than trusted: a restore takes rows out of the
 * list, and a list that shrank past the page a person was reading must land on
 * the last page that still has rows instead of drawing an empty one. That is
 * also why an empty list is page **0 of 1** — the caller then has a page number
 * that can be printed without a special case.
 */
export function archivePageOf(
  rows: readonly ArchivedCard[],
  page: number,
  size: number = ARCHIVE_PAGE_SIZE,
): ArchivePage {
  const total = rows.length;
  const width = Number.isFinite(size) && size > 0 ? Math.floor(size) : ARCHIVE_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / width));
  const wanted = Number.isFinite(page) ? Math.floor(page) : 0;
  const current = Math.min(Math.max(wanted, 0), pages - 1);
  const start = current * width;
  const slice = rows.slice(start, start + width);
  return {
    rows: slice,
    page: current,
    pages,
    total,
    from: total === 0 ? 0 : start + 1,
    to: total === 0 ? 0 : start + slice.length,
  };
}

/** The smallest card shape a row can be built from. */
export interface ArchiveableCard {
  id: string;
  projectId: string;
  title: string;
  sessionId: string | null;
  /** The cost record, when the board already has it from the store. */
  usage?: RunUsage | null;
  /** Absent on a board card the client built, where the stamp is not read. */
  updatedAt?: number;
}

/**
 * The archive row a card becomes when it is archived, before the store answers.
 *
 * `archivedAt` is the tap's own clock, which is what the row says (`archived
 * 2m ago`); the store's stamp replaces it on the next read. The rest is copied so
 * the row is not a placeholder shape: a row restored from this card belongs on
 * the board with the same title, and the store keeps its brief and done test.
 */
export function archivedRowOf(card: ArchiveableCard, now = Date.now()): ArchivedCard {
  return {
    id: card.id,
    projectId: card.projectId,
    title: card.title,
    archivedAt: now,
    updatedAt: card.updatedAt ?? now,
    sessionId: card.sessionId,
    usage: card.usage ?? null,
  };
}

/**
 * One row added to an archive list, newest first.
 *
 * The order is the page's (`archivedAt` descending), so the optimistic row lands
 * where the store will put it instead of jumping to the top of a list sorted the
 * other way when the answer arrives. Re-adding a row replaces it, so a double tap
 * cannot show one card twice.
 */
export function archivedListWith(rows: readonly ArchivedCard[], row: ArchivedCard): ArchivedCard[] {
  const rest = rows.filter((current) => current.id !== row.id);
  return [...rest, row].sort((a, b) => b.archivedAt - a.archivedAt);
}

/**
 * The same list without one row — a restore, before the store answers.
 *
 * Returns the same array when the row is not there, so a list that did not
 * change does not re-render for a write about a row another surface already
 * removed.
 */
export function archivedListWithout(rows: readonly ArchivedCard[], id: string): ArchivedCard[] {
  const next = rows.filter((row) => row.id !== id);
  return next.length === rows.length ? rows.slice() : next;
}
