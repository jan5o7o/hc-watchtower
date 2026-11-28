// Dragging a finger over the terminal scrolls its scrollback.
//
// xterm 6 has no scroll gesture of its own for a phone. Its wheel handler is
// the only thing that scrolls the buffer, and a phone has no wheel; the one
// touch handler it registers drives *text selection*. So before this module the
// terminal in a session panel was a static picture of the last screen on the
// device this app is mostly used from — the shell's 300 lines of output were in
// the buffer, `term.scrollLines` would show them, and nothing a finger does
// reached it.
//
// The arithmetic is here rather than in the component because the rounding is
// the whole problem: a slow drag delivers a few pixels per `touchmove`, so
// rounding each event on its own yields zero every time and the terminal never
// moves. Travel is carried between events instead, and that is worth a test.

/** Where one drag has been measured to, and the sub-cell travel not yet spent. */
export interface DragScroll {
  /** The last `clientY` the drag was measured from. */
  readonly y: number;
  /** Pixels carried to the next move, so a slow drag still moves eventually. */
  readonly leftover: number;
}

/** A drag that has not been measured yet. */
export function startDrag(y: number): DragScroll {
  return { y, leftover: 0 };
}

/**
 * How many lines the finger has travelled since the last move.
 *
 * Positive is *later* lines: the content follows the finger, so dragging up —
 * `clientY` falling — moves the view forward, the same way every other scroller
 * on the device behaves. The caller applies it with `term.scrollLines(lines)`.
 */
export function dragScroll(
  state: DragScroll,
  clientY: number,
  cellHeight: number,
): { lines: number; state: DragScroll } {
  // A hidden or not-yet-measured terminal has no cell height. Nothing moves,
  // and the drag is not corrupted by a division by zero.
  if (!(cellHeight > 0)) return { lines: 0, state };

  // Every move is measured from the last one, and whatever is short of a whole
  // cell is left for the next: the reference always advances, so travel that
  // comes back (a finger that jitters) subtracts instead of being counted
  // twice.
  const total = state.y - clientY + state.leftover;
  const lines = Math.trunc(total / cellHeight);
  return { lines, state: { y: clientY, leftover: total - lines * cellHeight } };
}

/**
 * The wheel delta one line of finger travel is worth.
 *
 * A finger and a wheel count the same way, so nothing has to flip: `dragScroll`
 * calls *later* lines positive (the content follows the finger), and a wheel
 * calls *later* positive too (`deltaY > 0` is a wheel rolled down, and
 * `scrollLines(1)` shows the next line). One cell of travel is therefore
 * `cellHeight` pixels of wheel, which in a scrollback buffer moves one line.
 *
 * It matters because a full-screen program is scrolled by the wheel and never by
 * `scrollLines`: the terminal's alternate buffer has no scrollback of its own, so
 * the gesture has to arrive as the wheel the TUI already understands. Zero for a
 * pane with no measured cell height, the same way `dragScroll` refuses to move.
 */
export function wheelDeltaFor(lines: number, cellHeight: number): number {
  if (!(cellHeight > 0)) return 0;
  return lines * cellHeight;
}
