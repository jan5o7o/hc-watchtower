// Which cards have just been listed on the board.
//
// A card that appears — created here, created in another tab, or a board read
// that did not have it a moment ago — says so with one pass of the brand colour
// on its border, and then goes back to being an ordinary card. The rule lives
// here rather than in `ProjectBoard` because it is state with a clock in it: a
// set, a diff against the previous read, and a timer per card.
//
// Four things are deliberate:
//
// - **The first read is the baseline.** Mounting the project page must not light
//   up every card already on the board, so the diff starts empty and the first
//   read that lands only populates it. A read that has not landed (`ready`
//   false) is not a board of zero cards either.
// - **A different project is not a board that grew a card.** `boardKey` resets
//   the baseline, because opening another project would otherwise read as every
//   card on it being new.
// - **The optimistic card is not the one that shines.** A create draws the card
//   under a `pending_` id before the store has one, and the answer re-keys it a
//   moment later; both look like an addition, and a pass started on the first
//   would restart from brand the instant the second arrived — one card, two
//   flashes, the second of them mid-fade. So the pass belongs to the *saved*
//   card: the pulse lands when the board really has the work, and a create that
//   was refused never flashes at all.
// - **A removed card keeps its timer.** The timer expiring is the only thing
//   that takes an id out of the set, so a card that leaves mid-pass cannot leave
//   an id behind that would never shine again.
import { useEffect, useRef, useState } from 'react';
import { NEW_CARD_MS, isPendingCard, newlyListed } from '../lib/board';

/**
 * @param ids      every card id the board is showing, in no particular order
 * @param boardKey the board these ids belong to — a new key is a new baseline
 * @param ready    the read has landed; before that, `ids` is not the board
 * @returns the ids that are still inside their highlight
 */
export function useNewCards(
  ids: readonly string[],
  boardKey: string,
  ready: boolean,
): ReadonlySet<string> {
  const known = useRef<{ key: string; ids: Set<string> } | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const fresh = useRef<string[]>([]);
  const [lit, setLit] = useState<readonly string[]>([]);

  // State for the render, the ref for the effect: reading `lit` inside an effect
  // would put it in that effect's dependencies and re-run the diff on every tick.
  const commit = (next: readonly string[]): void => {
    fresh.current = [...next];
    setLit(fresh.current);
  };

  const hold = (id: string, ms: number): void => {
    const running = timers.current.get(id);
    if (running !== undefined) clearTimeout(running);
    timers.current.set(
      id,
      setTimeout(() => {
        timers.current.delete(id);
        commit(fresh.current.filter((entry) => entry !== id));
      }, ms),
    );
    if (!fresh.current.includes(id)) commit([...fresh.current, id]);
  };

  useEffect(() => {
    if (!ready) return;
    const previous = known.current;
    known.current = { key: boardKey, ids: new Set(ids) };
    if (previous === null || previous.key !== boardKey) return;

    for (const id of newlyListed([...previous.ids], ids)) {
      if (!isPendingCard(id)) hold(id, NEW_CARD_MS);
    }
  }, [ids, boardKey, ready]);

  // A board unmounted mid-pass leaves no timer behind.
  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) clearTimeout(timer);
      running.clear();
    };
  }, []);

  return new Set(lit);
}
