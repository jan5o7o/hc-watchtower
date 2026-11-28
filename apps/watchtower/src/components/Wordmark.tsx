// The wordmark: the tower, the word, and the light that reverses the word.
//
// One component because the header and the login screen draw the same logo, and
// the light is 130 × 30.5 px of measured geometry — the mark's foot on the
// baseline, the wedge's apex behind the tower, the reversed copy landing exactly
// on the real word. A second copy of those numbers in the login screen would be a
// second chance to get them wrong (this project has already shipped one mangled
// copy of the mark). The caller supplies the row's classes; the light needs
// `relative`, `items-center`, `gap-1.5`, `px-1.5`, `py-1`, `overflow-hidden` and
// the 15 px semibold tight typography to be true, so both callers use the same
// class string.
//
// The light itself is one shape with two ways to appear:
//
//   light="run"    the flourish, one fade cycle and then quiet — the same pass
//                  in the header, in the rail and in the drawer's header, because
//                  the app draws one logo. Nothing replays it but a fresh mount:
//                  it belongs to the mount, so a login is what plays it in the
//                  header and the rail, and `MobileNav` re-keys its copy every
//                  time the sidebar is shown (a remount is the only thing that
//                  re-runs a finished animation).
//   light="lit"    driven from outside by `lit` — the login screen's lamp, whose
//                  Morse is "Sign in." (`lib/morse.ts`, `hooks/useMorseLight`).
//
// Decorative in every case: the reversed word is `aria-hidden` (both callers have
// their own label), the light is `pointer-events-none`, and `prefers-reduced-motion`
// keeps it dark.
import WatchtowerMark from './WatchtowerMark';
import { cn } from '../lib/utils';

export type WordmarkLight = 'run' | 'lit';

export interface WordmarkProps {
  light?: WordmarkLight;
  /** `light="lit"`: is the lamp on this instant? */
  lit?: boolean;
}

export function Wordmark({ light = 'run', lit = false }: WordmarkProps) {
  return (
    <>
      <span
        aria-hidden="true"
        data-lit={light === 'lit' && lit ? '1' : undefined}
        className={cn(
          'wordmark-shine',
          light === 'run' && 'wordmark-shine-run',
        )}
      >
        {/* The mark's own 16 px, so the reversed copy lands on the real word. */}
        <span className="wordmark-shine-tower" />
        <span className="wordmark-shine-word">{'watchtower'}</span>
      </span>
      <WatchtowerMark className="relative z-30 h-4 w-4 -translate-y-[2.1px]" />
      <span className="relative z-10 inline-block">{'watchtower'}</span>
    </>
  );
}
