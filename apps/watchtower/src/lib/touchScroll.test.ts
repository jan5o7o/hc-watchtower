import { describe, expect, test } from 'bun:test';
import { dragScroll, startDrag, wheelDeltaFor } from './touchScroll';

describe('dragScroll', () => {
  test('one cell of travel is one line, in the direction of the finger', () => {
    const down = dragScroll(startDrag(200), 216, 16);
    expect(down.lines).toBe(-1); // finger fell: earlier lines
    const up = dragScroll(startDrag(216), 200, 16);
    expect(up.lines).toBe(1); // finger rose: later lines
  });

  test('a slow drag accumulates instead of rounding to nothing', () => {
    // Five moves of 4 px: rounding each on its own is 0 every time, which is
    // the bug this carry exists for. 20 px is one 16 px cell and 4 px spare.
    let state = startDrag(400);
    let moved = 0;
    for (let i = 1; i <= 5; i += 1) {
      const step = dragScroll(state, 400 - i * 4, 16);
      state = step.state;
      moved += step.lines;
    }
    expect(moved).toBe(1);
    expect(state.leftover).toBe(4);
  });

  test('the leftover carries across moves that do move', () => {
    const first = dragScroll(startDrag(100), 84, 16); // 16 px up: one line
    expect(first.lines).toBe(1);
    expect(first.state.leftover).toBe(0);
    const second = dragScroll(first.state, 62, 16); // 22 px up: one line, 6 spare
    expect(second.lines).toBe(1);
    expect(second.state.leftover).toBe(6);
    const third = dragScroll(second.state, 52, 16); // 10 + 6 = one more line
    expect(third.lines).toBe(1);
    expect(third.state.leftover).toBe(0);
  });

  test('a fraction of a cell moves nothing but is not thrown away', () => {
    const nudge = dragScroll(startDrag(300), 290, 16); // 10 px up: nothing yet
    expect(nudge.lines).toBe(0);
    expect(nudge.state.leftover).toBe(10);
    const rest = dragScroll(nudge.state, 294, 16); // back down 4: 6 px of travel left
    expect(rest.lines).toBe(0);
    expect(rest.state.leftover).toBe(6);
  });

  test('a whole screen in one move is a whole screen of lines', () => {
    expect(dragScroll(startDrag(800), 200, 16).lines).toBe(37);
  });

  test('no cell height, no movement, and the drag is left untouched', () => {
    const state = startDrag(200);
    for (const cell of [0, -16, Number.NaN]) {
      const step = dragScroll(state, 100, cell);
      expect(step.lines).toBe(0);
      expect(step.state).toEqual(state);
    }
  });

  test('a drag that returns to where it started has moved nothing', () => {
    let state = startDrag(200);
    let moved = 0;
    for (const y of [220, 200, 220, 200]) {
      const step = dragScroll(state, y, 16);
      state = step.state;
      moved += step.lines;
    }
    expect(moved).toBe(0);
    expect(state.leftover).toBe(0);
  });

  test('a jitter is not counted twice', () => {
    // 300 → 290 is 10 px of travel; going back to 294 must leave 6, not 16.
    const first = dragScroll(startDrag(300), 290, 16);
    const back = dragScroll(first.state, 294, 16);
    expect(back.lines).toBe(0);
    expect(back.state).toEqual({ y: 294, leftover: 6 });
  });
});

describe('wheelDeltaFor', () => {
  test('a finger and a wheel count the same way, so nothing flips', () => {
    // Later output is positive for both: `dragScroll` says so, and a wheel
    // counts `deltaY > 0` as rolled down. One line is one cell of wheel.
    expect(wheelDeltaFor(1, 16)).toBe(16);
    expect(wheelDeltaFor(-1, 16)).toBe(-16);
    expect(wheelDeltaFor(3, 20)).toBe(60);
  });

  test('no measured cell means no wheel to send', () => {
    for (const cell of [0, -16, Number.NaN]) expect(wheelDeltaFor(1, cell)).toBe(0);
  });
});
