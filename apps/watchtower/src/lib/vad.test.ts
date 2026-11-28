// The segmentation rule: when text starts appearing and when it does not.
import { describe, expect, test } from 'bun:test';
import { VAD_DEFAULTS, VAD_IDLE, vadStep, type VadState } from './vad';

const C = VAD_DEFAULTS;
const QUIET = 0.002;
const LOUD = 0.08;

/** Feed (rms, at) samples and collect the events with their times. */
function run(samples: Array<[number, number]>, config = C): Array<{ at: number; event: string }> {
  let state: VadState = VAD_IDLE;
  const events: Array<{ at: number; event: string }> = [];
  for (const [rms, at] of samples) {
    const step = vadStep(state, { rms, at }, config);
    state = step.state;
    if (step.event !== 'none') events.push({ at, event: step.event });
  }
  return events;
}
const ticks = (from: number, to: number, step = 60, rms = LOUD): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (let at = from; at <= to; at += step) out.push([rms, at]);
  return out;
};

describe('the speech detector', () => {
  test('a quiet room never opens a phrase', () => {
    expect(run(ticks(0, 5000, 60, QUIET))).toEqual([]);
  });

  test('speech, then a pause > 380 ms, is one phrase', () => {
    const events = run([...ticks(0, 1200), ...ticks(1260, 2000, 60, QUIET)]);
    expect(events.map((e) => e.event)).toEqual(['open', 'cut']);
    // the cut lands once the pause has lasted long enough
    expect(events[1].at).toBeGreaterThanOrEqual(1200 + C.pauseMs);
  });

  test('a short blip is thrown away, not transcribed', () => {
    const events = run([...ticks(0, 200), ...ticks(260, 1400, 60, QUIET)]);
    expect(events.map((e) => e.event)).toEqual(['open', 'blip']);
  });

  test('the dip between syllables does not end the sentence', () => {
    // loud, 200 ms quiet (under the pause), loud again
    const events = run([...ticks(0, 1000), ...ticks(1060, 1260, 60, QUIET), ...ticks(1320, 2400), ...ticks(2460, 3200, 60, QUIET)]);
    expect(events.map((e) => e.event)).toEqual(['open', 'cut']);
    expect(events[1].at).toBeGreaterThan(2400);
  });

  test('a talker who never pauses still gets text every 15 s', () => {
    const events = run(ticks(0, 31_000, 100));
    const cuts = events.filter((e) => e.event === 'cut');
    expect(cuts.length).toBe(2);
    expect(cuts[0].at).toBeGreaterThanOrEqual(C.maxPhraseMs);
  });

  test('hysteresis: a level between the two thresholds keeps a phrase alive', () => {
    const middle = (C.openRms + C.keepRms) / 2;
    // opens loud, then holds at the middle level for 2 s: no cut
    const events = run([...ticks(0, 600), ...ticks(660, 2600, 60, middle)]);
    expect(events.map((e) => e.event)).toEqual(['open']);
    // …and the same level in a silent room does not open one
    expect(run(ticks(0, 3000, 60, middle))).toEqual([]);
  });
});
