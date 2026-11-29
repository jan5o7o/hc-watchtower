// What a session row is: an agent, a shell, or a board card's run.
//
// Only two of the three are stored. `kind` is the session's own column — `pi`
// or `terminal` — and it says which program runs in that terminal. "Task" is
// not a program; it is where the session came from. The pointer lives on the
// card (`sessionId`, in the store, which owns cards), so it is derived from the
// cards rather than copied onto the session row: a copy would have to be kept
// in step with a card the store may delete, and a run started before the tag
// existed would still read as an ordinary pi session in a list that is about to
// say "this run was started by a card".

export type SessionType = 'pi' | 'terminal' | 'task';

/** What the row's icon is, for a screen reader and a hover. */
export const SESSION_TYPE_LABEL: Record<SessionType, string> = {
  pi: 'pi session',
  terminal: 'terminal session',
  task: 'task session',
};

/**
 * The class of one session row.
 *
 * A task wins over the stored kind. The board only ever starts pi, so in
 * practice the two cannot both be true; when a card points at a shell anyway,
 * "this exists because someone started a card" is the more specific fact and
 * the one this list is read for.
 */
export function sessionType(
  session: { id: string; kind?: string | null },
  /**
   * Session ids a card points at; absent until the cards have been read. Any
   * `has` works — a `Set` in the tests, the session→card `Map` in the view.
   */
  taskSessionIds?: { has(id: string): boolean } | null,
): SessionType {
  if (taskSessionIds?.has(session.id)) return 'task';
  return session.kind === 'terminal' ? 'terminal' : 'pi';
}
