// Caller-side focus for the vendored drawers.
//
// `src/components/ui/smoothui-drawer.tsx` is copied verbatim from smoothui.dev
// and its prop interface is closed — `children, className, description, footer,
// onOpenChange, open, side, title, trigger` — so neither `onOpenAutoFocus` nor
// `aria-modal` can be passed through to vaul. Measured with the model picker open
// at 1280x900:
//
//   [role=dialog]  aria-modal=null   tabindex="-1"   box 1280x508
//   22 focusable children   containsActive=false   activeElement=BODY
//   radix focus guards present: 2   body pointer-events: none   23 x aria-hidden=true
//
// The trap is armed and never entered: Radix marks everything behind the overlay
// inert, but nothing ever moves focus into the dialog, so the first Tab starts at
// the top of the document and walks the dimmed background chrome. This hook is
// the caller-side fix, and it is focus only — it deliberately does not touch the
// vendored node. The `aria-modal=null` gap is left recorded here rather than
// papered over from a caller, which cannot honestly claim modality on Radix's
// behalf.
//
// The children mount late: they sit inside an `AnimatePresence` + `motion.div`,
// so a single `requestAnimationFrame` can run before they exist. Retry across a
// few frames, and only stop once focus has actually landed inside the wrapper.
import { useEffect, useRef, type RefObject } from 'react';

/** The classic tabbable set — the same shape Radix's own focus scope looks for. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keep trying for up to this long. A frame count was wrong: the first open of a
 * lazily-loaded drawer waits on a network round trip before its children exist,
 * so 20 frames (~330 ms) expired and focus never landed at all. A deadline also
 * covers a slow frame or a heavy mount, and still stops on its own.
 */
const MAX_MS = 2000;

export function useDrawerFocus<T extends HTMLElement>(open: boolean): RefObject<T | null> {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const deadline = performance.now() + MAX_MS;

    const attempt = () => {
      const wrapper = ref.current;
      // Prefer a real control inside the caller's own wrapper. The `[role="dialog"]`
      // container is the fallback — vaul already gives it `tabindex="-1"` — so
      // focus lands inside the trap even when the body has nothing focusable yet.
      const target =
        wrapper?.querySelector<HTMLElement>(FOCUSABLE) ??
        wrapper?.closest<HTMLElement>('[role="dialog"]') ??
        null;
      if (target) {
        target.focus({ preventScroll: true });
        // A control can refuse focus (still hidden, inert, disabled mid-mount), so
        // success is decided by where focus actually is, not by the call.
        if (target === document.activeElement || target.contains(document.activeElement)) return;
      }
      if (performance.now() < deadline) frame = requestAnimationFrame(attempt);
    };

    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return ref;
}
