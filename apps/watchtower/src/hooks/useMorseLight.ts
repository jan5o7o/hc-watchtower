// The login screen's lamp: the watchtower's window flashing "Sign in." in Morse.
//
// Timers, not `@keyframes`: `lib/morse.ts` turns the message into an on/off
// schedule, and this walks it. A CSS animation with ~50 stops would be a wall of
// percentages nobody can read, compare against the table, or change without
// counting — and the schedule it replaces is already pure, tested data.
//
// The light repeats, one word gap between passes: a login page sits there until
// somebody signs in, and a beacon that fires once is a beacon nobody looks at.
// Under `prefers-reduced-motion` it never lights, like every other flourish here.
import { useEffect, useMemo, useState } from 'react';
import { morseSchedule } from '../lib/morse';

/** The dark pause between passes, in units — one word gap. */
const REPEAT_GAP_UNITS = 7;

/** Is the lamp lit right now? `unitMs` is the Morse dot, in milliseconds. */
export function useMorseLight(message: string, unitMs: number): boolean {
  const steps = useMemo(() => morseSchedule(message, unitMs), [message, unitMs]);
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!steps.length) return;
    if (typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setOn(false);
      return;
    }

    let cancelled = false;
    let handle: ReturnType<typeof setTimeout> | undefined;
    let index = 0;

    const step = () => {
      if (cancelled) return;
      if (index >= steps.length) {
        setOn(false);
        index = 0;
        handle = setTimeout(step, REPEAT_GAP_UNITS * unitMs);
        return;
      }
      const current = steps[index++];
      setOn(current.on);
      handle = setTimeout(step, current.ms);
    };
    step();

    return () => {
      cancelled = true;
      if (handle) clearTimeout(handle);
    };
  }, [steps, unitMs]);

  return on;
}
