// Three taps on the picker's "theme" label open the Omarchy shelf.
//
// The rule is `registerTap` in `lib/easterEgg.ts` (pure and tested); this only
// holds the timestamps between renders and calls back when the burst completes.
// A ref, not state: tapping must not re-render the picker, which is a list of
// twenty buttons.
import { useCallback, useRef } from 'react';
import { registerTap } from '../lib/easterEgg';

export function useEggTaps(onFire?: () => void): { tap: () => void } {
  const tapsRef = useRef<number[]>([]);
  const tap = useCallback(() => {
    const result = registerTap(tapsRef.current, Date.now());
    tapsRef.current = result.taps;
    if (result.fired) onFire?.();
  }, [onFire]);
  return { tap };
}
