// The queue for a checkout somebody else is already working in.
//
// `startTask` refuses a second run in one directory — "one run per checkout" —
// and it has to, because two agents in the same checkout edit the same files and
// no later step can untangle that. What the refusal left out was the *intent*: a
// person who says "run this one next" had nowhere to put the request, so the tap
// was lost and they had to remember to come back. Now the request is stored in
// the `queue` table — meaning this cache owns, like `session` (see db.ts) — and
// the first one in line whose checkout is free is started by the board read that
// sees it free.
//
// **The line is the order.** It used to be the clock: `requested_at` alone, so a
// card queued at 9:00 ran before one queued at 9:05 and a person could say "wait"
// but not "this one next". Now the table carries a `position` per row inside one
// checkout (`db.ts`), `listQueue` returns that order, and the array order is what
// every rule below reads — `nextToStart` takes the first row in it whose holder is
// null, not the smallest timestamp. Nothing here sorts: the order arrives as data,
// because reordering it is a person's act (a PATCH, a move) and not a derivation.
//
// Everything here is pure, so the rule can be tested without a cache, a core or
// a watchtower: the caller does the reads (`server/main.ts` → `boardFor`).
//
// The property everything else rests on: a queued start still *goes through*
// `startTask`, which re-reads every card. This file decides when to try;
// `startTask` decides whether it is allowed. So a holder this process cannot see
// — a card in another project, a run belonging to another instance — fails
// closed with `checkout_busy` and the row simply waits for the next poll.

export interface QueueRow {
  cardId: string;
  machineId: string;
  cwd: string;
  requestedAt: number;
}

/** Just the card fields this reads; the caller passes the full card. */
export interface QueueCard {
  id: string;
  title: string;
  state: string;
  sessionId: string | null;
  machineId: string | null;
  cwd: string | null;
}

/** Just the terminal fields this reads, from one `hc ls` (live terminals only). */
export interface QueueTerminal {
  machineId: string;
  /** hc's address for this terminal (`t3w`); the bridge to the session row. */
  paneId: string;
  /** The name hc shows for the program — the same string the fleet list shows. */
  name: string | null;
  cwd: string | null;
  live: boolean;
  /** hc's OSC report: working | done | idle | blocked | error. */
  status: string | null;
}

/** Just the session fields this reads. */
export interface QueueSession {
  state: string;
}

/** Who is in the way, as the pill names it. */
export interface QueueHolder {
  id: string;
  title: string;
}

/**
 * Who holds the checkout this row is waiting for, or null when it is free.
 *
 * Two ways a directory is busy, and both have to be checked:
 *
 *   (a) a card in `doing` on the same machine and directory whose session has
 *       not ended — the ordinary case, and the one `startTask` refuses;
 *   (b) a *terminal* in that directory that hc reports as `working`, which
 *       catches the two runs this process can see nothing else of: a card
 *       started by dev or argus (their session table is not ours) and a person's
 *       own pi sitting in the directory.
 *
 * Every comparison is byte-equal on the path, deliberately: that is the same
 * comparison `startTask` refuses on, so the queue cannot free a checkout the
 * start would reject — or hold one it would accept — over a trailing slash.
 */
export function holderFor(
  row: QueueRow,
  cards: readonly QueueCard[],
  terminals: readonly QueueTerminal[],
  sessions: ReadonlyMap<string, QueueSession> = new Map(),
): QueueHolder | null {
  for (const card of cards) {
    // A row whose card is already running would otherwise report itself as its
    // own blocker, and the pill would read `behind "this card"`.
    if (card.id === row.cardId) continue;
    if (card.state !== 'doing') continue;
    if (card.machineId !== row.machineId || card.cwd !== row.cwd) continue;
    // A session that ended frees the checkout: the card is still `doing` until a
    // person moves it, and the terminal is gone, so nothing is being edited.
    const session = card.sessionId ? sessions.get(card.sessionId) : undefined;
    if (session && (session.state === 'closed' || session.state === 'failed')) continue;
    return { id: card.id, title: card.title };
  }
  for (const terminal of terminals) {
    if (!terminal.live || terminal.status !== 'working') continue;
    if (terminal.machineId !== row.machineId || terminal.cwd !== row.cwd) continue;
    return terminalHolder(terminal, row);
  }
  return null;
}

/**
 * The first row in list order whose checkout is free, or null when every one of
 * them is still waiting.
 *
 * The array *is* the priority order (`listQueue` returns it: `position`, then
 * `requested_at`, then `rowid`), so this is the head of the line — a card a
 * person moved to the top starts before one that asked first. A row whose
 * checkout is held is skipped, not waited on: the row behind it goes, which is
 * the same skip the FIFO rule always had, and it is what keeps one held checkout
 * from freezing every other queue that happens to be behind it.
 *
 * Nothing is sorted here on purpose. Order is data a person edits, and a
 * derivation that re-sorted would quietly overrule them.
 */
export function nextToStart(
  rows: readonly QueueRow[],
  cards: readonly QueueCard[],
  terminals: readonly QueueTerminal[],
  sessions: ReadonlyMap<string, QueueSession> = new Map(),
): QueueRow | null {
  for (const row of rows) {
    if (!holderFor(row, cards, terminals, sessions)) return row;
  }
  return null;
}

/** Just the fields a line's order is made of. */
export interface LineRow {
  cardId: string;
  machineId: string;
  cwd: string;
}

/**
 * The board read's `queue` slot: one row, as the SPA's pill paints it.
 *
 * `target` is the *row's* checkout (`machine_id, cwd`) and not the card's. A card
 * only carries a run's target, written when it starts, so a queued card that has
 * never run has none — and a card queued for one directory then started in
 * another would point its old wait at the wrong line. The SPA needs the row's
 * answer to renumber one line only (`withQueueRank` in `src/lib/board.ts`).
 */
export interface QueueSlot {
  requestedAt: number;
  target: { machineId: string; cwd: string };
  holder: QueueHolder | null;
  index: number;
  total: number;
}

/**
 * One row as the board hands it to the client, whatever the card says.
 *
 * The rank is passed in because it is read from the whole line (`lineRanks`), not
 * from the row: a project-scoped read holds only some of a checkout's cards. The
 * target, by contrast, is copied straight off the row — that is the point of the
 * slot, and the one field the client cannot derive.
 */
export function queueSlot(row: QueueRow, holder: QueueHolder | null, rank: LineRank): QueueSlot {
  return {
    requestedAt: row.requestedAt,
    target: { machineId: row.machineId, cwd: row.cwd },
    holder,
    index: rank.index,
    total: rank.total,
  };
}

/**
 * One card moved to a rank inside the line it is drawn in, and nothing else
 * touched.
 *
 * `index` is the rank the card takes, 1-based — the same number the pill reads
 * ("2nd of 3") — and clamped to the line, so an answer that names a place past
 * the end appends rather than being refused. A card that is not in the line comes
 * back as the line unchanged: a reorder is never a create.
 *
 * The rule is the write's (`db.reorderQueue` runs it inside one transaction), and
 * the board's first paint renumbers the same way before the answer arrives
 * (`withQueueRank` in `src/lib/board.ts`), so a move cannot look like one thing
 * on screen and be another in the table.
 */
export function reorderLine<T extends { cardId: string }>(
  line: readonly T[],
  cardId: string,
  index: number,
): T[] {
  const from = line.findIndex((row) => row.cardId === cardId);
  if (from === -1) return line.slice();
  const rest = line.filter((row) => row.cardId !== cardId);
  const to = Math.max(0, Math.min(Math.round(index) - 1, rest.length));
  rest.splice(to, 0, line[from]!);
  return rest;
}

/** Where one row stands in its line, as the pill says it. */
export interface LineRank {
  /** 1-based rank inside `(machineId, cwd)`; 1 is the head. */
  index: number;
  /** How many rows are in that line. */
  total: number;
}

/**
 * Every row's rank in its own checkout's line, keyed by card id.
 *
 * Computed from the *whole* line and not from the rows in hand, because a
 * project-scoped board read holds only some of a checkout's cards: counting what
 * is on screen would make the second of three read "2nd of 2", which is the pill
 * lying about the wait. `rows` must arrive in list order (head first); each line
 * is numbered in the order its rows appear.
 */
export function lineRanks(rows: readonly LineRow[]): Map<string, LineRank> {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(lineKey(row), (totals.get(lineKey(row)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const ranks = new Map<string, LineRank>();
  for (const row of rows) {
    const key = lineKey(row);
    const index = (seen.get(key) ?? 0) + 1;
    seen.set(key, index);
    ranks.set(row.cardId, { index, total: totals.get(key)! });
  }
  return ranks;
}

/**
 * What makes two queue rows one line: the checkout they wait on, byte for byte.
 *
 * `\u0000` because no path contains it, so `a` + `/b` cannot collide with `a/` +
 * `b` — two different checkouts that must not be renumbered together.
 */
function lineKey(row: LineRow): string {
  return `${row.machineId}\u0000${row.cwd}`;
}

/**
 * The rows still worth keeping.
 *
 * A queued card can move on without ever running — a person drags it to `doing`
 * themselves, closes it, or takes it to review — and that row must not stay
 * behind: it would keep a stale pill on a card nobody queued and, worse, start
 * a card in a state its owner already decided about. A row whose card is gone
 * from watchtower goes too, since nothing could ever clear it.
 */
export function prune(rows: readonly QueueRow[], cards: readonly QueueCard[]): QueueRow[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  return rows.filter((row) => {
    const card = byId.get(row.cardId);
    if (!card) return false;
    return card.state !== 'doing' && card.state !== 'done' && card.state !== 'review';
  });
}

/**
 * What a terminal is called in the pill.
 *
 * A person's own pi in that directory has no card and may have no name; the
 * directory is then the only honest thing to say, and the label truncates it.
 */
function terminalHolder(terminal: QueueTerminal, row: QueueRow): QueueHolder {
  return { id: terminal.name ?? row.cwd, title: terminal.name ?? row.cwd };
}
