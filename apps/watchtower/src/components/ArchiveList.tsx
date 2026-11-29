// The archive's rows: finished cards that have left a board.
//
// One row shape in two places — the global `/archive` page and the board it
// belongs to (the `archived` label beside `tasks`) — because they are
// the same list read from two directions. A card in `done` leaves the board a
// day after it got there, on the store's own clock (`archiveStaleTasks`), and a
// person who does not want to wait archives it from the card itself. Either way
// it is a flag, never a delete: the brief, the done test and the session id are
// still there, so restoring it returns the card to the lane it left.
//
// A row is a disclosure, not a link: what a person wants from finished work is
// "what did the run say", the same question the sessions tab answers for a
// closed session — so the row opens its last messages where it sits
// (`SessionLog`) instead of leaving the list for its chat. On the global page a
// row carries the control that opens its project's board (`KanbanSquare`);
// inside a project's own archive it does not, because that list is the board's
// other side and the swap back is the board's own `tasks` label — a second door
// per row would be the same job drawn N times.
//
// The read is the caller's: this page is one of two views of one answer, and
// only the caller knows what to say while it is pending ("0 archived" is a
// claim, and a claim has to wait for the read).
//
// A list longer than a page is cut here, in the one component both surfaces
// draw (`archivePageOf`, 30 rows), rather than in either caller: the global page
// and a project's own archive are the same rows, so they page the same way and
// a restore on one cannot leave the other describing a different page.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useNavigate } from '@tanstack/react-router';
import { ArchiveRestore, ChevronLeft, ChevronRight, KanbanSquare, Loader2 } from 'lucide-react';
import Collapsible from './Collapsible';
import SessionLog from './SessionLog';
import UsageFacts from './UsageFacts';
import { useSessions } from '../hooks/useSessions';
import { sinceText } from '../lib/board';
import { SPRING_DEFAULT } from '../lib/animation';
import { archivePageOf, archivedListWithout, type ArchivedCard, type ArchivePage } from '../lib/archive';
import { cn } from '../lib/utils';

const PILL = 'rounded-full px-2 py-0.5 text-[0.625rem] font-medium';

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function errorOf(body: unknown): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const detail = typeof record.detail === 'string' ? record.detail : null;
    const error = typeof record.error === 'string' ? record.error : null;
    if (detail || error) return detail ?? error ?? 'request failed';
  }
  return 'request failed';
}

export interface ArchiveListProps {
  cards: ArchivedCard[];
  /**
   * `id → name`, for the rows that have to say which project they belong to.
   * The global page draws it; a project's own archive is all one project.
   */
  projectNames?: Map<string, string>;
  /**
   * Whether a row names its project and navigates there. Off inside a project's
   * board, where the project is the page already — and where the way back to the
   * lanes is the board's own `tasks` label, not a control on every row.
   */
  showProject?: boolean;
  /** What this list is, in its own words. Drawn under the rows, never instead. */
  note?: string;
}

export default function ArchiveList({ cards, projectNames, showProject = true, note }: ArchiveListProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const reduceMotion = useReducedMotion();
  const [error, setError] = useState<string | null>(null);
  /**
   * Which page of the list is on screen, 0-based.
   *
   * Local state, like the board's `tasks`/`archived` swap: a page is a view of
   * this answer, not a place to link to. It is clamped where it is read
   * (`archivePageOf`), so a restore that shortens the list cannot strand a
   * person on an empty page; the state itself only has to move when a control
   * is tapped.
   */
  const [page, setPage] = useState(0);
  /**
   * Which rows are open, by card id.
   *
   * The disclosure is still each row's own (`Collapsible` in controlled mode),
   * but the *open* one has to look different from below — a highlighted edge and
   * a heavier title — and that is drawn outside the body it reveals: the title
   * is in the row, the log is under it. So the state lives here, one set for
   * the list, and two rows may be open at once because reading one run does not
   * close another.
   */
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const setRowOpen = (id: string, open: boolean) =>
    setOpenIds((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  const restore = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ archived: false }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      // The answer is the card itself. A 200 that still says archived is not a
      // restore, and believing it would make the row vanish from the list while
      // the board still has nothing — so check the fact, not the status.
      const row = body as { archivedAt?: unknown } | null;
      if (row && row.archivedAt !== null && row.archivedAt !== undefined) {
        throw new Error('the store answered 200 but the card is still archived');
      }
      return id;
    },
    // The row leaves every archive list before the PATCH answers — the two
    // surfaces (`/archive` and a project's board) read the same prefix, and a
    // restore is a fact about the card, not about the list that asked. The
    // snapshot is what a refusal is put back from, in the same animated way the
    // row left.
    onMutate: async (id: string) => {
      const archiveKey = ['tasks', 'archive'] as const;
      await queryClient.cancelQueries({ queryKey: archiveKey });
      const previousArchive = queryClient.getQueriesData<ArchivedCard[]>({ queryKey: archiveKey });
      queryClient.setQueriesData<ArchivedCard[]>({ queryKey: archiveKey }, (rows) =>
        rows ? archivedListWithout(rows, id) : rows,
      );
      setError(null);
      return { previousArchive };
    },
    onError: (err, _id, context) => {
      for (const [key, data] of context?.previousArchive ?? []) {
        if (data !== undefined) queryClient.setQueryData(key, data);
      }
      setError(err instanceof Error ? err.message : String(err));
    },
    onSettled: () => {
      // The board prefix (`['board', …]`), the archive lists (`['tasks', …]`) and
      // the session-row annotation (`['tasks']`) all read this card. A restore is
      // the one write that changes all three at once.
      void queryClient.invalidateQueries({ queryKey: ['board'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });

  const now = Date.now();
  const paged = archivePageOf(cards, page);

  return (
    <div className="min-w-0">
      {error ? (
        <div className="mb-2 flex items-center gap-2 rounded-md border border-destructive/40 px-2 py-1">
          <p className="min-w-0 flex-1 break-words text-xs text-destructive">{error}</p>
        </div>
      ) : null}

      {cards.length > 0 ? (
        <ul
          // A page is a different set of rows, not rows disappearing one by one:
          // remounting keeps the old page from animating out thirty times while
          // the new one arrives (and `initial={false}` keeps the first paint
          // still, because the page did not change by itself).
          key={paged.page}
          data-page={paged.page + 1}
          className="overflow-hidden rounded-lg border border-border bg-card"
        >
          {/* A row is always one row: restoring takes it out of the list with the
              same shrink-and-fade an archived card leaves a lane with, and a card
              archived while this list is open grows in where the store will put
              it. No enter animation on first mount — the page did not change. */}
          <AnimatePresence initial={false}>
          {paged.rows.map((card) => {
            const name = projectNames?.get(card.projectId) ?? 'project';
            const open = openIds.has(card.id);
            // The global page leaves for the project it names. A project's own
            // archive has no row control: the board's `tasks` label is the swap.
            const openBoard = showProject
              ? () =>
                  navigate({
                    to: '/projects/$projectId/board',
                    params: { projectId: card.projectId },
                  })
              : undefined;

            return (
              <motion.li
                key={card.id}
                layout={reduceMotion ? false : 'position'}
                initial={reduceMotion ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={
                  reduceMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, scale: 0.97, transition: { duration: 0.16 } }
                }
                transition={SPRING_DEFAULT}
                className="overflow-hidden border-b border-border/60 last:border-b-0"
                data-archived={card.id}
              >
                <Collapsible
                  open={open}
                  onOpenChange={(next) => setRowOpen(card.id, next)}
                  // The row a person opened says so from the row itself: the
                  // edge turns brand (the app's one loud colour, the same one a
                  // new card pulses) and the title gains weight, so the
                  // disclosure is legible while the log below is being read.
                  // The left border is always reserved, transparent while the
                  // row is shut, so opening it does not shift the text by 2px.
                  rowClassName={cn(
                    'min-h-11 border-l-2 border-l-transparent px-3 py-2',
                    open && 'border-l-brand bg-accent/40',
                  )}
                  label={
                    <>
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span className={cn('min-w-0 truncate text-sm', open && 'font-semibold')}>
                          {card.title}
                        </span>
                        <span className={`shrink-0 border border-border text-muted-foreground ${PILL}`}>
                          done
                        </span>
                      </span>
                      <span className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
                        {showProject ? (
                          <span className="min-w-0 truncate font-mono text-[0.625rem] text-muted-foreground">
                            {name}
                          </span>
                        ) : null}
                        <span className="whitespace-nowrap font-mono text-[0.625rem] text-muted-foreground">
                          archived {sinceText(card.archivedAt, now)} ago
                        </span>
                      </span>
                    </>
                  }
                  trailing={
                    <span className="flex shrink-0 items-center">
                      {openBoard ? (
                        <button
                          type="button"
                          title={showProject ? `open ${name}'s board` : 'back to the board'}
                          aria-label={showProject ? `open ${name}'s board` : 'back to the board'}
                          onClick={(event) => {
                            // The row's own disclosure is the thing a tap
                            // anywhere else opens; this is a second answer, so
                            // it must not also toggle the session log.
                            event.stopPropagation();
                            openBoard();
                          }}
                          className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <KanbanSquare aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setError(null);
                          restore.mutate(card.id);
                        }}
                        disabled={restore.isPending && restore.variables === card.id}
                        aria-label={`restore "${card.title}" to the board`}
                        title="put this card back on the board"
                        className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                      >
                        {restore.isPending && restore.variables === card.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </span>
                  }
                >
                  <ArchivedSession sessionId={card.sessionId} usage={card.usage} />
                </Collapsible>
              </motion.li>
            );
          })}
          </AnimatePresence>
        </ul>
      ) : null}

      {/* The pager is drawn only when there is more than one page: on a short
          archive it would be a control that does nothing, and the list already
          says how long it is in its caller's own words. It sits under the rows
          and above the note, so the note still speaks for the whole list rather
          than for a page. */}
      {paged.pages > 1 ? <ArchivePager page={paged} onChange={setPage} /> : null}

      {note ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/**
 * One row of paging: where this page sits, and the two ways off it.
 *
 * Next is older work and previous is newer, because the list is newest first —
 * the titles say so, since a bare chevron in an archive is the one control
 * where "forward" could mean either end.
 */
function ArchivePager({ page, onChange }: { page: ArchivePage; onChange: (page: number) => void }) {
  const first = page.page === 0;
  const last = page.page >= page.pages - 1;
  return (
    <nav aria-label="archive pages" className="mt-2 flex flex-wrap items-center gap-2 px-0.5">
      <p className="whitespace-nowrap font-mono text-[0.625rem] text-muted-foreground">
        {page.from}–{page.to} of {page.total}
      </p>
      <p className="whitespace-nowrap font-mono text-[0.625rem] text-muted-foreground/70">
        page {page.page + 1}/{page.pages}
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => onChange(page.page - 1)}
          disabled={first}
          aria-label="previous page of archived cards (newer work)"
          title={first ? 'this is the newest page' : 'previous page — newer work'}
          data-action="archive-page-prev"
          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChange(page.page + 1)}
          disabled={last}
          aria-label="next page of archived cards (older work)"
          title={last ? 'this is the oldest page' : 'next page — older work'}
          data-action="archive-page-next"
          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
    </nav>
  );
}

/**
 * What the run that worked this card left behind.
 *
 * The card's `sessionId` is the store's pointer; the session row (its kind, its
 * title, whether this gateway tracks it at all) is this process's. A card can
 * point at a run another instance started — one host can run more than one gateway
 * on one store — and that is the one case where the honest answer is "not here"
 * rather than an empty transcript: the file lives on the machine and in the
 * other instance's table, and this one cannot address it.
 *
 * It is mounted only while the row is open, and the transcript is read once
 * (`SessionLog`'s own rule for a closed session): an archived card's run is
 * settled, so polling a machine for it would be a remote read every few seconds
 * for an answer that cannot change.
 */
function ArchivedSession({ sessionId, usage }: { sessionId: string | null; usage: ArchivedCard['usage'] }) {
  if (!sessionId) {
    return (
      <p className="border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
        no session — this card was never started, so there is no run to read
      </p>
    );
  }
  return <ArchivedSessionRead sessionId={sessionId} usage={usage} />;
}

function ArchivedSessionRead({
  sessionId,
  usage,
}: {
  sessionId: string;
  usage: ArchivedCard['usage'];
}) {
  // Read once, when a row is asked: the archive page did not need the session
  // list until someone opened one, and a settled run's row does not move.
  const sessions = useSessions({ refetchInterval: false });
  const session = sessions.data?.find((row) => row.id === sessionId) ?? null;

  if (sessions.isPending) {
    return (
      <p className="flex items-center gap-2 border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" />
        reading the session…
      </p>
    );
  }

  if (sessions.isError) {
    return (
      <p className="border-t border-border/60 px-3 py-2.5 text-xs text-destructive">
        could not read the session list —{' '}
        {sessions.error instanceof Error ? sessions.error.message : 'no answer'}
      </p>
    );
  }

  if (!session) {
    return (
      <>
        {/* The card's own record is still worth showing when this gateway does
            not track the run: the cost was recorded while the card was on a
            board, and it outlives the session row that produced it. */}
        <UsageFacts usage={usage} />
        <p className="border-t border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
          the run that worked this card is not tracked on this gateway — its log
          lives with the instance that started it
        </p>
      </>
    );
  }

  const title = session.title || session.agent_name || 'untitled session';
  return (
    <div>
      <p className="min-w-0 truncate px-3 pb-1 pt-2 font-mono text-[0.625rem] text-muted-foreground">
        {title} · {session.kind === 'terminal' ? 'terminal' : 'pi'} · {session.state}
      </p>
      {/* The card's record first: it is the copy that belongs to the finished
          work. The session row's is the fallback for a card the store recorded
          nothing on (an older card, another instance's run). */}
      <SessionLog
        sessionId={session.id}
        kind={session.kind ?? null}
        usage={usage ?? session.usage ?? null}
      />
    </div>
  );
}
