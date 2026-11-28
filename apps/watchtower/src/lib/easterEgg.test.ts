// Three taps inside the window, and not three taps spread across a minute.
import { describe, expect, test } from 'bun:test';
import { EGG_TAPS, EGG_WINDOW_MS, registerTap } from './easterEgg';

describe('the easter egg', () => {
  test('three quick taps fire, and the count resets', () => {
    let taps: number[] = [];
    let fired = false;
    for (const at of [0, 200, 400]) {
      const result = registerTap(taps, at);
      taps = result.taps;
      fired = result.fired;
    }
    expect(fired).toBe(true);
    expect(taps).toEqual([]);
  });

  test('two taps and a pause never fire', () => {
    const first = registerTap([], 0);
    const stale = registerTap(first.taps, EGG_WINDOW_MS + 1);
    expect(stale.taps).toHaveLength(1);
    expect(stale.fired).toBe(false);
    const second = registerTap(stale.taps, EGG_WINDOW_MS + 100);
    expect(second.fired).toBe(false);
  });

  test('the rule is stated in one place', () => {
    expect(EGG_TAPS).toBe(3);
    expect(EGG_WINDOW_MS).toBe(1500);
  });
});
