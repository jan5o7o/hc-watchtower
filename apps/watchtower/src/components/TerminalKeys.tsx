// The terminal's own key row, because a soft keyboard has no Ctrl, Esc, Tab or
// arrows. See `lib/keys.ts` for the arithmetic; this is the row.
//
// The shape is one line that never wraps: the two sticky modifiers are pinned on
// the left and the keys scroll sideways behind them. It used to be `flex-wrap`
// with seven keys, which fit a 420px phone by 11px and — measured — went to two
// rows (76px) the moment a second was added or a narrower phone opened it. Two
// rows is not just taller: this panel is a flex column whose terminal is
// `flex-1`, so the extra line steals ~40px from the pty, the ResizeObserver
// refits, the pty is told a smaller size and the TUI redraws. A key row must
// never resize the terminal it types into.
//
// Three behaviours are not cosmetic and are why this is not a list of buttons:
//
//   * **A tap must not take focus.** xterm's input is a hidden textarea, so a
//     button that steals focus closes the soft keyboard — which makes a chord
//     impossible, since arming ctrl and typing a letter is two taps around a
//     keyboard that just went away. `pointerdown` is cancelled so focus stays
//     where it was, and the caller puts it back when it knows the keyboard is
//     wanted (arming a modifier is exactly that case).
//   * **The row scrolls, and one finger does both.** `touch-action: none` on the
//     row with the offset computed here, rather than native panning: the
//     pointerdown that must not steal focus is also the event a browser may read
//     as "this pointer is not for scrolling", and the platform this exists for is
//     the one where that is decided differently. Owning the drag makes tap-vs-drag
//     a threshold we set (`DRAG_SLOP_PX`), not a browser's opinion.
//   * **The key fires on `pointerup`, not `click`.** A press that is cancelled
//     because it moved is a scroll; and a tap whose compatibility `click` was
//     suppressed — which cancelling `pointerdown` is allowed to do — must still
//     send its key. Arming is the one thing that must be reliable.
//   * **Armed must be visible.** A sticky modifier rewrites the next keystroke,
//     so `aria-pressed` is set and the chip inverts. The panel also prints
//     `ctrl armed` beside the live indicator.
import { useEffect, useRef } from 'react';
import { cn } from '../lib/utils';
import {
  CHORD_KEYS,
  MODIFIERS,
  SPECIAL_KEYS,
  chordLabel,
  isDrag,
  scrollLeftFor,
  type ModifierName,
  type Modifiers,
  type SpecialKey,
} from '../lib/keys';

// The chips are *keycaps*, not icon buttons: they carry a word (`ctrl`, `esc`),
// they are the primary affordance on the device this exists for, and 10px muted
// text with no fill read as disabled. So a chip is 36px, 12px mono, on the same
// washed fill the segmented tabs use — still flat, still a hairline-free control.
// `select-none` and `touch-none` keep a long press from selecting the label or
// handing the drag to the browser halfway through.
const CHIP =
  'inline-flex min-h-9 min-w-9 shrink-0 touch-none select-none items-center justify-center rounded-md bg-muted px-2 font-mono text-xs text-foreground transition-colors hover:bg-accent';
const ARMED = 'bg-foreground text-background hover:bg-foreground hover:text-background';
// A chord target is narrower than a keycap: thirty-three of them on one line, and
// a single character needs no room to be read. The height is still 36px — it is
// still a tap target, and the row's height is the row's height.
const CHORD =
  'inline-flex min-h-9 min-w-8 shrink-0 touch-none select-none items-center justify-center rounded-md px-1.5 font-mono text-xs text-foreground transition-colors hover:bg-accent';

/** What one press turned out to be, held from pointerdown to pointerup. */
interface Press {
  pointerId: number;
  x: number;
  y: number;
  scrollLeft: number;
  moved: boolean;
  /** The chip under the finger when it landed — capture retargets later events. */
  chip: HTMLElement | null;
}

export default function TerminalKeys({
  mods,
  onToggle,
  onKey,
  onChord,
  onInteract,
  className,
}: {
  mods: Modifiers;
  onToggle: (name: ModifierName) => void;
  onKey: (key: SpecialKey) => void;
  /** A character tapped with a modifier armed, sent as one chord. */
  onChord: (key: string) => void;
  /** Records whether the terminal had focus before the tap rewrote anything. */
  onInteract: () => void;
  className?: string;
}) {
  const armed = mods.ctrl || mods.alt;
  const scroller = useRef<HTMLDivElement | null>(null);

  // Arming inserts thirty-four chips at the *start* of a row that may already be
  // scrolled a long way right, so without this the chord strip can appear entirely
  // off-screen while the row looks unchanged. A mode change shows the beginning
  // of the new content: the letters are the point, and they are first.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = 0;
  }, [armed]);
  // One press per pointer: a finger resting on a chip must not swallow the next
  // tap, and a second finger must not inherit the first one's target.
  const presses = useRef(new Map<number, Press>());

  const start = (event: React.PointerEvent<HTMLDivElement>) => {    // Keeps focus in xterm's textarea, so the keyboard survives the tap.
    event.preventDefault();
    onInteract();
    if (presses.current.has(event.pointerId)) return;
    const chip = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]') ?? null;
    presses.current.set(event.pointerId, {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      scrollLeft: scroller.current?.scrollLeft ?? 0,
      moved: false,
      chip,
    });
    // Captured on the row, so a finger that slides off a chip still reports its
    // end and a flick still scrolls. A pointer id the browser no longer knows
    // (a synthesised event, a pointer cancelled mid-tap) throws here, and losing
    // the capture is a smaller failure than losing the keystroke.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Not capturable; the tap still works, a drag may lose its end.
    }
  };

  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const held = presses.current.get(event.pointerId);
    const row = scroller.current;
    if (!held || !row) return;
    const dx = event.clientX - held.x;
    if (!held.moved && isDrag(dx, event.clientY - held.y)) held.moved = true;
    if (!held.moved) return;
    row.scrollLeft = scrollLeftFor(held.scrollLeft, held.x, event.clientX);
  };

  const end = (event: React.PointerEvent<HTMLDivElement>, send: boolean) => {
    const held = presses.current.get(event.pointerId);
    presses.current.delete(event.pointerId);
    if (held && event.currentTarget.hasPointerCapture?.(held.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(held.pointerId);
      } catch {
        // Already released.
      }
    }
    if (!send || !held || held.moved || !held.chip) return;
    const { act, mod, key } = held.chip.dataset;
    if (act === 'mod') {
      if (mod === 'ctrl' || mod === 'alt') onToggle(mod);
      return;
    }
    if (act === 'key') {
      const picked = SPECIAL_KEYS.find((candidate) => candidate.id === key);
      if (picked) onKey(picked);
      return;
    }
    if (act === 'chord') {
      const { chord } = held.chip.dataset;
      if (chord !== undefined) onChord(chord);
    }
  };

  return (
    <div
      role="toolbar"
      aria-label="terminal keys"
      // The pointer handlers live on the *row*, not on the scrolling box: the two
      // modifiers are pinned outside that box and a handler down there cannot see
      // them. That is how they went dead — the row rendered, the chips looked
      // pressed-able, and every tap on `ctrl`/`alt` did nothing at all.
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={(event) => end(event, true)}
      onPointerCancel={(event) => end(event, false)}
      // `min-w-0` on every level: a toolbar that cannot shrink is a toolbar that
      // widens its page, and this row is inside the chat panel.
      className={cn('flex min-w-0 touch-none select-none items-center gap-1', className)}
    >
      {/* Two chips, never scrolled away: a modifier you cannot reach is a
          modifier you cannot arm, and the keys that need one are to the right. */}
      <div className="flex shrink-0 items-center gap-1">
        {MODIFIERS.map((modifier) => (
          <button
            key={modifier.id}
            type="button"
            title={modifier.title}
            aria-label={modifier.title}
            aria-pressed={mods[modifier.id]}
            data-act="mod"
            data-mod={modifier.id}
            className={cn(CHIP, mods[modifier.id] && ARMED)}
          >
            {modifier.label}
          </button>
        ))}
      </div>
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
      {/* `overflow-y-hidden` is load-bearing, the same reason the tab bar needs
          it: `overflow-x: auto` alone leaves `overflow-y` computing to `auto`,
          and the row grows a vertical scrollbar on desktop. `keys-scroll` hides
          the horizontal one so 36px is 36px at every width. */}
      <div
        ref={scroller}
        data-role="keys-scroller"
        className="keys-scroll flex min-w-0 flex-1 touch-none items-center gap-1 overflow-x-auto overflow-y-hidden"
      >
        {/* While a modifier is armed the row leads with the characters it can be
            applied to, so a chord is two taps on this row and the soft keyboard is
            not involved at all — which is the only form that survives a keyboard
            that composes. The special keys stay behind a divider rather than
            disappearing: this is a mode, and nothing should vanish. */}
        {armed ? (
          <div data-role="chord-strip" className="flex shrink-0 items-center gap-1">
            {CHORD_KEYS.map((chord) => (
              <button
                key={chord}
                type="button"
                title={chordLabel(chord, mods)}
                aria-label={chordLabel(chord, mods)}
                data-act="chord"
                data-chord={chord}
                className={CHORD}
              >
                {chord === ' ' ? '␣' : chord}
              </button>
            ))}
            <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />
          </div>
        ) : null}
        {SPECIAL_KEYS.map((key) => (
          <button
            key={key.id}
            type="button"
            title={key.title}
            aria-label={key.title}
            data-act="key"
            data-key={key.id}
            className={CHIP}
          >
            {key.label}
          </button>
        ))}
      </div>
    </div>
  );
}
