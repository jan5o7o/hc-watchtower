// The conversation's order, as one list.
//
// Three things feed a chat panel and only one is authoritative:
//
//   items    the transcript (what actually happened)
//   turn     assistant content not in the transcript yet (running / just ended)
//   pending  the reader's message, sent but not in the transcript yet
//
// Order is not computed from timestamps across machines. The browser's clock and
// the core's clock differ, and the one time-comparison that mattered — "was this
// turn already running when I sent?" — was answered wrongly by it: a turn whose
// records arrived just after the send looked *newer* than the message, then its
// next turn looked newer again, and the bubble moved.
//
// So a send divides the list, and the caller says which side each turn is on:
//
//   above   a turn that already existed when the message was sent
//   pending the message itself, in the order the reader sent them
//   below   the reply to it: the turn that is running now, or its placeholder
//
// That is a fact the client can establish without comparing clocks: "this turn
// was already known to me when I pressed send" (see src/lib/turns.ts).

export interface PendingMessage {
  id: string;
  text: string;
  /** Epoch ms from the browser's clock, for ordering messages among themselves. */
  sentAt: number;
}

/** Assistant content not in the transcript yet. */
export interface TurnSlot {
  /** `live`: the in-flight placeholder the view paints while a turn is open. */
  key: string;
  /** The turn's own start, used for painting (not for ordering). */
  startedAt: number;
}

export type ConversationRow =
  | { kind: 'item'; key: string; index: number }
  | { kind: 'pending'; key: string; message: PendingMessage }
  | { kind: 'turn'; key: string; startedAt: number };

export function orderConversation(input: {
  /** Transcript item ids, in transcript order. */
  itemIds: string[];
  above?: TurnSlot[];
  pending: PendingMessage[];
  below?: TurnSlot[];
}): ConversationRow[] {
  const rows: ConversationRow[] = input.itemIds.map((id, index) => ({ kind: 'item', key: id, index }));

  for (const turn of input.above ?? []) {
    rows.push({ kind: 'turn', key: turn.key, startedAt: turn.startedAt });
  }

  // The reader's own order, not the clock's: two sends in one millisecond still
  // read in the order they were typed.
  const pending = [...input.pending].sort((a, b) => a.sentAt - b.sentAt);
  for (const message of pending) {
    rows.push({ kind: 'pending', key: message.id, message });
  }

  for (const turn of input.below ?? []) {
    rows.push({ kind: 'turn', key: turn.key, startedAt: turn.startedAt });
  }

  return rows;
}
