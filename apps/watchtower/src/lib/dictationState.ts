// What the microphone button is allowed to *say*, and when.
//
// Two facts used to be one instant: tapping the microphone put the red dot on
// screen in the same frame as the click, and the dot stayed on until the tap
// stopped it. That is a claim the app has not earned yet — `getUserMedia` may
// still be opening, and a tap that changes its mind inside half a second is not
// a recording — so the light is held back for `RECORDING_REVEAL_MS`, counted
// from the tap. Until then the button shows the same spinner it shows while the
// microphone is opening, because "starting" is exactly what is happening.
//
// The second fact is the backend: a phrase is cut on a pause and POSTed, and
// text arrives a second or so later. That wait is visible too — a spinner in the
// dot's slot — so a person who spoke and sees nothing yet knows the words are in
// flight rather than lost.
//
// Pure and tested because this is a rule about time, not a styling choice: an
// inverted gate here means the app claims to record when it is not.
import type { DictationState } from '../hooks/useDictation';

/** How long after the tap before the button may claim it is recording. */
export const RECORDING_REVEAL_MS = 800;

/**
 * `starting` — the microphone is opening, or the reveal gate has not passed yet:
 * a spinner, and no recording light.
 * `recording` — open, past the gate, nothing in flight: the microphone plus the
 * red dot.
 * `sending` — open with a phrase at the transcriber: the microphone plus a
 * spinner in the dot's slot.
 */
export type DictationPhase = 'idle' | 'starting' | 'recording' | 'sending';

export interface DictationFacts {
  /** True once `RECORDING_REVEAL_MS` has passed since the tap. */
  revealed: boolean;
  /** Clips not yet transcribed — `clipsPending` below. */
  pending: number;
}

/**
 * Clips not yet transcribed: the one at the transcriber plus any waiting behind
 * it. The queue alone is not the answer and used to be the bug — one phrase, the
 * common case, left the queue empty while its words were in flight, so the
 * button and the status line both said nothing was happening.
 */
export function clipsPending(queued: number, sending: boolean): number {
  const waiting = Number.isFinite(queued) ? Math.max(0, Math.floor(queued)) : 0;
  return waiting + (sending ? 1 : 0);
}

export function dictationPhase(state: DictationState, facts: DictationFacts): DictationPhase {
  if (state === 'idle') return 'idle';
  if (state === 'starting') return 'starting';
  // A clip at the transcriber is a fact whatever the gate says, and it is the
  // more useful one: it is the answer to "did my sentence go anywhere".
  if (facts.pending > 0) return 'sending';
  if (!facts.revealed) return 'starting';
  return 'recording';
}
