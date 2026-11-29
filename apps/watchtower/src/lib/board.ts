// The run a board card points at, as the SPA reads it.
//
// The gateway derives this (`server/board.ts` owns the rules and the tests for
// them); the client only decides how to say it and which cards want a person.
// Keeping the wording here means the board and the nav badge cannot disagree
// about whether a card is "waiting on you".

export type RunState = 'none' | 'starting' | 'working' | 'finished' | 'blocked' | 'ended' | 'broken';
export type Handoff = 'review' | 'blocked';

export interface CardRun {
  state: RunState;
  startedAt: number | null;
  settledAt: number | null;
  turn: number | null;
  detail: string | null;
  handoff: Handoff | null;
}

export interface CardQueue {
  requestedAt: number;
  /**
   * The checkout this row is waiting for — the queue row's own `(machine, cwd)`.
   *
   * Deliberately not the card's `machineId`/`cwd`: those are the *run's* target,
   * written when a card starts, and a card that has never run carries none. The
   * row is about a directory a person named, so a card re-targeted by a later
   * start cannot drag its old wait onto a checkout nobody queued it for.
   *
   * It is also what makes two queued cards one line: `withQueueRank` renumbers
   * only the cards whose target is the moved card's, so moving one line cannot
   * repaint another one's ranks.
   */
  target: RunTarget;
  /**
   * The card's rank in its own checkout's line, 1 is the head, and how many
   * cards that line holds — `2nd of 3 for this checkout`.
   *
   * Both come from the gateway, which reads them from the whole line
   * (`lineRanks` in `server/queue.ts`). They are absent on the row a write paints
   * before the gateway has answered: a card that has just asked to queue is at
   * the back of a line whose length this board cannot see, and "1st of 1" would
   * be a promise the next read takes back.
   */
  index?: number;
  total?: number;
  /** Who holds the checkout, or null when the row is only waiting its turn. */
  holder: { id: string; title: string } | null;
}

export interface BoardCardLike {
  state: string;
  blockedReason?: string | null;
  run?: CardRun | null;
  queue?: CardQueue | null;
}

/**
 * Whether this card is waiting on a person.
 *
 * `review` and a `blockedReason` are the board's own words. A card in `doing`
 * whose run has stopped is the case nobody could see before: the agent finished,
 * nothing moved, and the board looked exactly like a card still being worked on.
 *
 * A *queued* card is deliberately not one of these: it is waiting on a checkout,
 * not on a person, and the gateway starts it by itself. Counting it would put a
 * card the queue owns into the rail's "needs you" badge and teach a person to
 * open a card whose only job is to sit there.
 */
export function needsPerson(card: BoardCardLike): boolean {
  if (card.state === 'review' || card.blockedReason) return true;
  if (card.state !== 'doing' || !card.run) return false;
  const state = card.run.state;
  return state === 'finished' || state === 'blocked' || state === 'ended' || state === 'broken';
}

/**
 * A card waiting its turn in a checkout: `ready` with a queue row.
 *
 * The queue is this cache's own row, not a lane the store knows, so the card
 * stays `ready` — moving it would be a second state for "about to run" that
 * nothing in the store can clear. The board is what shows the wait: see
 * `doingLane` and `doingCounts`.
 */
export function isQueued(card: BoardCardLike): boolean {
  return card.state === 'ready' && Boolean(card.queue);
}

/**
 * The card already running in a checkout, or null when it is free.
 *
 * This is the same question `startTask` answers when it refuses with
 * `checkout_busy` — a card in `doing` on the same machine in the same directory
 * — so a ready card whose checkout is taken can say "add to queue" up front
 * instead of starting into a refusal a person has to read and then answer with a
 * second click. Nothing is guessed: the rule is the gateway's, byte-equal on the
 * path, because it is the comparison that refusal is made on.
 *
 * A *queued* card is not a holder: it is stored `ready` and only drawn in
 * `doing`, and the queue is where it waits, not what it occupies. An empty
 * target is not busy either — with no checkout named there is nothing to hold,
 * and the form is where that gets said.
 *
 * The answer is only ever a hint: a holder this board cannot see (another
 * project's card, a run belonging to another instance) still refuses the start,
 * and that refusal is the one place the queue is offered as a choice.
 */
export function checkoutHolder<T extends CheckoutCard>(cards: readonly T[], target: RunTarget): T | null {
  if (!target.cwd.trim()) return null;
  for (const card of cards) {
    if (card.state !== 'doing') continue;
    if (card.machineId !== target.machineId || card.cwd !== target.cwd) continue;
    return card;
  }
  return null;
}

/**
 * What a ready card's footer offers: start it, queue it, or fix it first.
 *
 * Three answers because the gateway allows exactly three outcomes, and saying
 * the wrong one is how a person ends up reading a refusal: a card with no done
 * test cannot be started *or* queued (`acceptance_required`), a card whose
 * checkout is held cannot be started (`checkout_busy`) but can be queued, and
 * anything else starts now. `null` means the card offers nothing — it is not in
 * `ready`, or a queue row already says the request is in.
 *
 * Kept out of the JSX so the rule can be tested without a browser: the board has
 * enough re-render paths that an `if` written inline is a rule nobody can read.
 */
export type StartOffer = 'start' | 'queue' | 'edit';

export function startOffer(card: { state: string; acceptance: string | null; queued: boolean; held: boolean }): StartOffer | null {
  if (card.state !== 'ready' || card.queued) return null;
  if (!(card.acceptance ?? '').trim()) return 'edit';
  return card.held ? 'queue' : 'start';
}

/**
 * What the create form's split `add` can do with the card it is about to make.
 *
 * A card is created *and then* something happens to it, and the four things a
 * person means by "add" are those: leave it in the backlog, hand it to `ready`
 * where a start is one tap away, start it now, or put it in line behind a
 * checkout somebody else holds. Nothing here is a new lane or a new state — a
 * `start` and a `queue` create their card in `ready` first, so a run that cannot
 * begin leaves a card exactly where a person would have dragged it by hand.
 */
export type CreateAction = 'backlog' | 'ready' | 'start' | 'queue';

/** The plain `add` (and Enter in the form): the card waits in `backlog`. */
export const DEFAULT_CREATE_ACTION: CreateAction = 'backlog';

/**
 * The lane a create writes for each action.
 *
 * `start` and `queue` are `ready` on purpose: both are a promise about a run,
 * and the promise is made from the lane a run starts in. When the promise is
 * refused — no done test, no folder, a checkout somebody holds — the card is
 * still there, in the one lane a person would then work it from.
 */
export function createStateFor(action: CreateAction): 'backlog' | 'ready' {
  return action === 'backlog' ? 'backlog' : 'ready';
}

/** One row of the create form's menu. */
export interface CreateChoice {
  action: CreateAction;
  label: string;
  /** What this choice does, in one line, under the label. */
  hint: string;
  /** Why the gateway would refuse it right now, or null when it would not. */
  blocked: string | null;
}

/**
 * The four things `add` can mean, and which of them can be honoured now.
 *
 * Only the three that start a run can be unavailable, and the reasons are the
 * gateway's own refusals in its own order (`acceptance_required`,
 * `brief_required`, `cwd_required`, `checkout_busy`) — the same order
 * `startOffer` answers in, because the two must not disagree about why a card
 * cannot start. Saying it before the click is the point: a person who typed no
 * done test gets one line in the menu instead of a card in `ready` and a red
 * refusal under the board.
 *
 * `held` is the card already running in the folder a start would use (see
 * `checkoutHolder`). It blocks `start` only — the queue is exactly what it is
 * for, and offering `add and start` at a checkout that is busy would be the
 * four steps the queue's own button exists to save.
 */
export function createChoices(input: {
  acceptance: string;
  brief: string;
  cwd: string;
  held?: { title: string } | null;
}): CreateChoice[] {
  const needs = !input.acceptance.trim()
    ? 'a card with no done test cannot be started — add one first'
    : !input.brief.trim()
      ? 'the agent needs a scope: what to touch, what not to'
      : !input.cwd.trim()
        ? 'this project has no folder yet — set a default space first'
        : null;
  const held = input.held && needs === null ? `"${input.held.title}" holds this checkout — add to queue instead` : null;
  return [
    {
      action: 'backlog',
      label: 'add to backlog',
      hint: 'waits here until you say it is ready',
      blocked: null,
    },
    {
      action: 'ready',
      label: 'add to ready',
      hint: 'one tap away from a run, but nothing starts now',
      blocked: null,
    },
    {
      action: 'start',
      label: 'add and start',
      hint: 'creates the card and starts pi on it now',
      blocked: needs ?? held,
    },
    {
      action: 'queue',
      label: 'add to queue',
      hint: 'creates it in ready and runs it when the checkout is free',
      blocked: needs,
    },
  ];
}

/**
 * The doing lane's two numbers: what holds a checkout now, and what waits
 * behind it. Named together because the header says them together —
 * `doing 1 - queued 3` — and a lane that counted only the running cards would
 * hide the work a person already asked for.
 *
 * `running` is the lane itself. `queued` is every card with a queue row, read
 * from the whole board rather than from the lane, because a queued card still
 * carries `ready` as its state.
 */
export function doingCounts(cards: readonly BoardCardLike[]): { running: number; queued: number } {
  let running = 0;
  let queued = 0;
  for (const card of cards) {
    if (card.state === 'doing') running += 1;
    else if (isQueued(card)) queued += 1;
  }
  return { running, queued };
}

/**
 * Which lane a card is *drawn* in, as opposed to which one it is stored in.
 *
 * Only one difference exists, and it is the queue: a queued card is stored in
 * `ready` and drawn in `doing`, below the running cards, because that is where
 * it will run and the queue is the lane's own future. Every row that writes a
 * card still reads `card.state` — the pill, the arrows, the dequeue — so the
 * drawing cannot become a second truth about the card.
 */
export function drawnLane(card: BoardCardLike): string {
  return isQueued(card) ? 'doing' : card.state;
}

/** "4m", "3h", "2d" — a settled run's age, in the smallest honest unit. */
export function sinceText(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** One short label for a card's pill, or null when there is no run to report. */
export function runLabel(run: CardRun | null | undefined, now = Date.now()): string | null {
  if (!run) return null;
  switch (run.state) {
    case 'none':
      return null;
    case 'starting':
      return 'starting';
    case 'working':
      return run.turn ? `running · turn ${run.turn}` : 'running';
    case 'finished':
      return run.settledAt ? `finished ${sinceText(run.settledAt, now)}` : 'finished';
    case 'blocked':
      return 'needs an answer';
    case 'ended':
      return run.detail ? `ended · ${run.detail}` : 'ended';
    case 'broken':
      return 'no session';
  }
}

/**
 * What a queued card's pill says: the state, and its place in the line.
 *
 * `queued 2/3` — the rank and the length, because next-in-line and last-in-line
 * used to read identically and that is the whole point of the queue. It stays
 * short enough for a 170px lane (a lane where two cards are one behind the other
 * is exactly the case a person needs at a glance); the sentence is `queueTitle`,
 * which the pill shows on hover.
 *
 * The rank is omitted rather than guessed when the gateway has not answered yet:
 * `queued` is true, `2nd of 3` is not known.
 */
export function queueLabel(queue: CardQueue | null | undefined): string | null {
  if (!queue) return null;
  const place = queuePlace(queue);
  return place ? `queued ${place}` : 'queued';
}

/**
 * The queued pill's hover text: the whole wait, untruncated.
 *
 * Behind a named holder the wait has an *owner a person can go look at* — that
 * is the whole reason to say it, because the fix is opening that card, not
 * waiting longer. Nothing is cut here on purpose: the pill had to drop the
 * sentence to fit, and a tooltip has the room the pill does not, so a long card
 * title arrives whole. With nobody in the way it is the age, the same honest
 * unit a settled run uses.
 *
 * The rank goes before the holder, in the order the question is asked: *when do I
 * run* first, *what is in the way* second.
 */
export function queueTitle(queue: CardQueue | null | undefined, now = Date.now()): string | null {
  if (!queue) return null;
  const waited = sinceText(queue.requestedAt, now);
  const place = queue.index && queue.total ? `${ordinal(queue.index)} of ${queue.total} for this checkout` : null;
  if (!queue.holder) return `queued ${waited} — ${place ?? 'waiting for the checkout to be free'}`;
  return `queued ${waited} — ${place ? `${place}, ` : ''}behind "${queue.holder.title}"`;
}

/**
 * Whether a queued card can move up or down the line right now.
 *
 * Disabled at the ends of the line — the head cannot go up, the last cannot go
 * down — and while the rank is unknown, because a move is a rank to *take* and
 * there is no line to take it in until the gateway has answered. The ends are
 * the rule the arrows exist for: a control that looks available and does nothing
 * teaches a person the queue is broken.
 */
export function queueCanMove(queue: CardQueue | null | undefined): { up: boolean; down: boolean } {
  if (!queue || !queue.index || !queue.total) return { up: false, down: false };
  return { up: queue.index > 1, down: queue.index < queue.total };
}

/** `2/3` — the pill's own shorthand for the rank and the length. */
function queuePlace(queue: CardQueue): string | null {
  return queue.index && queue.total ? `${queue.index}/${queue.total}` : null;
}

/** `1st`, `2nd`, `3rd`, `11th` — how a person says a place in a line. */
function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/**
 * The tone a queue pill takes, as literal class names. One tone only: yellow,
 * the pending colour — a queued card is work a person already asked for and is
 * waiting on, which is neither a success nor a failure (the owner's call; it
 * used to be plain grey so it could not compete with the run pill). Empty when
 * there is no queue, so it is safe in a `cn(...)` call.
 */
export function queueTone(queue: CardQueue | null | undefined): string {
  return queue ? 'border border-warning/50 text-warning' : '';
}

/**
 * The running colour, named once — `board.test.ts` pins that `runTone`'s
 * `working` border and `runEdge`'s edge are still this one token, because the
 * pill and the card it sits on are meant to be the same green.
 */
const RUNNING_EDGE = 'border-success/50';

/**
 * The tone a run pill takes, as literal class names (Tailwind scans source text,
 * so an interpolated variant would silently emit nothing).
 *
 * A `working` run is green, the one state that means the agent is going right
 * now; `starting` stays plain because it is not yet running.
 *
 * `finished` is orange, not a success: the run stopping is not the work being
 * good — that is what a person opening the card is for. It is also not yellow:
 * yellow is `queueTone`'s "waiting", and a settled run waiting on a person and a
 * card waiting for a checkout are different answers to "why is nothing
 * happening", which a lane has to tell apart at 10px.
 */
export function runTone(run: CardRun | null | undefined): string {
  switch (run?.state) {
    case 'working':
      return `border ${RUNNING_EDGE} text-success`;
    case 'finished':
      return 'border border-orange/50 text-orange';
    case 'blocked':
    case 'ended':
    case 'broken':
      return 'border border-destructive/50 text-destructive';
    default:
      return 'border border-border text-muted-foreground';
  }
}

/**
 * The edge a card takes while its run is going — the running pill's own border,
 * on the card, so a lane of eight cards can be scanned for "is an agent on
 * this" without reading a single 10px label. Not a second state: the pill still
 * says `running · turn 3`, the card only wears the colour of it.
 *
 * Same shape as `queueTone` / `runTone`: literal class names, one branch per
 * tone, the default last, so it is safe in a `cn(...)` call and Tailwind can see
 * every candidate.
 *
 * It carries the *hover* colour too, because a card's edge is also its "this
 * opens" affordance and a hover rule outranks a base one in the stylesheet:
 * leaving `hover:border-foreground/30` on a card whose base is green would grey
 * the edge out exactly while a finger is on it. A deeper green says "still
 * running, and it opens"; nothing else about the card changes.
 *
 * Only `working` speaks here — the state whose pill says `running`. `starting`
 * has not reached the machine yet, and a finished, blocked or ended run is not
 * going, so those cards keep the plain hairline the rest of the board has.
 */
export function runEdge(run: CardRun | null | undefined): string {
  return run?.state === 'working'
    ? `${RUNNING_EDGE} hover:border-success/70`
    : 'border-border hover:border-foreground/30';
}

/** The fields a create form writes, before either the store or a person has seen them. */
export interface NewCardDraft {
  title: string;
  brief: string;
  acceptance: string;
  branch: string;
}

/** The card the board shows while a create is still in flight. */
export interface OptimisticCard {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  acceptance: string | null;
  branch: string | null;
  state: 'backlog' | 'ready';
  blockedReason: null;
  machineId: null;
  cwd: null;
  sessionId: null;
  prUrl: null;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * The card a create puts on the board before the store has answered.
 *
 * It has the shape the store writes, not a placeholder shape of its own: the
 * lane, the pills and the editor read these fields, so a different shape would
 * mean a second renderer for "not saved yet" and the two would drift. The id is
 * local and never sent — `pending_` is not a card the store knows about.
 *
 * The position is the end of the lane the create writes, because that is where
 * the store puts a new card. Lanes sort by position, so anywhere else would make
 * the optimistic card jump when the real one lands.
 */
export function optimisticCard(
  id: string,
  projectId: string,
  draft: NewCardDraft,
  cards: ReadonlyArray<{ state: string; position: number }> = [],
  options: { state?: 'backlog' | 'ready'; now?: number } = {},
): OptimisticCard {
  const state = options.state ?? 'backlog';
  const now = options.now ?? Date.now();
  // `MAX(position) + 1`, or 0 in an empty lane — the store's own rule.
  const last = cards.reduce((max, card) => (card.state === state ? Math.max(max, card.position) : max), -1);
  return {
    id,
    projectId,
    title: draft.title.trim(),
    brief: draft.brief.trim(),
    acceptance: draft.acceptance.trim() || null,
    branch: draft.branch.trim() || null,
    state,
    blockedReason: null,
    machineId: null,
    cwd: null,
    sessionId: null,
    prUrl: null,
    position: last + 1,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * The two things a ready card's footer can ask for, and the two writes that
 * answer them: run it now, or run it when the checkout is free.
 */
export type StartRequest = 'start' | 'queue';

/** The pair every request carries: where the agent should work. */
export interface RunTarget {
  machineId: string;
  cwd: string;
}

/** Just the card fields `promisedCard` and `checkoutHolder` read. */
export interface CheckoutCard {
  id: string;
  state: string;
  machineId: string | null;
  cwd: string | null;
}

/**
 * One card as its request leaves, before the gateway has answered.
 *
 * A tap on `start` or `add to queue` used to be a round trip the card sat through
 * unmoved: nothing on the board changed until the answer landed *and* the next
 * board read joined the run or the queue row, which at a 30 s poll is two waits
 * for one tap. Both writes are knowable the moment they are asked for, so the
 * card is drawn as the ask: `start` puts it in `doing` under a `starting` pill,
 * `queue` gives it the yellow `queued` pill it will keep until a checkout frees.
 *
 * What is guessed is only what the request itself says — the lane a run occupies,
 * the target it names, and the queue row. Position, session id and the run's
 * later states belong to the store and to hc, so they are left exactly as they
 * were: an optimistic card is a first paint, not a second truth, and the board
 * read after the answer is what fills the joins in. A refusal puts the snapshot
 * back (the caller keeps it), which is the same animated revert a move makes.
 *
 * `board` is the list in hand, read for the card already holding the checkout: the
 * optimistic queue row names the same holder the gateway's refusal would, so the
 * pill does not spend a round trip saying "waiting for the checkout to be free"
 * about a directory it can already see is taken.
 */
export function promisedCard<
  T extends { id: string; state: string; machineId: string | null; cwd: string | null; queue?: CardQueue | null; run?: CardRun | null },
>(
  card: T,
  request: StartRequest,
  target: RunTarget,
  options: { board?: readonly (CheckoutCard & { title: string })[]; now?: number } = {},
): T {
  const now = options.now ?? Date.now();
  if (request === 'queue') {
    const holder = options.board ? checkoutHolder(options.board, target) : null;
    return {
      ...card,
      // The lane is not what a queue changes: a queued card is stored `ready` and
      // *drawn* in `doing` (`isQueued` / `drawnLane`), so writing a lane here
      // would be a second state nothing in the store can clear.
      //
      // The target goes in the *row* and not on the card: `machineId`/`cwd`
      // belong to a run, and a card that has not started yet has none.
      queue: {
        requestedAt: now,
        target: { machineId: target.machineId, cwd: target.cwd },
        holder: holder ? { id: holder.id, title: holder.title } : null,
      },
    };
  }
  return {
    ...card,
    state: 'doing',
    machineId: target.machineId,
    cwd: target.cwd,
    queue: null,
    // The gateway writes the session id onto the card and hc owns every state
    // after this one; `starting` is the label for exactly this gap.
    run: { state: 'starting', startedAt: now, settledAt: null, turn: null, detail: null, handoff: null },
  };
}

/**
 * The same card with its queue row taken back, before the gateway has answered.
 *
 * The mirror of `promisedCard('queue')`: the request is a row, so taking it back
 * is deleting the row, and the card returns to the lane it was stored in all
 * along — the lanes are what the pill's tap was covering.
 */
export function unqueuedCard<T extends { queue?: CardQueue | null }>(card: T): T {
  return card.queue == null ? card : { ...card, queue: null };
}

/**
 * The same card list with one queued card moved to another rank, before the
 * gateway has answered.
 *
 * The mirror of `withCardState` for the order: the person's arrow is one gesture
 * and the line should answer it, not a round trip. `index` is the rank it takes
 * (1 is the head) and every card in the line is renumbered to match, so the
 * numbers on the pills stay a 1..n of one line rather than two cards claiming the
 * same place.
 *
 * What is guessed is only the position *within the line this board can see*: the
 * gateway owns which rows are one line (`machine_id, cwd`), and its answer plus
 * the next board read are what the list finally shows. A card with no queue row,
 * or a rank that is already the one asked for, comes back as the same list.
 *
 * **One line only.** The line is read of the moved card's target
 * (`CardQueue.target`, the row's own checkout) and not of every queued card this
 * board holds: one board can show two checkouts' waits at once, and numbering them
 * as one would repaint the other line's pills to agree with a write that never
 * happened. A card waiting on another checkout is returned as the same object.
 */
export function withQueueRank<T extends { id: string; queue?: CardQueue | null }>(
  cards: readonly T[],
  id: string,
  index: number,
): T[] {
  const moved = cards.find((card) => card.id === id)?.queue;
  if (!moved) return cards.slice();
  const line = cards
    .filter((card) => card.queue && sameLine(card.queue, moved.target))
    .slice()
    .sort((a, b) => (a.queue!.index ?? 0) - (b.queue!.index ?? 0) || a.queue!.requestedAt - b.queue!.requestedAt);
  const from = line.findIndex((card) => card.id === id);
  if (from === -1) return cards.slice();
  const to = Math.max(0, Math.min(Math.round(index) - 1, line.length - 1));
  if (to === from) return cards.slice();
  const ordered = line.slice();
  const [lifted] = ordered.splice(from, 1);
  ordered.splice(to, 0, lifted!);
  const ranks = new Map(ordered.map((card, place) => [card.id, { index: place + 1, total: ordered.length }]));
  return cards.map((card) => {
    const rank = card.queue ? ranks.get(card.id) : undefined;
    if (!card.queue || !rank) return card;
    if (card.queue.index === rank.index && card.queue.total === rank.total) return card;
    return { ...card, queue: { ...card.queue, ...rank } };
  });
}

/**
 * Whether two rows wait on the same checkout, compared the way the write's own
 * line key compares them (`lineKey` in `server/queue.ts`): byte-equal on both
 * fields, so a trailing slash is a different directory here too and the paint
 * cannot renumber a line the gateway would not have written.
 */
function sameLine(queue: CardQueue, target: RunTarget): boolean {
  return queue.target.machineId === target.machineId && queue.target.cwd === target.cwd;
}

/** One card added or replaced by id — what a create's answer does to the cache. */
export function upsertCard<T extends { id: string }>(cards: readonly T[], card: T): T[] {
  const index = cards.findIndex((current) => current.id === card.id);
  if (index === -1) return [...cards, card];
  const next = cards.slice();
  next[index] = card;
  return next;
}

/** The same list without one card: a create that failed must leave nothing behind. */
export function removeCard<T extends { id: string }>(cards: readonly T[], id: string): T[] {
  return cards.filter((card) => card.id !== id);
}

/**
 * One card moved to another lane, before the store has answered.
 *
 * The move is a state write and nothing else: position, run and queue are facts
 * the store (or hc, through it) owns, and guessing them here would put a lie on
 * the board that the answer then has to take back. A card already in the target
 * lane is returned untouched, so a repeated tap cannot bump `updatedAt` twice or
 * churn the list identity.
 *
 * A card this list does not hold is left alone rather than appended: a move is
 * never a create, and appending would invent a card out of a stale id.
 */
export function withCardState<T extends { id: string; state: string }>(
  cards: readonly T[],
  id: string,
  state: string,
): T[] {
  let changed = false;
  const next = cards.map((card) => {
    if (card.id !== id || card.state === state) return card;
    changed = true;
    return { ...card, state };
  });
  return changed ? next : cards.slice();
}

/**
 * The id prefix a card wears before the store has given it one.
 *
 * `optimisticCard` is the card the create form draws the instant the form is
 * submitted — the store has not answered yet, so there is no id to key it by and
 * one is invented. The answer replaces the row with the saved card, and this
 * prefix is the only mark that says which of two ids is the same card.
 */
export const PENDING_PREFIX = 'pending_';

/** True for the id a card wears before the store has given it one. */
export function isPendingCard(id: string): boolean {
  return id.startsWith(PENDING_PREFIX);
}

/**
 * How long a card that has just been listed keeps its highlight.
 *
 * It is the length of the `card-added` keyframe in `index.css` (0.9s) plus the
 * frame it takes for the class to come off, so the fade always finishes on its
 * own and the class is only ever removed from a card that is already back to its
 * own hairline.
 */
export const NEW_CARD_MS = 1000;

/**
 * A done test as a dropdown row can carry it: one line, and a line rather than a
 * paragraph. A card whose `acceptance` is a page of instructions still keeps it
 * — only the *suggestion* is dropped, because an option is one clipped row and a
 * wall of prose there is a list nobody can read past.
 */
const DONE_TEST_SUGGESTION_MAX = 160;

/**
 * How two done tests are compared — never how one is stored or inserted.
 *
 * `Prod is deployed`, `prod is deployed` and `Prod is deployed.` are one thing a
 * person meant, and a dropdown that offers all three is a dropdown that makes
 * you choose between them. Case, inner spacing and trailing full stops are
 * folded for the comparison; the first spelling met is the one carried, and the
 * counts merge, so the project's habit outranks any of its punctuation.
 */
function doneTestKey(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .trim()
    .toLowerCase();
}

/**
 * The done tests this project has already used, most used first.
 *
 * A done test is the least varied line on a card — `bun run test`, `prod is
 * deployed` — so the second card in a project usually repeats the first one's
 * word for word, and retyping it is the work this removes. The suggestions are
 * therefore the board's own `acceptance` values and never a list this repo
 * invented: a done test names *this* project's check, and a curated one would be
 * a command for somebody else's checkout.
 *
 * Ordered by how often a value has been used (used on four cards is the
 * project's habit, used once is a card), ties in first-seen order — `sort` is
 * stable — so two reads of the same board never reshuffle the list under a
 * finger. `current` is dropped: the field already holds it, and offering it back
 * is a row whose only possible effect is nothing. Blank values are not
 * suggestions, because a card without a done test has no vocabulary to lend.
 */
export function doneTestChoices(
  values: Iterable<string | null | undefined>,
  current = '',
  limit = 8,
): string[] {
  const held = doneTestKey(current);
  const seen = new Map<string, { text: string; count: number }>();
  for (const value of values) {
    const text = (value ?? '').trim();
    if (!text || text.length > DONE_TEST_SUGGESTION_MAX || text.includes('\n')) continue;
    const key = doneTestKey(text);
    if (!key || key === held) continue;
    const row = seen.get(key);
    if (row) row.count += 1;
    else seen.set(key, { text, count: 1 });
  }
  return [...seen.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((row) => row.text);
}

/**
 * The ids that were not in the previous read: cards that have just appeared.
 *
 * A reorder is not an addition — the list is compared as a set, so a card that
 * only changed lane, position or its run keeps its id and stays quiet. The first
 * read of a board is not a list of new cards either; the caller decides that by
 * having nothing to compare against (`known === null`), not by this function.
 */
export function newlyListed(previous: readonly string[], current: readonly string[]): string[] {
  const before = new Set(previous);
  return current.filter((id) => !before.has(id));
}
