// Loading placeholders, shared by every route.
//
// A skeleton is not decoration: it is how a page says "not yet" without saying
// something false. Every read behind these pages has an *empty* state that is a
// claim about the world — "no eligible machine for this project right now", "no
// sessions in this project yet", "nothing has moved in five days", a board whose
// every lane says `empty` — and none of them may be made while the answer is
// still in flight. That is why the placeholder exists rather than a spinner: it
// fills the shape of the answer without asserting anything about it.
//
// Two rules, and both are geometry — a skeleton that is the wrong shape is a
// page that jumps:
//
//  * **A skeleton is the page's own shape.** The rows are the real rows' (the
//    36 px list row, an index row's two lines, a machine card's header and its
//    terminal rows, the board's five lanes, a details card), so nothing moves
//    when the data lands.
//  * **A skeleton sits in the margin the real thing sits in.** The board's lane
//    strip is the one that cost us: it is `-mx-1 … px-1`, so the lanes scroll
//    sideways *inside* the page's padding instead of widening the page. A
//    placeholder drawn without those classes made the project page wider than a
//    phone for the length of a read. The strip's classes are exported from here
//    and used by `ProjectBoard` too, so a change cannot reach one and not the
//    other — the same rule `TAB_BAR` follows for the tab rows.
import Skeleton from './ui/skeleton-loader';
import { TAB_BAR } from './TabBar';
import { cn } from '../lib/utils';

// ── shared geometry ───────────────────────────────────────────────────

/**
 * The board's five-lane strip: sideways scroll inside the page's padding, never
 * widening it. Shared with `ProjectBoard` — this is the pair of classes whose
 * absence put a phone's project page into horizontal overflow while the board
 * was being read.
 */
export const BOARD_LANES = 'mt-1.5 -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1';

/** One lane: as wide as its narrowest card, and as tall as its siblings. */
export const BOARD_LANE = 'flex min-w-[170px] flex-1 flex-col gap-1';

/** A lane's header row: the lane's name, then its count. */
export const BOARD_LANE_HEADER = 'flex items-center gap-1 px-0.5';

// ── the hairline list, in its two shapes ──────────────────────────────

/**
 * A hairline-ruled index: dot, name, one right-aligned value per row.
 *
 * The title and its value are two lines at a phone's width and one row from
 * `sm` up, matching the real rows (the machine/time meta moves under the title
 * rather than squeezing it), so the list does not jump when the data lands.
 */
export function ListSkeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div aria-busy="true" className="overflow-hidden rounded-lg border border-border bg-card" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          aria-hidden="true"
          className="flex min-h-11 items-center gap-2.5 border-b border-border/60 px-3 py-2.5 last:border-b-0"
          key={index}
        >
          <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center">
            <Skeleton className="h-3 min-w-0 flex-1" />
            <Skeleton className="h-2.5 w-10 shrink-0 sm:ml-auto" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * An index page's list — `projects` and `sessions` both.
 *
 * Always two lines, because that is the row there: the title and its right-hand
 * value on the first line, the pills and the machine on the second. One card
 * with hairlines between the rows, exactly like the list it stands in for, so
 * the row that arrives first does not push the ones below it down.
 */
export function IndexSkeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div aria-busy="true" className="overflow-hidden rounded-lg border border-border bg-card" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          aria-hidden="true"
          className="border-b border-border/60 px-3 py-2.5 last:border-b-0"
          key={index}
        >
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
            <Skeleton className="h-3 min-w-0 flex-1" />
            <Skeleton className="h-2.5 w-10 shrink-0" />
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-1.5 pl-[18px]">
            <Skeleton className="h-3.5 w-16 shrink-0 rounded-full" />
            <Skeleton className="h-2.5 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ── cards ─────────────────────────────────────────────────────────────

/**
 * One card: a header row, then either fact rows (label · value) or a form.
 *
 * The shape of every `DetailsCard` on a project's details tab and of a space
 * card on its workspaces tab, which is why it is one component rather than one
 * per page.
 */
export function CardSkeleton({ rows = 3, form = false }: { rows?: number; form?: boolean }) {
  return (
    <div aria-hidden="true" className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex min-h-9 items-center border-b border-border/60 px-3">
        <Skeleton className="h-2.5 w-20" />
      </div>
      {form ? (
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="h-9 w-full rounded-md" />
          <Skeleton className="mt-1 h-2.5 w-20" />
          <Skeleton className="h-9 w-full rounded-md" />
          <Skeleton className="mt-1 h-2.5 w-14" />
          <Skeleton className="h-9 w-32 rounded-md" />
        </div>
      ) : (
        Array.from({ length: rows }, (_, index) => (
          <div
            className="flex items-center gap-3 border-b border-border/60 px-3 py-2 last:border-b-0"
            key={index}
          >
            <Skeleton className="h-2.5 w-16 shrink-0" />
            <Skeleton className="h-2.5 min-w-0 flex-1" />
          </div>
        ))
      )}
    </div>
  );
}

/**
 * One space: a dot, the machine's name, the checkouts' actions, and the folder
 * on its own line — the shape of a real row on the workspaces tab.
 */
export function SpaceRowSkeletons({ rows = 1 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, index) => (
        <div aria-hidden="true" className="border-b border-border/60 px-3 py-2 last:border-b-0" key={index}>
          <div className="flex items-center gap-2">
            <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
            <Skeleton className="h-3 w-16 shrink-0" />
            <Skeleton className="ml-auto h-6 w-20 shrink-0" />
          </div>
          <Skeleton className="mt-1.5 h-2.5 w-48" />
        </div>
      ))}
    </>
  );
}

/** A card with its header row — `default space`, `related spaces`, `placement`. */
export function SpaceCardSkeleton({ rows = 1, form = false }: { rows?: number; form?: boolean }) {
  return (
    <div aria-hidden="true" className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex min-h-9 items-center border-b border-border/60 px-3">
        <Skeleton className="h-2.5 w-20" />
      </div>
      <SpaceRowSkeletons rows={rows} />
      {form ? (
        <div className="flex items-center gap-1.5 border-t border-border/60 p-3">
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 flex-1" />
          <Skeleton className="h-9 w-20" />
        </div>
      ) : null}
    </div>
  );
}

// ── the board ─────────────────────────────────────────────────────────

/** One lane's worth of cards: a title line and a footer line each. */
export function LaneCardsSkeleton({ cards = 2 }: { cards?: number }) {
  return (
    <>
      {Array.from({ length: cards }, (_, index) => (
        <div className="rounded-md border border-border bg-card px-2 py-2" key={index} aria-hidden="true">
          <Skeleton className="h-3 w-full" />
          <div className="mt-1.5 flex items-center gap-1.5">
            <Skeleton className="h-2.5 w-12" />
            <Skeleton className="h-2.5 w-8" />
          </div>
        </div>
      ))}
    </>
  );
}

/**
 * A board being read: its header row (`tasks`, the count, `new task`) and then
 * the five lanes, in the strip they really live in.
 *
 * No lane says `empty`. That sentence is a claim about the project, and the read
 * that would make it is the one still in flight; a placeholder lane holds the
 * width and says nothing.
 */
export function BoardSkeleton() {
  return (
    <div aria-hidden="true" className="min-w-0">
      <div className="flex items-center gap-2">
        <Skeleton className="h-2.5 w-10" />
        <Skeleton className="h-2.5 w-4" />
        <Skeleton className="ml-auto h-6 w-20" />
      </div>
      <div className={BOARD_LANES}>
        {[0, 1, 2, 3, 4].map((lane) => (
          <div className={BOARD_LANE} key={lane}>
            <div className={BOARD_LANE_HEADER}>
              <Skeleton className="h-2.5 w-14" />
              <Skeleton className="h-2.5 w-3" />
            </div>
            <LaneCardsSkeleton cards={lane < 2 ? 1 : 0} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The details tab: five cards in one column, at the column's real width.
 *
 * `max-w-2xl` is the page's (`ProjectDetails`), not a placeholder's guess — a
 * skeleton 100 px narrower than the page it stands in for moves every card when
 * the data lands.
 */
export function DetailsSkeleton() {
  return (
    <div aria-hidden="true" className="flex min-w-0 max-w-2xl flex-col gap-3">
      <CardSkeleton rows={6} />
      <CardSkeleton rows={1} form />
      <CardSkeleton rows={1} form />
      <CardSkeleton rows={1} form />
      <CardSkeleton rows={1} />
    </div>
  );
}

// ── other routes ──────────────────────────────────────────────────────

/**
 * The machines view: one card per machine, open (they open by default), with
 * its header row and a terminal or two underneath.
 *
 * The header is the real 36 px row the `Collapsible` draws, so the list does not
 * change height when the first machine arrives.
 */
export function MachineSkeletons({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-2" role="status">
      <span className="sr-only">reading the machines…</span>
      {/* One closed card per row: the machine list *is* closed cards, so a
          placeholder that drew terminals would promise rows the page does not
          open with (it did, when every card arrived open). */}
      {Array.from({ length: rows }, (_, index) => (
        <div aria-hidden="true" className="overflow-hidden rounded-lg border border-border bg-card" key={index}>
          <div className="flex min-h-9 items-center gap-2 px-3 py-2">
            <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
            <Skeleton className="h-2.5 w-2.5 shrink-0" />
            <Skeleton className="h-3 w-24" />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Skeleton className="h-2.5 w-16" />
              <Skeleton className="h-2.5 w-5" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The gateway's health card: one label over one value, two columns from `sm` up
 * — the grid the real `dl` draws.
 */
export function HealthSkeleton() {
  return (
    <div
      aria-busy="true"
      className="grid grid-cols-1 gap-y-2.5 sm:grid-cols-2 sm:gap-y-1.5"
      role="status"
    >
      <span className="sr-only">reading the gateway&apos;s health…</span>
      {Array.from({ length: 8 }, (_, index) => (
        <div aria-hidden="true" className="flex min-w-0 flex-col gap-1" key={index}>
          <Skeleton className="h-2.5 w-12" />
          <Skeleton className="h-2.5 w-32" />
        </div>
      ))}
    </div>
  );
}

// ── the project page ──────────────────────────────────────────────────

/**
 * The project page, laid out as itself while the first read is in flight.
 *
 * The tab is known from the URL before the data is, so the skeleton is the tab
 * the reader asked for: opening `/projects/<id>/workspaces` on a cold load used
 * to render the *projects index* and then flip to a different page.
 */
export function ProjectPageSkeleton({
  tab,
}: {
  tab: 'details' | 'board' | 'sessions' | 'workspaces' | 'custodian';
}) {
  return (
    <section aria-busy="true" className="min-w-0" role="status">
      <span className="sr-only">reading the project…</span>

      {/* name, repo, counts — the header the page opens with. No top margin,
          matching the real header: the shell's page padding is the page's top. */}
      <header className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1.5">
        <div aria-hidden="true" className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
            <Skeleton className="h-4 w-40" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Skeleton className="h-2.5 w-48" />
            <Skeleton className="h-2.5 w-20" />
          </div>
        </div>
        <Skeleton className="h-9 w-20 shrink-0" />
      </header>

      {/* the tab bar, in its final place, so the tabs do not move — the row
          itself is the real one's (`TAB_BAR`), so a change there cannot leave
          the skeleton a different height from the page it is standing in for */}
      <div aria-hidden="true" className={cn(TAB_BAR, 'mt-3')}>
        {['w-14', 'w-12', 'w-16', 'w-20', 'w-24'].map((width) => (
          <div className="min-h-9 px-2.5 py-2.5" key={width}>
            <Skeleton className={cn('h-2.5', width)} />
          </div>
        ))}
      </div>

      <div className="mt-3">
        {tab === 'workspaces' ? (
          // The three cards the tab is: the default space, the related ones with
          // the form that adds one, and what the policy allows. Placeholders in
          // the final places, so the page does not jump when the reads land.
          <div aria-hidden="true" className="flex min-w-0 max-w-2xl flex-col gap-3">
            <SpaceCardSkeleton rows={1} />
            <SpaceCardSkeleton rows={2} form />
            <SpaceCardSkeleton rows={1} />
          </div>
        ) : tab === 'board' ? (
          <BoardSkeleton />
        ) : tab === 'sessions' ? (
          <ListSkeleton label="reading this project's sessions…" rows={3} />
        ) : tab === 'custodian' ? (
          // The one tab whose body is itself a list read: the same three rows the
          // real tab shows while its log is in flight.
          <ListSkeleton label="reading what the custodian was asked…" rows={3} />
        ) : (
          <DetailsSkeleton />
        )}
      </div>
    </section>
  );
}
