// The picker's easter egg: three taps on the "theme" label open the Omarchy shelf.
//
// The counting is a pure function so the rule is testable and stated in one place:
// taps are kept as timestamps, a tap older than the window is forgotten, and the
// third one inside the window fires. Two taps, a pause, then one more is *not*
// three taps — the burst has to be deliberate, which is what keeps a stray double
// click on a 10 px heading from opening a modal nobody asked for.
export const EGG_TAPS = 3;
export const EGG_WINDOW_MS = 1500;

export interface TapResult {
  /** The taps still inside the window, oldest first. */
  taps: number[];
  /** This tap was the last one needed. */
  fired: boolean;
}

export function registerTap(taps: number[], now: number, windowMs = EGG_WINDOW_MS, need = EGG_TAPS): TapResult {
  const recent = [...taps.filter((at) => now - at < windowMs), now];
  if (recent.length >= need) return { taps: [], fired: true };
  return { taps: recent, fired: false };
}
