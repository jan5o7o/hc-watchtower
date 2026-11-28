// The login lamp's message is pinned, not eyeballed: "Sign in." in the
// international code, with the standard unit timing. If the table drifts, or a
// symbol is given the wrong length, the lamp spells something else — which is the
// one failure this feature cannot have (a wrong pattern still flashes).
import { describe, expect, test } from 'bun:test';
import { DEFAULT_UNIT_MS, MORSE, morseCode, morseSchedule, morseUnits } from './morse';

const MESSAGE = 'Sign in.';

describe('morse', () => {
  test('spells "Sign in." — S i g n / i n .', () => {
    // S = ..., i = .., g = --., n = -., word gap, i = .., n = -., . = .-.-.-
    expect(morseCode(MESSAGE)).toBe('... .. --. -. / .. -. .-.-.-');
  });

  test('the table is the ITU one where it matters', () => {
    expect(MORSE.s).toBe('...');
    expect(MORSE.o).toBe('---');
    expect(MORSE['.']).toBe('.-.-.-');
    expect(MORSE['0']).toBe('-----');
    expect(MORSE[' ']).toBeUndefined();
  });

  test('a dot is one unit, a dash three, and the gaps are the standard ones', () => {
    const steps = morseSchedule('s', DEFAULT_UNIT_MS);
    // ... → on,off,on,off,on — no trailing gap, so a loop cannot double it.
    expect(steps).toEqual([
      { on: true, ms: 1 * DEFAULT_UNIT_MS },
      { on: false, ms: 1 * DEFAULT_UNIT_MS },
      { on: true, ms: 1 * DEFAULT_UNIT_MS },
      { on: false, ms: 1 * DEFAULT_UNIT_MS },
      { on: true, ms: 1 * DEFAULT_UNIT_MS },
    ]);
    const dash = morseSchedule('t', DEFAULT_UNIT_MS);
    expect(dash).toEqual([{ on: true, ms: 3 * DEFAULT_UNIT_MS }]);
  });

  test('gaps: 1 inside a letter, 3 between letters, 7 between words', () => {
    expect(morseSchedule('e e', DEFAULT_UNIT_MS)).toEqual([
      { on: true, ms: 1 * DEFAULT_UNIT_MS },
      { on: false, ms: 7 * DEFAULT_UNIT_MS },
      { on: true, ms: 1 * DEFAULT_UNIT_MS },
    ]);
    expect(morseSchedule('ee', DEFAULT_UNIT_MS).filter((step) => !step.on)).toEqual([
      { on: false, ms: 3 * DEFAULT_UNIT_MS },
    ]);
  });

  test('the message is 69 units long — 8.3 s at 120 ms, 12.4 s on screen', () => {
    // 5 + 3 + 3 + 3 + 9 + 3 + 5 + 7 + 3 + 3 + 5 + 3 + 17 (S i g n / i n .)
    expect(morseUnits(MESSAGE)).toBe(69);
    const schedule = morseSchedule(MESSAGE, DEFAULT_UNIT_MS);
    expect(schedule.reduce((sum, step) => sum + step.ms, 0)).toBe(69 * DEFAULT_UNIT_MS);
    expect(schedule.every((step, index) => step.on === (index % 2 === 0))).toBe(true);
  });

  test('an unknown character is skipped rather than sent as a gap', () => {
    expect(morseCode('a~b')).toBe('.- -...');
  });
});
