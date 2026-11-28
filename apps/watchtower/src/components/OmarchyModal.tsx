// The easter egg: Omarchy's own themes, behind three taps on the picker's label.
//
// Hand-rolled on purpose. The vendored drawer cannot be used for this (see
// the vendored drawer: its content column has no height, it never takes focus, and its
// exit animation holds the overlay), and the task sheet's shape is the one that
// works: a `fixed` panel laid out as a column with a fixed header and footer and
// one scroll area between them, `aria-modal` honest because the node is ours,
// Escape and the backdrop close it, body scroll locked while it is open.
//
// Picking a card *applies* the palette — the themes are Base24-shaped, so they go
// through `applyScheme` like any listed scheme, and the usual mark-contrast rule
// applies. The shelf is not the menu: `lib/omarchy.ts` is a separate record, so
// the picker's ten-and-ten stays ten-and-ten.
import { useEffect, useRef } from 'react';
import { Palette, X } from 'lucide-react';
import { OMARCHY } from '../lib/omarchy';
import { applyScheme } from '../lib/themes';
import { cn } from '../lib/utils';

/** The accents a card shows, in Base24's order. */
const SWATCHES = ['base08', 'base09', 'base0A', 'base0B', 'base0C', 'base0D', 'base0E'];

export interface OmarchyModalProps {
  open: boolean;
  onClose: () => void;
}

export default function OmarchyModal({ open, onClose }: OmarchyModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;

  const themes = Object.entries(OMARCHY);
  const dark = themes.filter(([, scheme]) => scheme.mode !== 'light');
  const light = themes.filter(([, scheme]) => scheme.mode === 'light');

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-background/70 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => {
        // The backdrop is the target, not the panel: a drag that starts inside the
        // panel and ends on the backdrop must not close it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="omarchy themes"
        className="fade-in flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-lg border border-border bg-popover outline-none sm:max-h-[86dvh] sm:rounded-lg"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-beam/15 text-mark">
            <Palette className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">omarchy themes</div>
            <div className="truncate text-[0.625rem] text-muted-foreground">
              {themes.length} palettes · pick one to skin watchtower with it
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="close"
            title="close"
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
          {[
            ['dark', dark],
            ['light', light],
          ].map(([label, group]) => (
            <section key={label as string} className="mb-3 last:mb-0">
              <p className="px-2 pb-1 text-[0.625rem] text-muted-foreground">{label as string}</p>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {(group as Array<[string, { label: string; p: Record<string, string> }]>).map(([id, scheme]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      applyScheme(id);
                      onClose();
                    }}
                    title={`${scheme.label} — ${scheme.p.base00}`}
                    className={cn(
                      'flex flex-col gap-1.5 rounded-lg border border-border/60 p-2 text-left transition-colors',
                      'hover:border-border hover:bg-accent/60',
                    )}
                    style={{ background: scheme.p.base00, color: scheme.p.base05 }}
                  >
                    <span className="flex items-baseline gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">{scheme.label}</span>
                      <span className="shrink-0 font-mono text-[0.625rem] opacity-60">{scheme.p.base00}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      {SWATCHES.map((slot) => (
                        <span
                          key={slot}
                          className="h-2.5 flex-1 rounded-sm"
                          style={{ background: scheme.p[slot] }}
                        />
                      ))}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-2 text-[0.625rem] text-muted-foreground">
          <span>palettes from omarchy&apos;s own themes</span>
          <a
            href="https://omarchy.org/themes/"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            omarchy.org/themes
          </a>
          <span className="ml-auto">you found this by tapping &quot;theme&quot; three times</span>
        </footer>
      </div>
    </div>
  );
}
