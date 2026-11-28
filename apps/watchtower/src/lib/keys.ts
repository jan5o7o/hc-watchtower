// The keys a phone does not have.
//
// A soft keyboard can type letters and Enter and nothing else: no Ctrl, no Esc,
// no Tab, no arrows. A pi TUI needs all four — Esc dismisses a dialog, Tab
// completes, the arrows pick from a menu and Ctrl+C interrupts a turn that has
// gone wrong — so the terminal panel carries its own row of keys and the two
// modifiers are *sticky*: tap `ctrl`, type the letter on the soft keyboard, and
// the pair goes out as one control byte.
//
// This module is the arithmetic only, so it is testable without a phone. The row
// itself is `components/TerminalKeys.tsx`, and it writes bytes through the same
// socket xterm's own keystrokes use.

/** Which modifiers the panel has armed. Sticky: cleared by the next key. */
export interface Modifiers {
  ctrl: boolean;
  /** Emulated the way a terminal emulator does it: Esc before the key. */
  alt: boolean;
}

export const NO_MODIFIERS: Modifiers = { ctrl: false, alt: false };

export type ModifierName = 'ctrl' | 'alt';

/**
 * What to say while a modifier is armed, or `null` when nothing is armed.
 *
 * Arming a modifier is invisible state on purpose — the next key is rewritten —
 * so the panel says it in words next to the live indicator rather than leaving
 * a person to notice a chip's colour.
 */
export function armLabel(mods: Modifiers): string | null {
  if (mods.ctrl && mods.alt) return 'ctrl+alt armed';
  if (mods.ctrl) return 'ctrl armed';
  if (mods.alt) return 'alt armed';
  return null;
}

/**
 * Ctrl+`@` … Ctrl+`_` are the same subtraction as Ctrl+A … Ctrl+Z: the ASCII
 * control range is the top three bits gone. `?` and space are the two that do
 * not follow it (Ctrl+? is DEL, Ctrl+space is NUL), so they are named.
 */
const NAMED_CONTROLS: Record<string, number> = {
  ' ': 0x00,
  '@': 0x00,
  '[': 0x1b,
  '\\': 0x1c,
  ']': 0x1d,
  '^': 0x1e,
  _: 0x1f,
  '?': 0x7f,
};

/**
 * The control byte for one character, or `null` when Ctrl means nothing to it
 * (Ctrl+1 is not a keystroke anywhere).
 */
export function controlCode(char: string): string | null {
  if (char.length !== 1) return null;
  const upper = char.toUpperCase();
  if (upper >= 'A' && upper <= 'Z') return String.fromCharCode(upper.charCodeAt(0) & 0x1f);
  const named = NAMED_CONTROLS[upper];
  return named === undefined ? null : String.fromCharCode(named);
}

/**
 * The bytes for a keystroke, with the armed modifiers applied.
 *
 * Only single printable characters are translated. Two cases are deliberately
 * left alone: input that is already a control byte (Enter `\r`, Backspace
 * `\x7f`, the terminal's own Esc) — Ctrl must not turn Return into something
 * else — and anything longer than one character, because that is a paste, and
 * converting every letter of a pasted path into a control byte would corrupt
 * text the person cannot get back.
 */
export function applyModifiers(data: string, mods: Modifiers): string {
  if (!data) return data;
  if (!mods.ctrl && !mods.alt) return data;
  if (data.length !== 1) return data;
  const code = data.charCodeAt(0);
  if (code < 0x20 || code === 0x7f) return data;
  const body = mods.ctrl ? (controlCode(data) ?? data) : data;
  return mods.alt ? `\x1b${body}` : body;
}

/** The two focus reports a terminal sends when it enabled focus reporting. */
export const FOCUS_IN = '\x1b[I';
export const FOCUS_OUT = '\x1b[O';

/**
 * Whether `onData` delivered *typing* rather than an answer to the program.
 *
 * This is the inverse question to the one that used to be asked here
 * (`isTerminalReport`), and the inversion is the fix. `onData` carries two
 * kinds of thing: what a person typed, and what the terminal replied when the
 * program asked it something — focus in/out (`CSI I`), a cursor position
 * (`CSI row;col R`), device attributes (`CSI ? … c`), an OSC colour reply, an
 * XTVERSION answer (`DCS >|…ST`), a mode report (`CSI ? … $ y`), a kitty keyboard
 * flag reply (`CSI ? … u`). Only the first may consume a sticky modifier.
 *
 * Enumerating the *reports* is the losing side of that bet: every new query a TUI
 * learns is another spelling that silently disarms `ctrl` at the exact moment
 * somebody arms it. Enumerating the *keystrokes* is a closed, small set that has
 * not changed in decades, and getting it wrong in the safe direction (an
 * unknown sequence is treated as a report, so the modifier stays armed).
 */
export function isTyping(data: string): boolean {
  if (!data) return false;
  // Plain text, a control byte (Enter, Tab, ^C), an IME paste: typing.
  if (!data.startsWith('\x1b')) return true;
  // A cursor key (bare or with a modifier parameter), in either cursor-key mode.
  if (/^\x1b\[[0-9;]*[ABCDHF]$/.test(data)) return true;
  if (/^\x1bO[ABCDHF]$/.test(data)) return true;
  // The tilde family: insert, delete, pgup, pgdn, the function keys.
  if (/^\x1b\[[0-9]+(;[0-9]+)?~$/.test(data)) return true;
  // alt + a character, which a terminal emulator spells as an escape prefix.
  if (/^\x1b[^\x1b]$/.test(data)) return true;
  // Everything else beginning with ESC is the terminal answering something.
  return false;
}

/** The two sticky chips. Arming one is a two-step keystroke, not a chord. */
export const MODIFIERS: Array<{ id: ModifierName; label: string; title: string }> = [
  { id: 'ctrl', label: 'ctrl', title: 'ctrl — then type the key: ctrl+c interrupts a turn' },
  { id: 'alt', label: 'alt', title: 'alt — then type the key: alt+b back a word, alt+f forward' },
];

/** A key the soft keyboard cannot produce. */
export interface SpecialKey {
  id: string;
  /** Mono and as short as it can be: the row is one scrolling line on a phone. */
  label: string;
  /** Hover and screen-reader text, since the label is an abbreviation. */
  title: string;
  /** The bytes, or the `[A` form of an arrow. */
  data: string;
  /**
   * A terminal that turned on application cursor keys (DECCKM) reads `OA` and
   * refuses `[A`, so an arrow has two spellings and xterm knows which is live.
   */
  applicationData?: string;
  /**
   * The final byte of the `CSI 1;<mod><final>` spelling. Keys that take a
   * modifier are spelled by xterm with one, so ctrl+↑ is `CSI 1;5A` and not an
   * escape prefix — which is why `applyModifiers` cannot be what builds them.
   */
  final?: string;
  /** The `CSI <n>;<mod> ~` number, for the keys spelled that way (pgup, del…). */
  tilde?: number;
}

export const SPECIAL_KEYS: SpecialKey[] = [
  // First because interrupting is the one keystroke a phone must be able to
  // send in a single tap: two taps with the keyboard open is not a panic button.
  { id: 'ctrl-c', label: '^C', title: 'ctrl+c — interrupt whatever is running', data: '\x03' },
  { id: 'escape', label: 'esc', title: 'escape — dismisses a pi dialog', data: '\x1b' },
  { id: 'tab', label: 'tab', title: 'tab — completion', data: '\t' },
  { id: 'btab', label: '⇧tab', title: 'shift+tab — completion backwards', data: '\x1b[Z' },
  { id: 'up', label: '↑', title: 'up — previous item', data: '\x1b[A', applicationData: '\x1bOA', final: 'A' },
  { id: 'down', label: '↓', title: 'down — next item', data: '\x1b[B', applicationData: '\x1bOB', final: 'B' },
  { id: 'left', label: '←', title: 'left — back one character', data: '\x1b[D', applicationData: '\x1bOD', final: 'D' },
  { id: 'right', label: '→', title: 'right — forward one character', data: '\x1b[C', applicationData: '\x1bOC', final: 'C' },
  { id: 'home', label: 'home', title: 'home — start of the line', data: '\x1b[H', applicationData: '\x1bOH', final: 'H' },
  { id: 'end', label: 'end', title: 'end — end of the line', data: '\x1b[F', applicationData: '\x1bOF', final: 'F' },
  { id: 'pgup', label: 'pgup', title: 'page up — back a screen of the transcript', data: '\x1b[5~', tilde: 5 },
  { id: 'pgdn', label: 'pgdn', title: 'page down — forward a screen', data: '\x1b[6~', tilde: 6 },
  { id: 'delete', label: 'del', title: 'delete — forward delete', data: '\x1b[3~', tilde: 3 },
  // The readline keys a phone keyboard has no chord for. Ctrl+D ends an input,
  // Ctrl+L redraws a screen a pi TUI has painted over, Ctrl+R searches history.
  { id: 'ctrl-d', label: '^D', title: 'ctrl+d — end of input', data: '\x04' },
  { id: 'ctrl-l', label: '^L', title: 'ctrl+l — redraw the screen', data: '\x0c' },
  { id: 'ctrl-r', label: '^R', title: 'ctrl+r — search history', data: '\x12' },
];

/**
 * The keys a sticky modifier can be applied to **without a keyboard**.
 *
 * This exists because a soft keyboard cannot be trusted to hand the app a single
 * keystroke: Android IMEs compose (or report `keyCode: 229`), so xterm receives a
 * composed word, and `applyModifiers` refuses to rewrite anything longer than one
 * character — correctly, because a paste must never become a run of control
 * bytes. A single-key chord is therefore not always expressible *from* the
 * keyboard, no matter how careful the listeners are.
 *
 * So the row offers the same chord as two taps. The set is exactly the characters
 * `controlCode` gives a control meaning to — the letters, and the punctuation
 * whose ASCII position maps onto the control range — which is why a chip here can
 * never be a chord that does nothing.
 */
export const CHORD_KEYS: string[] = [
  ...'abcdefghijklmnopqrstuvwxyz',
  '@',
  '[',
  '\\',
  ']',
  '^',
  '_',
  '?',
  ' ',
];

/** How a chord is said in a title: `ctrl+c`, `ctrl+alt+c`, and `space` by name. */
export function chordLabel(key: string, mods: Modifiers): string {
  const prefix = [mods.ctrl ? 'ctrl' : null, mods.alt ? 'alt' : null].filter(Boolean).join('+');
  const name = key === ' ' ? 'space' : key;
  return prefix ? `${prefix}+${name}` : name;
}

/** The xterm modifier parameter: 1 + shift 1, alt 2, ctrl 4. */
export function modifierParam(mods: Modifiers): number {
  return 1 + (mods.ctrl ? 4 : 0) + (mods.alt ? 2 : 0);
}

/**
 * The bytes for a chip, in the cursor-key mode the terminal is actually in and
 * with the armed modifiers applied.
 *
 * The three spellings are xterm's own: a modified cursor key is
 * `CSI 1;<mod><final>`, a modified tilde key is `CSI <n>;<mod> ~`, and anything
 * else falls back to `applyModifiers` (alt as an escape prefix, ctrl as the
 * control byte, and nothing at all where ctrl means nothing).
 */
export function keyBytes(
  key: SpecialKey,
  applicationCursorKeys: boolean,
  mods: Modifiers = NO_MODIFIERS,
): string {
  if (mods.ctrl || mods.alt) {
    const param = modifierParam(mods);
    if (key.final) return `\x1b[1;${param}${key.final}`;
    if (key.tilde !== undefined) return `\x1b[${key.tilde};${param}~`;
    return applyModifiers(key.data, mods);
  }
  if (applicationCursorKeys && key.applicationData) return key.applicationData;
  return key.data;
}

/**
 * How long after a chord a matching `onData` character counts as the keyboard's
 * echo of the keystroke that chord already sent.
 *
 * The chord is taken on `keydown` and `preventDefault()`ed, which is supposed to
 * stop the browser inserting the character — and on Android an IME may insert it
 * anyway. Without this the person gets `0x03` *and* a bare `c`, so the guard is
 * narrower and more forgiving than the failure: same character, single, within
 * 150ms. Nothing else is swallowed, so a deliberate `c` after a chord arrives
 * normally (a person cannot type one inside that window, and a paste is longer
 * than one character).
 */
export const CHORD_ECHO_MS = 150;

/** Whether `data` is the keyboard echoing a chord that was already sent. */
export function isChordEcho(
  data: string,
  sentChar: string | null,
  sentAt: number,
  now: number,
  windowMs: number = CHORD_ECHO_MS,
): boolean {
  if (!sentChar || data !== sentChar) return false;
  return now - sentAt >= 0 && now - sentAt <= windowMs;
}

/**
 * How far a finger may travel before a press is a drag rather than a tap.
 *
 * The key row scrolls sideways, so the two gestures share one finger: under this
 * the chip fires, over it the row moves and no key is sent. 8px is below the
 * ~10px a thumb drifts on a deliberate tap and well under a scroll.
 */
export const DRAG_SLOP_PX = 8;

/** Whether a press has become a drag. */
export function isDrag(dx: number, dy: number): boolean {
  return Math.abs(dx) > DRAG_SLOP_PX || Math.abs(dy) > DRAG_SLOP_PX;
}

/**
 * Where the row should be scrolled to, given where the drag began.
 *
 * Dragging left shows what is on the right, so the offset is subtracted — the
 * sign is the whole of the arithmetic and the one thing worth pinning.
 */
export function scrollLeftFor(startScrollLeft: number, startX: number, clientX: number): number {
  return startScrollLeft - (clientX - startX);
}
