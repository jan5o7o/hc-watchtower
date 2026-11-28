// Below `lg` the same sidebar body slides in from the left.
//
// The drawer is the vendored smoothui one, mounted on first open and then kept
// mounted so its exit animation still plays — the chunk loads once, on the first
// time it is actually used. The vendored drawer cannot take `onOpenAutoFocus`,
// so `useDrawerFocus` moves focus onto the panel; without it the first Tab walks
// the bar behind the overlay.
import { lazy, Suspense, useEffect, useState } from 'react';
import { PanelLeftClose } from 'lucide-react';
import { useDrawerFocus } from '../../lib/useDrawerFocus';
import { Wordmark } from '../Wordmark';
import { SidebarBody, type SidebarBodyProps } from './Sidebar';

const Drawer = lazy(() => import('../ui/smoothui-drawer'));

export interface MobileNavProps extends SidebarBodyProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * How many times the sidebar has been shown. The logo at the top of this drawer
   * is keyed on it, so every open replays its two-cycle light — the one flourish
   * that belongs to showing the navigation (`components/Wordmark.tsx`).
   */
  logoBurst: number;
}

export function MobileNav({ open, onOpenChange, logoBurst, ...body }: MobileNavProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  const focusRef = useDrawerFocus<HTMLDivElement>(open);

  if (!mounted) return null;

  return (
    <Suspense fallback={null}>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        side="left"
        className="nav-drawer w-[280px] max-w-[85vw] border-r border-border bg-background p-0 [&>[class*=h-2][class*=rounded-full]]:hidden"
      >
        {/*
          The vendored drawer wraps `children` in `<div className="px-4">` that has
          no height — so `h-full` here resolved to *auto*, and the nav's footer
          floated up under the list (or off the bottom of the scroll) instead of
          sitting at the bottom of the drawer. `h-dvh` matches the drawer's own
          `height: 100dvh` (`.nav-drawer`), which works because this is its only
          child. `-mx-4` cancels that wrapper's padding: without it the drawer's
          nav is inset 16 px more per side than the rail's, which is what made the
          small screen feel roomier than the wide one.
        */}
        <div ref={focusRef} className="-mx-4 flex h-dvh flex-col">
          <div className="flex h-[53px] shrink-0 items-center gap-2 border-b border-border pl-2 pr-1">
            {/* The wordmark, in the header link's own box (`px-1.5 py-1` and the
                same typography): the light's geometry is measured px, so it has
                to be given the same row here or it lands somewhere else. The key
                is what restarts the single pass on every open. */}
            <div className="relative inline-flex items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1 text-[15px] font-semibold tracking-tight">
              <Wordmark key={logoBurst} light="run" />
            </div>
            <span className="min-w-0 flex-1" />
            {/* The rail's header carries the hide control; the drawer's carries
                the close that answers it, in the same place and the same 36 px
                ghost, so both headers are one component in two placements. */}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Close navigation"
              title="close the navigation"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>
          <SidebarBody {...body} className="pb-[max(0.75rem,env(safe-area-inset-bottom))]" />
        </div>
      </Drawer>
    </Suspense>
  );
}
