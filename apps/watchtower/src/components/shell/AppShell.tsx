// The shell: a site-wide header, then a true two-column layout — nav column |
// content column.
//
// The header (`SiteHeader`) is the app's chrome and nothing else: the burger on
// the left, the trail for wherever you are, the stream state and the appearance
// trigger on the right. Below it every content page still owns its own main
// header (title, counts, actions), because those differ per page and belong to
// the page that scrolls with them.
//
// This component is left with the structure those headers are not: the 240 px
// nav column that owns all navigation and filtering, content that scrolls on its
// own, the phone drawer, the app-wide notice (the top of the content column, not
// a band above the whole row), and `fill` (a chat owning its whole panel).
import { useCallback, useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils';
import type { TrailCrumb } from '../../lib/trail';
import type { InstanceTag } from '../../types';
import { PanelLeftClose } from 'lucide-react';
import { MobileNav, type MobileNavProps } from './MobileNav';
import { Sidebar } from './Sidebar';
import { SiteHeader } from './SiteHeader';

export interface AppShellProps {
  /** Where you are, for the site-wide header's breadcrumb trail. */
  trail: TrailCrumb[];
  /** Whether the event stream is up — the header's one app-wide status. */
  streamState: 'up' | 'starting' | 'down';
  streamLabel: string;
  /** Which gateway this is (`WATCHTOWER_INSTANCE`); unset draws no badge. */
  instance?: InstanceTag | null;
  build?: { commit: string; releasedAt: string } | null;
  navOpen: boolean;
  onNavOpenChange: (open: boolean) => void;
  /** Everything the nav knows, minus what the shell owns: the drawer's open
   *  state and which groups are folded. */
  nav: Omit<MobileNavProps, 'open' | 'onOpenChange' | 'logoBurst' | 'groups' | 'onToggleGroup'>;
  /** Refresh and logout, rendered as the tail of the nav footer row in *both*
   *  placements — the wide rail from `lg` up and the drawer below it. Appearance
   *  and the stream state used to be here too; they are in the site-wide header
   *  now, at every width, which is why this is down to two controls. */
  utilities?: ReactNode;
  /**
   * App-wide notice, rendered at the top of the content column — the app's own
   * chrome, not page content, so it appears on every route (a chat included,
   * which owns its whole panel and passes `fill`).
   */
  notice?: ReactNode;
  /**
   * The view owns the whole panel: no page padding, no page scroll. A chat
   * scrolls its transcript inside itself, so the page must not scroll too.
   */
  fill?: boolean;
  children: ReactNode;
}

export function AppShell({
  trail,
  streamState,
  streamLabel,
  instance,
  build,
  navOpen,
  onNavOpenChange,
  nav,
  utilities,
  notice,
  fill,
  children,
}: AppShellProps) {
  // From `lg` up the navigation is a static rail, so the header's burger shows
  // and hides that column and gives its 240 px back to the content. Not persisted
  // on purpose — an in-memory default survives no reload, which also means the
  // prerendered shell and the first client render agree.
  const [railOpen, setRailOpen] = useState(true);
  const toggleRail = useCallback(() => setRailOpen((open) => !open), []);
  // The drawer's own logo is the one that answers the navigation being *shown* —
  // one pass, every time it opens (`components/Wordmark.tsx`, `light="run"`).
  // A count, not a boolean: the drawer's logo is keyed on it, and a key that
  // changes is what restarts a finished animation.
  const [navShows, setNavShows] = useState(0);
  const changeNavOpen = useCallback(
    (open: boolean) => {
      if (open && !navOpen) setNavShows((count) => count + 1);
      onNavOpenChange(open);
    },
    [navOpen, onNavOpenChange],
  );
  // Owned here rather than inside the sidebar so the rail and the drawer cannot
  // disagree — they render the same body, and a foldable crossing `lg` swaps one
  // for the other mid-session.
  const [groups, setGroups] = useState<{ projects: boolean }>({ projects: true });
  const toggleGroup = useCallback((id: 'projects') => {
    setGroups((current) => ({ ...current, [id]: !current[id] }));
  }, []);

  return (
    <>
      {/* The rail is the full height of the app — its own header row carries the
          brand — and the content column is what sits beside it: site header, then
          the page. That is what makes the trail line up with the content instead
          of with the window. Below `lg` the rail is gone and the header spans the
          whole width. */}
      <div className="flex h-dvh bg-background">
        <Sidebar
          {...nav}
          open={railOpen}
          groups={groups}
          onToggleGroup={toggleGroup}
          utilities={utilities}
          railToggle={
            <button
              type="button"
              onClick={toggleRail}
              aria-label="Hide navigation"
              aria-expanded
              title="hide the sidebar"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          }
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SiteHeader
            trail={trail}
            streamState={streamState}
            streamLabel={streamLabel}
            instance={instance}
            build={build}
            railOpen={railOpen}
            onToggleRail={toggleRail}
            onOpenNav={() => changeNavOpen(true)}
          />
          <main
            className={cn(
              'relative flex min-h-0 min-w-0 flex-1 flex-col',
              fill ? 'overflow-hidden' : 'overflow-y-auto',
            )}
          >
            {/* The notice is the first thing in the content column, under the
                site-wide header. On a chat (`fill`) it is the same — the chat's
                panel is wrapped in a `flex-1` so the notice sits above it rather
                than replacing it. */}
            {notice ? <div className="shrink-0">{notice}</div> : null}
            {fill ? (
              /* A view that owns its own panel is wrapped so the notice can sit
                 above it without the panel's `h-full` measuring the whole
                 column: a 100% height under a band is the band's height of
                 overflow, which the composer would pay for. */
              <div className="flex min-h-0 flex-1 flex-col">{children}</div>
            ) : (
              <div className="w-full px-4 py-4 sm:px-5 lg:px-6">{children}</div>
            )}
          </main>
        </div>
        <MobileNav
          open={navOpen}
          onOpenChange={changeNavOpen}
          logoBurst={navShows}
          {...nav}
          groups={groups}
          onToggleGroup={toggleGroup}
          // Below `lg` the same utilities render in the drawer's footer row as
          // the rail shows from `lg` up: `refresh · logout` on one line, one node
          // shared by both placements.
          utilities={utilities}
        />
      </div>
    </>
  );
}
