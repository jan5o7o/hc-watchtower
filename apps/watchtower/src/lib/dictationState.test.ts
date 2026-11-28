import { describe, expect, test } from 'bun:test';
import { RECORDING_REVEAL_MS, clipsPending, dictationPhase } from './dictationState';

const facts = (over: Partial<{ revealed: boolean; pending: number }> = {}) => ({
  revealed: false,
  pending: 0,
  ...over,
});

describe('the microphone does not claim to record until it has been open', () => {
  test('the gate is 800 ms', () => {
    expect(RECORDING_REVEAL_MS).toBe(800);
  });

  test('listening before the gate is still "starting"', () => {
    expect(dictationPhase('listening', facts())).toBe('starting');
  });

  test('listening past the gate is "recording"', () => {
    expect(dictationPhase('listening', facts({ revealed: true }))).toBe('recording');
  });

  test('opening the microphone is "starting", revealed or not', () => {
    expect(dictationPhase('starting', facts())).toBe('starting');
    expect(dictationPhase('starting', facts({ revealed: true }))).toBe('starting');
  });

  test('idle stays idle, whatever a stale gate says', () => {
    expect(dictationPhase('idle', facts())).toBe('idle');
    expect(dictationPhase('idle', facts({ revealed: true, pending: 2 }))).toBe('idle');
  });
});

describe('a phrase at the transcriber is shown as a load', () => {
  test('the in-flight clip counts, not just the queue', () => {
    // One phrase is the common case, and it used to leave `pending` at 0 while its
    // words were at the transcriber — the button and the status line both said
    // nothing was happening.
    expect(clipsPending(0, true)).toBe(1);
    expect(clipsPending(0, false)).toBe(0);
    expect(clipsPending(2, true)).toBe(3);
    expect(clipsPending(2, false)).toBe(2);
  });

  test('a nonsense count cannot say a clip is at the transcriber', () => {
    expect(clipsPending(-2, false)).toBe(0);
    expect(clipsPending(Number.NaN, false)).toBe(0);
    expect(clipsPending(1.7, false)).toBe(1);
  });

  test('pending says sending', () => {
    expect(dictationPhase('listening', facts({ revealed: true, pending: 1 }))).toBe('sending');
    expect(dictationPhase('listening', facts({ revealed: true, pending: 3 }))).toBe('sending');
  });

  test('a backend call outranks the reveal gate', () => {
    // Cannot happen in practice (the VAD cannot cut a phrase that fast), but the
    // rule must not depend on that: words in flight are the stronger fact.
    expect(dictationPhase('listening', facts({ pending: 1 }))).toBe('sending');
  });

  test('zero pending is not a load', () => {
    expect(dictationPhase('listening', facts({ revealed: true, pending: 0 }))).toBe('recording');
  });
});
