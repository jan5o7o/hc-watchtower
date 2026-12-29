// What a card's run is doing, derived — never stored.
//
// A card in `doing` holds a `sessionId`; the session row holds a `pane_id`; and
// hc is the only thing that knows whether the program in that pane is mid-turn.
// So "is this card finished, or is it still thinking" is a join of three facts
// that already exist, and copying the answer onto the card would be a cache with
// no one to clear it: a person replying resumes `working`, a killed terminal goes
// from `done` to gone, and the tag would keep saying "finished" either way. Same
// reason the pi banner has three reasons and caches nothing it cannot re-ask.
//
// Everything here is pure so the rules can be tested without a cache, a core or
// a watchtower: the caller does the reads (`server/main.ts` → `boardFor`).
//
// The one write this file motivates is the hand-off: an agent that ends its
// final message with `HANDOFF: review` has *claimed* the card is reviewable, and
// the gateway moves it to `review` once the run has settled. `done` stays
// human-only — review is not a verdict, it is "the agent stopped and said so".

/** The lanes a card can be in, as far as a run cares. */
export type RunState = 'none' | 'starting' | 'working' | 'finished' | 'blocked' | 'ended' | 'broken';

/** The agent's own claim, read from the last assistant message. */
export type Handoff = 'review' | 'blocked';

/** Just the card fields this derivation reads; the caller passes the full card. */
export interface RunCard {
  state: string;
  sessionId: string | null;
}

/** Just the session fields this derivation reads. */
export interface RunSession {
  state: string;
  /** `terminal` for a shell: it has no transcript and no turns. */
  kind?: string | null;
  created_at: number | null;
  /** Touched by reconcile while live, and by `closeSession` when it ends — so
   *  for a closed run this is the best "it stopped then" the row still has. */
  last_seen?: number | null;
  error: string | null;
}

/** Just the terminal fields this derivation reads, from one `hc ls`. */
export interface RunTerminal {
  live: boolean;
  /** hc's OSC report: working | done | idle | blocked | error. */
  status: string | null;
  turn: number | null;
  /** When hc last changed the status — for a settled run, when it stopped. */
  statusMs: number | null;
  /** `killed` when something ended the program rather than it exiting. */
  reason: string | null;
  exitCode: number | null;
}

export interface CardRun {
  state: RunState;
  /** The run's own start: the session row's creation, not the card's edit time. */
  startedAt: number | null;
  /** When it settled. Only set for `finished`/`blocked`: hc's status change. */
  settledAt: number | null;
  /** hc's turn counter, for a live program. */
  turn: number | null;
  /** One line a person can read: what ended, or what it waits on. */
  detail: string | null;
  /** The agent's claim from the transcript, when there is one. */
  handoff: Handoff | null;
}

const NONE: CardRun = { state: 'none', startedAt: null, settledAt: null, turn: null, detail: null, handoff: null };

export function deriveRun(
  card: RunCard,
  session: RunSession | null | undefined,
  terminal: RunTerminal | null | undefined,
): CardRun {
  if (!card.sessionId) {
    // A card in `doing` with no session is not "waiting" — the start wrote the
    // card before it wrote the session, or the session was removed. Say that.
    if (card.state === 'doing') {
      return { ...NONE, state: 'broken', detail: 'no session was recorded — start it again' };
    }
    return NONE;
  }
  const startedAt = session?.created_at ?? null;
  if (!session) {
    return { ...NONE, state: 'ended', startedAt, detail: 'the session row is gone' };
  }
  // A shell has no turns and no transcript: it is not a run that finished, and
  // calling it "ended" would put a warning on every terminal card.
  if (session.kind === 'terminal') return NONE;
  if (session.state === 'failed') {
    return { ...NONE, state: 'ended', startedAt, detail: session.error ?? 'the session failed' };
  }
  if (session.state === 'closed') {
    // A closed session on a card that has moved on is not a failure: the run
    // finished and its terminal was taken down (a queued start closes a settled
    // holder so one checkout never has two agents in it). A closed session on a
    // card still in `doing` is the case a person needs to see.
    if (card.state === 'doing') return { ...NONE, state: 'ended', startedAt, detail: 'the run ended' };
    return {
      ...NONE,
      state: 'finished',
      startedAt,
      settledAt: session.last_seen ?? null,
      detail: 'its session was closed',
    };
  }
  if (!terminal) {
    return { ...NONE, state: 'ended', startedAt, detail: 'its terminal is gone' };
  }
  if (!terminal.live) {
    return {
      ...NONE,
      state: 'ended',
      startedAt,
      turn: terminal.turn,
      detail: terminal.reason === 'killed' ? 'killed' : exitDetail(terminal.exitCode),
    };
  }

  const turn = terminal.turn ?? null;
  switch (terminal.status) {
    case 'working':
      return { ...NONE, state: 'working', startedAt, turn };
    case 'done':
    case 'idle':
      // `done` is "completed, unseen"; `idle` is the same prompt, seen. Both mean
      // the turn ended — and neither means the *card* is done.
      if ((turn ?? 0) === 0) return { ...NONE, state: 'starting', startedAt, turn };
      return { ...NONE, state: 'finished', startedAt, settledAt: terminal.statusMs ?? null, turn };
    case 'blocked':
      return {
        ...NONE,
        state: 'blocked',
        startedAt,
        settledAt: terminal.statusMs ?? null,
        turn,
        detail: 'waiting for an answer',
      };
    case 'error':
      return { ...NONE, state: 'ended', startedAt, turn, detail: 'pi reported an error' };
    default:
      // No OSC report yet. A turn already counted means it is working without
      // saying so; zero turns means it has not started talking yet.
      return { ...NONE, state: (turn ?? 0) > 0 ? 'working' : 'starting', startedAt, turn };
  }
}

function exitDetail(exitCode: number | null): string {
  return exitCode === null ? 'the process exited' : `exited with ${exitCode}`;
}

/**
 * The claim at the end of the transcript.
 *
 * Only the last assistant message is read, and only its last few lines: the
 * brief itself contains the words `HANDOFF: review`, so an agent that quotes
 * its instructions while explaining why it cannot proceed must not be read as
 * having finished. A claim has to be the *last thing* the agent said.
 */
const SENTINEL = /^[\s>*_#`-]*HANDOFF:\s*(review|blocked)\b/i;
const TAIL_LINES = 5;

export function handoffOf(items: ReadonlyArray<{ kind: string; text: string }>): Handoff | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind !== 'assistant') continue;
    // The tail, read backwards: a claim is the last thing said. Scanning forward
    // returned the *first* sentinel in the window, so a final message that said
    // `HANDOFF: review` and then `HANDOFF: blocked` read as `review`.
    const lines = item.text.split('\n').filter((line) => line.trim());
    for (const line of lines.slice(-TAIL_LINES).reverse()) {
      const match = SENTINEL.exec(line);
      if (match) return match[1]!.toLowerCase() as Handoff;
    }
    return null; // the last assistant message decides; earlier ones are history
  }
  return null;
}

/**
 * How many cards one message may propose.
 *
 * A cap, not a limit of the format: an agent that finds twenty things can say
 * so in prose, and a board that accepts twenty cards from one turn is a board
 * nobody triages. Five is what fits a lane and what a person can read without
 * scrolling.
 */
export const PROPOSAL_CAP = 5;

/** One card an agent asked for. `acceptance` is optional — a person fills it in. */
export interface Proposal {
  title: string;
  brief: string;
  acceptance: string | null;
}

/**
 * The line an agent proposes a card with, and the rules that keep it honest.
 *
 * `CARD: <title> :: <what the work is> :: <the command that proves it>`
 *
 * A fence is stripped before scanning, because an agent explaining the format
 * writes it inside one — and a proposal quoted in an explanation is not a
 * proposal. Only `::` separates the fields (a title may hold any other
 * punctuation), and a line with no title is skipped rather than refused: an
 * agent's stray formatting must not become an error under a board it cannot see.
 */
const CARD_SENTINEL = /^[\s>*_#`-]*CARD:\s*(.+)$/i;
const FENCE = /```[\s\S]*?```/g;

/**
 * One message's worth of proposals: the cards it asks for, and the message's own
 * identity.
 *
 * The identity is what a claim is keyed on (`claimProposal` in `server/db.ts`),
 * and it has to be the message rather than hc's turn. A turn is a counter on a
 * terminal, and a terminal is gone the moment the run settles — so a card read at
 * `turn 3` while the session ran was read again at `turn -1` once it closed, and
 * the same `CARD:` line became a second, identical card. pi gives every entry an
 * id that does not change while the file only grows, so the same message is the
 * same proposal no matter when, or by which process, it is read. The parser marks
 * the ids it had to invent with `~`; one of those falls back to a digest of the
 * text, which is just as stable and never borrows another message's claim.
 */
export interface ProposalSource {
  /** The assistant message, as `pi` wrote it — or `text:<digest>` when it had no id. */
  id: string;
  proposals: Proposal[];
}

/** `proposalsOf`'s input: a transcript item, whose `id` the parser fills in. */
export type ProposalItem = { kind: string; text: string; id?: string };

export function proposalSourceOf(items: ReadonlyArray<ProposalItem>): ProposalSource | null {
  let last: ProposalItem | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind !== 'assistant') continue;
    last = item;
    break;
  }
  if (last === null) return null;

  // A `~` id is the parser's own counter, not pi's: it can name a different
  // message two reads later, so it is not an identity. The text is.
  const stable = last.id && !last.id.startsWith('~');
  return { id: stable ? last.id! : `text:${digest(last.text)}`, proposals: cardsIn(last.text) };
}

export function proposalsOf(items: ReadonlyArray<ProposalItem>): Proposal[] {
  return proposalSourceOf(items)?.proposals ?? [];
}

function cardsIn(text: string): Proposal[] {
  const proposals: Proposal[] = [];
  for (const line of text.replace(FENCE, '').split('\n')) {
    if (proposals.length >= PROPOSAL_CAP) break;
    const match = CARD_SENTINEL.exec(line);
    if (!match) continue;
    // An agent bolds the whole line as often as not (`**CARD: retry the upload**`),
    // and a card titled `retry the upload**` is a typo a person has to fix — so
    // the emphasis is stripped off each field's ends (a backticked done test is
    // the same noise around a command).
    const clean = (value: string | undefined) => (value ?? '').replace(/^[*_`\s]+|[*_`\s]+$/g, '');
    const [title, brief, acceptance] = match[1]!.split('::').map(clean);
    if (!title) continue;
    proposals.push({
      title: title.slice(0, 200),
      brief: (brief ?? '').slice(0, 8_000),
      acceptance: acceptance ? acceptance.slice(0, 400) : null,
    });
  }
  return proposals;
}

/**
 * A short, stable, pure key for a message the parser could not name.
 *
 * FNV-1a, 32 bits: one number per text, the same number in every process and
 * every release. It is not a security hash and does not need to be — a collision
 * would only mean two messages nobody numbered were read as one.
 */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * The one automatic move: may the board send this card to `review` by itself?
 *
 * Three conditions, and each one is load-bearing:
 *   - `doing` — a card anywhere else has no run to judge, and `review` is where
 *     this move *ends*. That is what makes a second board read a no-op rather
 *     than a second PATCH: the write itself changes the fact the rule reads.
 *   - `finished` — a settled run. A working agent has not said anything last,
 *     and a `blocked` one is waiting for an answer, not for a reviewer.
 *   - the claim is `review` — `blocked` moves nothing (a question is answered in
 *     the chat), and `done` is never reachable this way at all.
 *
 * It lives here, not in the loop that applies it (`applyHandoffs` in
 * server/main.ts), because the test that has to prove "moved once, and never
 * again" must read the same three conditions the gateway does. A rule copied
 * into a test is a rule that can drift away from the code it claims to check.
 */
export function handoffMoves(card: RunCard, run: CardRun): boolean {
  return card.state === 'doing' && run.state === 'finished' && run.handoff === 'review';
}

/**
 * How long a settled run may sit in `doing` before the board moves the card.
 *
 * The hand-off is the agent's own claim, and most runs make it. The failure this
 * covers is the one that cost two queued cards an hour: a run settles without a
 * claim, the card stays `doing`, and *a `doing` card holds its checkout* — so the
 * queue behind it waits for a person who has not noticed. Ten minutes is about
 * the time it takes to read the finished turn, and short enough that the cards
 * behind it are not parked all afternoon.
 */
export const STALL_GRACE_MS = 10 * 60_000;

/**
 * Whether a card is stalled: its agent stopped, and nothing — no claim, no person
 * — has moved it. This is `handoffMoves` with the fallback trigger.
 *
 * Three states, never `blocked`: an agent waiting on an answer is a question in
 * the chat, and moving the card past it would answer the question by hiding it.
 * `working` and `starting` are a turn in progress. `none` is a card that was
 * never started, which belongs in `ready`, not `review`.
 *
 * The cutoff is the run's own `settledAt`, not the card's `updatedAt`: an edit to
 * a stalled card must not restart the clock, and a lost tick is never a lost
 * card because the timestamp does not move. `settledAt` is null for a state that
 * never settles, so a missing one is "not yet", not "now".
 */
export function stalledRun(
  card: RunCard,
  run: CardRun,
  now = Date.now(),
  graceMs = STALL_GRACE_MS,
): boolean {
  if (card.state !== 'doing') return false;
  if (run.state !== 'finished' && run.state !== 'ended' && run.state !== 'broken') return false;
  if (run.settledAt === null) return false;
  return now - run.settledAt >= graceMs;
}

/** Whether a card with this run is waiting on a person rather than on hc. */
/**
 * What a DELETE may do with a card, given the run its session points at.
 *
 * The judgment is `run`, never the card's age: a two-week-old brief can be the
 * only record of a decision, while a card edited a minute ago whose run is dead
 * is safe to remove. And it is the run, not the lane, because a `doing` card
 * whose agent stopped is exactly the case a person wants to clear — refusing it
 * on the lane alone made that card undeletable until it was dragged to review.
 *
 *   live   (starting/working) → refuse: an agent is mid-turn, and taking its card
 *                               away leaves work with nothing pointing at it.
 *   blocked                   → confirm: the agent is waiting on an answer, so the
 *                               delete drops a question someone has to see first.
 *   finished                  → close: the run settled, so its session is taken
 *                               down too — an idle pi left in a checkout keeps
 *                               every queued start for that directory refused.
 *   ended / broken / none     → allow: nothing is running, nothing waits.
 */
export type DeleteVerdict = 'refuse' | 'confirm' | 'close' | 'allow';

export function deleteVerdict(run: CardRun['state']): DeleteVerdict {
  switch (run) {
    case 'starting':
    case 'working':
      return 'refuse';
    case 'blocked':
      return 'confirm';
    case 'finished':
      return 'close';
    default:
      return 'allow';
  }
}

export function needsPerson(card: RunCard, run: CardRun): boolean {
  if (card.state !== 'doing') return false;
  return run.state === 'finished' || run.state === 'blocked' || run.state === 'ended' || run.state === 'broken';
}
