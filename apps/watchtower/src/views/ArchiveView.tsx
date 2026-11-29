// The archive: cards that have left the board.
//
// A card in `done` is still the unit of finished work — it is where a person
// reads what was done, what proved it and which session did it — so archiving is
// a flag on the card, never a delete. The store sweeps a day after the card moved
// into `done` (it owns the one clock, see `archiveStaleTasks`), and this page is
// the other side of that line: newest first, by project, with the one action
// that belongs here — put it back on the board.
//
// Restoring is a PATCH of one boolean, not a re-create: the brief, the done test
// and the session id were never removed, so a restored card returns to the lane
// it left, exactly as it was. The store counts the restore as a touch, which is
// what gives it a fresh day in `done` instead of archiving it again on the next
// sweep.
//
// The rows themselves live in `components/ArchiveList.tsx`: a project's board
// shows the same list, for its own cards, behind its `archived N` link. Only the
// frame — a title, a count, a refresh — is this page's.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '../components/shell/PageHeader';
import ArchiveList from '../components/ArchiveList';
import { archivedCardsOf } from '../lib/archive';
import { IndexSkeleton } from '../components/Skeletons';
import { useProjectsNav } from '../hooks/useProjects';
import { cn } from '../lib/utils';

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

export default function ArchiveView() {
  const projects = useProjectsNav();

  const archived = useQuery({
    // Its own key: this is a different read from the board (`['board', …]`) and
    // from the session annotation (`['tasks']`), and a restore has to refresh
    // all three — see `ArchiveList`'s `restore.onSuccess`.
    queryKey: ['tasks', 'archive'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/tasks?archived=1', {
        headers: { accept: 'application/json' },
        signal,
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorOf(body));
      return archivedCardsOf(body);
    },
    retry: false,
    refetchInterval: 30_000,
  });

  const projectName = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects.data ?? []) map.set(project.id, project.name);
    return map;
  }, [projects.data]);

  const rows = archived.data ?? [];

  return (
    <section className="min-w-0">
      <PageHeader
        title="Archive"
        // No count while the read is in flight: "0 archived" is a claim, and this
        // page has no skeleton that could stand in for a fact in a subtitle.
        subtitle={
          archived.isPending
            ? 'cards that left the board a day after done'
            : `${rows.length} ${rows.length === 1 ? 'card' : 'cards'} · done for more than a day · still here`
        }
        sameRow
      >
        <button
          type="button"
          onClick={() => void archived.refetch()}
          disabled={archived.isFetching}
          aria-label="refresh the archive"
          title="read the store again"
          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', archived.isFetching && 'animate-spin')} />
        </button>
      </PageHeader>

      {archived.isError ? (
        <div className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
          <p className="text-xs font-medium text-destructive">the archive could not be read</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {(archived.error as Error).message}
          </p>
        </div>
      ) : null}

      {archived.isPending ? <IndexSkeleton label="reading the archive…" rows={3} /> : null}

      {/* An empty archive is a claim, and it waits for the read: before the
          answer, the list above is a skeleton, not "nothing archived". */}
      {!archived.isPending && !archived.isError && rows.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
          <p className="text-sm">Nothing has been archived yet.</p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
            A card moves here by itself a day after it reaches done. It keeps its
            brief, its done test and its session, and restoring it puts it back on
            the project's board.
          </p>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <ArchiveList
          cards={rows}
          projectNames={projectName}
          note="Cards archive themselves a day after they reach done, in the store — this page only reads them, and a restore is the one write it makes."
        />
      ) : null}
    </section>
  );
}
