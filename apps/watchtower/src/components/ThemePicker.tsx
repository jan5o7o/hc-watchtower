// The appearance trigger: a palette glyph in the site header, and the popover it
// opens downwards.
//
// The buttons and the stored state live in `ThemeControls`; this file is only the
// trigger and where its panel hangs. It used to have two modes — a popover from
// the rail's footer and the shell's modal from the drawer — because a panel
// portalled out of the drawer was dismissed by the drawer's own outside-press
// logic, taking the panel with it. The site-wide header put the control outside
// the drawer at every width, so there is one mode again: a popover, always.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Palette } from 'lucide-react';
import OmarchyModal from './OmarchyModal';
import { ThemeGlyph, ThemeSections, useThemeSettings } from './ThemeControls';

// 288 fitted the old labels; the curated list has longer, clearer names
// ("Catppuccin Mocha", "PaperColor Light") and two columns have to hold them, so
// the panel is 320 — still inside the viewport at 420 (measured x = 92…412).
const PANEL_W = 320;

export default function ThemePicker() {
  // The easter egg lives here rather than in `ThemeSections`: tapping its label
  // closes the popover (as picking anything does), and a modal rendered inside a
  // panel that is closing would go with it.
  const [shelf, setShelf] = useState(false);
  const { current, label } = useThemeSettings();
  const [open, setOpen] = useState(false);

  // Where the open popover hangs. Measured from the trigger's rect on open and
  // rendered into a portal at `document.body` with `position: fixed`: the panel
  // has to outrank the side nav (the file drawer is `z-[70]`, the phone chat is
  // `z-30`), and a fixed position computed from a header that does not scroll
  // under it cannot go stale.
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - PANEL_W), window.innerWidth - PANEL_W - 8);
    setCoords({ top: r.bottom + 4, left });
  }, [open]);

  // Closing on an outside press: the trigger and the portal are two different
  // subtrees once the panel is portalled, so both are checked.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  // Escape closes the panel — a keyboard that can open it should be able to shut
  // it. Stepping the text size deliberately does *not* close it: the new size is
  // the preview, and a panel that shuts on every step makes two sizes impossible
  // to compare. Picking a palette does close it.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="relative shrink-0" ref={triggerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`theme: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Theme: ${label}`}
        className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {current ? <ThemeGlyph id={current} className="h-4 w-4" /> : <Palette className="h-4 w-4" strokeWidth={1.75} />}
      </button>

      {open && coords ? createPortal(
        <div
          ref={panelRef}
          style={{ ...coords, width: PANEL_W }}
          className="fixed z-[60] max-h-[70vh] touch-pan-y overscroll-contain overflow-y-auto rounded-lg border border-border bg-popover p-2 shadow-lg"
        >
          <ThemeSections
            onPick={() => setOpen(false)}
            onEasterEgg={() => {
              // Three taps on the label: close the picker, open the shelf. It has to
              // be the picker that renders the modal — the popover unmounts on the
              // tap that opens it.
              setOpen(false);
              setShelf(true);
            }}
          />
        </div>,
        document.body,
      ) : null}

      <OmarchyModal open={shelf} onClose={() => setShelf(false)} />
    </div>
  );
}
