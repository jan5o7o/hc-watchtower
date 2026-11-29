// The header of the content column: the row above the *content*, not above the
// navigation.
//
// From `lg` up the rail is a full-height column with its own header row (brand,
// hide control), so this row starts at the rail's right edge — which is what makes
// the trail line up with the page it names. Below `lg` there is no rail, this row
// spans the window, and the burger at its left opens the drawer.
//
// The left edge is the one control the screen allows: below `lg` a burger that
// opens the navigation drawer; from `lg` up, only *while the rail is hidden*, the
// same burger brings it back, with the wordmark after it (the brand returns to the
// header exactly when the column that owns it is gone). With the rail shown, the
// header's left edge is the trail — nothing sits between the content and its own
// name. The right edge always holds the two facts true of the whole app: whether
// the event stream is up, and how to change the appearance. Pages keep their own
// headers below this one (title, counts, actions) because those differ per page.
import { Link } from '@tanstack/react-router';
import { Menu } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { TrailCrumb } from '../../lib/trail';
import type { InstanceTag } from '../../types';
import Breadcrumbs from '../Breadcrumbs';
import { InstanceBadge } from '../InstanceBadge';
import ThemePicker from '../ThemePicker';
import { Wordmark } from '../Wordmark';

export interface SiteHeaderProps {
  /** Where you are, from `lib/trail.ts`. Never empty — the last crumb is the page. */
  trail: TrailCrumb[];
  /** `up` = the event stream is open; the dot and word are the same claim. */
  streamState: 'up' | 'starting' | 'down';
  streamLabel: string;
  /**
   * Which gateway this is, when the process was told (`WATCHTOWER_INSTANCE`).
   * `null` on the fleet's own deployments, which draw no badge — see
   * `components/InstanceBadge.tsx` for why that is the whole point.
   */
  instance?: InstanceTag | null;
  /**
   * Which build, not which deployment: every instance of one release reports the
   * same `version`, so the commit is the only thing that tells two builds apart.
   */
  build?: { commit: string; releasedAt: string } | null;
  /** Wide screens: whether the static nav column is showing. */
  railOpen: boolean;
  onToggleRail: () => void;
  /** Below `lg`: open the navigation drawer. */
  onOpenNav: () => void;
}

export function SiteHeader({
  trail,
  streamState,
  streamLabel,
  instance,
  build,
  railOpen,
  onToggleRail,
  onOpenNav,
}: SiteHeaderProps) {
  // The horizontal padding is the content column's, not the window's: the trail
  // has to start on the same x as the page text below it (`px-4`/`sm:px-5`/
  // `lg:px-6` in `AppShell`), and the breadcrumb adds 4 px of its own.
  return (
    <header className="flex h-[var(--site-header-h)] shrink-0 items-center gap-1 border-b border-border bg-background px-3 sm:px-4 lg:px-5">
      {/* Phones and tablets: the navigation is the drawer, so this opens it.
          At the owner's request this is icon-sized with no padding and no fill on
          hover — smaller than the 36 px ghost every other icon button uses, which
          is a deliberate exception, not an oversight. */}
      <button
        type="button"
        onClick={onOpenNav}
        aria-label="Open navigation"
        aria-haspopup="dialog"
        title="sections, projects and machines"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center p-0 text-muted-foreground hover:text-foreground lg:hidden"
      >
        <Menu className="h-3.5 w-3.5" />
      </button>
      {/* Wide, and only while the rail is hidden: the same glyph brings the column
          back. While the rail is shown its own `workspace` row carries the hide
          control, so there is nothing to draw here. */}
      {!railOpen ? (
        <button
          type="button"
          onClick={onToggleRail}
          aria-label="Show navigation"
          aria-expanded={false}
          title="show the sidebar"
          className="hidden h-5 w-5 shrink-0 items-center justify-center p-0 text-muted-foreground hover:text-foreground lg:inline-flex"
        >
          <Menu className="h-3.5 w-3.5" />
        </button>
      ) : null}

      {/* The wordmark, between the control and the trail. Dropped on a phone: the
          420 px line belongs to where you are and what the stream is doing, and
          the drawer carries the mark when the navigation is open.

          A light: the lantern's window is the source, and what it throws is a
          wedge — everything above its hypotenuse is lit — and the letters inside
          the lit part are reversed, like a film negative (`index.css` →
          `.wordmark-shine`, `components/Wordmark.tsx`). It runs a single fade
          cycle when the shell mounts — i.e. once per login — and nothing after
          that.

          The three layers are ordered on purpose: the word (10), the light (20),
          the tower (30). The light is painted over the *page* — that is what
          reverses the letters, and it is why its fill has to be opaque — but
          never over the mark, which is what is doing the shining.

          The mark is nudged up 2.1 px from centre so its foot stands on the
          word's baseline (`index.css` has the arithmetic): centring a 16 px box
          in the 22.5 px line box left the tower hanging that far below the
          letters it stands with.

          Decorative only: the duplicated word is `aria-hidden` (the link already
          has its label), the light is `pointer-events-none` so the target is
          unchanged, and the whole thing is off under `prefers-reduced-motion`. */}
      <Link
        to="/projects"
        aria-label="watchtower — the projects index"
        className={cn(
          'relative hidden shrink-0 items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1 text-[15px] font-semibold tracking-tight text-foreground hover:bg-accent sm:inline-flex',
          // With the rail shown the brand lives in the rail, so it is not drawn
          // twice; `lg:hidden` also means the light does not burn here unseen.
          railOpen && 'lg:hidden',
        )}
      >
        <Wordmark light="run" />
      </Link>
      <span
        aria-hidden="true"
        className={cn('hidden h-4 w-px shrink-0 bg-border sm:block', railOpen && 'lg:hidden')}
      />

      <div className="min-w-0 flex-1">
        <Breadcrumbs items={trail} className="px-1 py-0" />
      </div>

      {/* Which gateway this is, first of the two app-wide facts: a worktree build
          must be tellable from the fleet's own deployment at a glance, on a page
          where the next tap might be a write. Nothing is drawn when the process
          named no instance. */}
      {instance ? <InstanceBadge instance={instance} /> : null}

      {build ? (
        <span
          data-build={build.commit}
          title={`build ${build.commit} · released ${build.releasedAt}`}
          className="shrink-0 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[0.625rem] text-muted-foreground"
        >
          {build.commit.slice(0, 7)}
        </span>
      ) : null}

      {/* The two app-wide facts. The label is dropped on a phone (the dot carries
          the state there and the title says the word), and it is the first thing
          to come back at `sm`. */}
      <div
        className="flex shrink-0 items-center gap-1.5 px-1.5 text-xs text-muted-foreground"
        title={streamLabel}
      >
        <span className={cn('dot shrink-0', `dot-${streamState}`)} aria-hidden="true" />
        <span className="hidden font-mono text-[0.6875rem] sm:inline">{streamLabel}</span>
        <span className="sr-only">event stream: {streamLabel}</span>
      </div>
      <ThemePicker />
    </header>
  );
}
