// Morse, as data — the login screen's lamp spells its own name.
//
// A signal lamp is the one thing on a login page with nothing else to say, so the
// watchtower's window flashes "Sign in." in the international code. The pattern
// lives here rather than in `@keyframes` because it is ~70 timed on/off steps:
// hand-written as CSS that is unreadable, untestable and impossible to change
// without counting percentages.
//
// The timing is the standard one, in units: a dot is 1, a dash is 3, the gap
// between two elements of a letter is 1, between letters 3, between words 7.
// One unit is `DEFAULT_UNIT_MS` — 120 ms, i.e. about 8 units a second, which is
// the slow end of what an operator would send and comfortably readable as a
// flashing light.

/** ITU Morse: letters, digits and the punctuation a login screen could want. */
export const MORSE: Record<string, string> = {
  a: '.-',
  b: '-...',
  c: '-.-.',
  d: '-..',
  e: '.',
  f: '..-.',
  g: '--.',
  h: '....',
  i: '..',
  j: '.---',
  k: '-.-',
  l: '.-..',
  m: '--',
  n: '-.',
  o: '---',
  p: '.--.',
  q: '--.-',
  r: '.-.',
  s: '...',
  t: '-',
  u: '..-',
  v: '...-',
  w: '.--',
  x: '-..-',
  y: '-.--',
  z: '--..',
  '0': '-----',
  '1': '.----',
  '2': '..---',
  '3': '...--',
  '4': '....-',
  '5': '.....',
  '6': '-....',
  '7': '--...',
  '8': '---..',
  '9': '----.',
  '.': '.-.-.-',
  ',': '--..--',
  '?': '..--..',
  '!': '-.-.--',
  "'": '.----.',
  '/': '-..-.',
  '(': '-.--.',
  ')': '-.--.-',
  ':': '---...',
  ';': '-.-.-.',
  '=': '-...-',
  '+': '.-.-.',
  '-': '-....-',
  _: '..--.-',
  '"': '.-..-.',
  $: '...-..-',
  '@': '.--.-.',
};

export const DEFAULT_UNIT_MS = 120;

/**
 * The unit a lamp on a *screen* should use: 180 ms. A dot is then 180 ms on and
 * 180 ms off — 2.8 flashes a second, under the three that WCAG 2.3.1 draws for
 * flashing content. `DEFAULT_UNIT_MS` is an operator's speed, not a page's.
 */
export const SCREEN_UNIT_MS = 180;

const DOT = 1;
const DASH = 3;
const GAP_IN_LETTER = 1;
const GAP_BETWEEN_LETTERS = 3;
const GAP_BETWEEN_WORDS = 7;

/** The message as symbols, for a comment, a log line or a test: `... .. --. -.`. */
export function morseCode(message: string): string {
  return words(message)
    .map((word) => codes(word).join(' '))
    .filter(Boolean)
    .join(' / ');
}

/** How long the whole message takes, in units — no leading or trailing gap. */
export function morseUnits(message: string): number {
  return schedule(message).reduce((sum, step) => sum + step.ms, 0);
}

/** One on/off step of the lamp. */
export interface MorseStep {
  on: boolean;
  ms: number;
}

/**
 * The message as a lamp schedule: alternating on/off steps in milliseconds.
 *
 * Gaps are emitted *between* things, never before the first or after the last
 * element, so a caller can loop the list with its own pause and not inherit a
 * double gap.
 */
export function morseSchedule(message: string, unitMs = DEFAULT_UNIT_MS): MorseStep[] {
  return schedule(message).map((step) => ({ ...step, ms: step.ms * unitMs }));
}

/** Units, before they are scaled to milliseconds. */
function schedule(message: string): MorseStep[] {
  const steps: MorseStep[] = [];
  words(message)
    .map(codes)
    .filter((letterCodes) => letterCodes.length > 0)
    .forEach((letterCodes, wordIndex) => {
      if (wordIndex > 0) steps.push({ on: false, ms: GAP_BETWEEN_WORDS });
      letterCodes.forEach((code, charIndex) => {
        if (charIndex > 0) steps.push({ on: false, ms: GAP_BETWEEN_LETTERS });
        Array.from(code).forEach((symbol, symbolIndex) => {
          if (symbolIndex > 0) steps.push({ on: false, ms: GAP_IN_LETTER });
          steps.push({ on: true, ms: symbol === '-' ? DASH : DOT });
        });
      });
    });
  return steps;
}

/** The Morse for each character of one word, in order; unknown characters drop out. */
function codes(word: string): string[] {
  return Array.from(word)
    .map((ch) => MORSE[ch])
    .filter((code): code is string => Boolean(code));
}

function words(message: string): string[] {
  return message
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}
