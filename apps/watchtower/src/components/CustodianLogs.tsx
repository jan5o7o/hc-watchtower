// Custodian logs — every question this project has been asked, newest on top.
//
// It is a record, not a conversation: the custodian runs with `--no-session`, so
// nothing here was fed back into a later answer. That is why the rows are a list
// with no reply box — the place to ask is the panel above the tabs, and asking
// there is what appends here.
//
// Every row is closed until asked, newest first. Opening the newest one by
// default made the tab a wall of markdown whenever the answer was long, and the
// question is the thing a person is scanning for: a list of what was asked, one
// tap each, is what this tab is for. The answer the panel just got is already
// open there, so nothing that was read a second ago needs to be re-read here.
// Failures are kept and shown: a run that answered nothing is often the one that
// explains a card that did not move.
//
// A row can be removed, and that is the only write this tab makes: the log is a
// person's own record of their own questions, so a failed run nobody needs to
// read again, or a question asked against the wrong project, is theirs to drop.
// It is an explicit decision rather than a correction — the gateway appends and
// never rewrites an answer — so the bin sits inside the opened row (two taps,
// one of them only opening it), not on the collapsed line.
import { RefreshCw, Loader2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import Collapsible from './Collapsible';
import Markdown from './Markdown';
import { ListSkeleton } from './Skeletons';
import { formatAgo, useNow } from '../hooks/useFleet';
import { useCustodianLogs, useDeleteCustodianLog, type CustodianLogEntry } from '../hooks/useCustodianLogs';
import { presetLabel } from '../lib/custodian';
import { cn } from '../lib/utils';

const PILL = 'rounded-full border px-2 py-0.5 text-[0.625rem] font-medium';
const PILL_NEUTRAL = 'border-border bg-muted/40 text-muted-foreground';
const PILL_FAILED = 'border-destructive/40 text-destructive';

/**
 * The Q.
 *
 * It is the row, not a line above the answer: a collapsed log is a list of what
 * was asked, and repeating the question inside the opened row said it twice —
 * the label stays truncated to two lines and carries the whole text as a title,
 * so nothing is lost.
 */
function questionLabel(entry: CustodianLogEntry): string {
  return entry.question.replace(/\s+/g, ' ').trim();
}

function meta(entry: CustodianLogEntry, now: number): string {
  const parts = [`asked ${formatAgo(entry.asked_at, now)}`];
  if (entry.machine) parts.push(`on ${entry.machine}`);
  parts.push(entry.model ?? 'model not reported');
  if (entry.ms !== null) parts.push(`${(entry.ms / 1000).toFixed(1)}s`);
  return parts.join(' · ');
}

/**
 * The row's tail: the failed marker and when it was asked.
 *
 * One node in two places, because the row is one line on a wide screen and two
 * on a phone: below `sm` it is the second line under the question, and from `sm`
 * up it is the right slot. Two copies of the same sentence would be a second
 * thing to keep in step.
 */
function RowMeta({
  entry,
  now,
  className,
}: {
  entry: CustodianLogEntry;
  now: number;
  className?: string;
}) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2 text-[0.625rem] text-muted-foreground', className)}>
      {entry.answer === null ? <span className={cn(PILL, PILL_FAILED, 'shrink-0')}>failed</span> : null}
      <span className="shrink-0 font-mono tabular-nums">{formatAgo(entry.asked_at, now)}</span>
    </span>
  );
}

function Entry({ entry, now, projectId }: { entry: CustodianLogEntry; now: number; projectId: string }) {
  const remove = useDeleteCustodianLog(projectId);
  const [refusal, setRefusal] = useState<string | null>(null);

  return (
    <Collapsible
      // 44px rows, not 36: a question is two lines of prose, and the list's
      // hairlines were the only thing saying where one row stopped.
      rowClassName="min-h-11 px-3 py-2.5"
      label={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 text-sm line-clamp-2" title={questionLabel(entry)}>
              {questionLabel(entry)}
            </span>
            {/* The tag trails what it tags. Leading, it was the one thing that
                moved: `asked` and `state of play` are different widths, so the
                list's questions started at a different x on every row and a
                column of them did not line up. After the question, the pill is
                a footnote to the line it belongs to and the text is flush left
                on every row, which is what this tab is scanned for. */}
            <span className={cn(PILL, PILL_NEUTRAL, 'shrink-0')}>{presetLabel(entry.preset)}</span>
          </span>
          {/* The meta, on its own line where the row is narrow. */}
          <RowMeta className="sm:hidden" entry={entry} now={now} />
        </span>
      }
      trailing={
        /* The same meta in the right slot, from `sm` up — where there is room
           for the question and the meta on one line. */
        <RowMeta className="hidden shrink-0 sm:flex" entry={entry} now={now} />
      }
    >
      <div className="border-t border-border/60 px-2.5 pb-2.5 pt-2">
        {entry.answer !== null ? (
          <div className="text-sm">
            <Markdown>{entry.answer}</Markdown>
          </div>
        ) : (
          <p className="break-words text-xs text-destructive">{entry.error ?? 'no answer was recorded'}</p>
        )}
        {/* The facts and the one write, on one line: when it was asked, and the
            bin that takes this row off the log.

            The bin lives *inside* the opened row rather than on the collapsed
            one, and that is the confirmation step: a question is a record with no
            undo, so it costs two taps (open it, then remove it) and a mis-tap on
            the row only opens it. A refusal is the gateway's own words, under the
            bin that was pressed — a row that is still here always says why. */}
        <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
          <p className="min-w-0 break-words font-mono text-[0.625rem] text-muted-foreground">{meta(entry, now)}</p>
          <button
            type="button"
            title={refusal ?? 'remove this question and its answer from the log'}
            aria-label={`remove the question ${questionLabel(entry).slice(0, 60)}`}
            onClick={() => {
              setRefusal(null);
              remove.mutate(entry.id, {
                onError: (err) => setRefusal(err instanceof Error ? err.message : String(err)),
              });
            }}
            disabled={remove.isPending}
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
          >
            {remove.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </button>
        </div>
        {refusal ? <p className="mt-1 break-words text-xs text-destructive">{refusal}</p> : null}
      </div>
    </Collapsible>
  );
}

export default function CustodianLogs({ projectId }: { projectId: string }) {
  const logs = useCustodianLogs(projectId);
  const now = useNow(30_000);

  // Each read has an empty state that is a claim — "nothing has been asked yet"
  // may not be said while the list is still coming.
  if (logs.isPending) return <ListSkeleton label="reading what the custodian was asked…" rows={3} />;

  if (logs.isError) {
    return (
      <p className="text-xs text-destructive">
        could not read the custodian log — {logs.error instanceof Error ? logs.error.message : String(logs.error)}
      </p>
    );
  }

  const entries = logs.data ?? [];

  return (
    <section className="min-w-0">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-xs text-muted-foreground">
          {entries.length === 0 ? 'custodian logs' : `custodian logs · ${entries.length}`}
        </h3>
        <button
          type="button"
          onClick={() => void logs.refetch()}
          disabled={logs.isFetching}
          aria-label="re-read the custodian log"
          title="re-read the log"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw size={13} className={cn(logs.isFetching && 'animate-spin')} />
        </button>
      </div>

      {entries.length === 0 ? (
        // Not "no logs yet" as a shrug: the way in is one screen up, and that is
        // the only thing this state needs to say.
        <p className="mt-1 text-xs text-muted-foreground">
          nothing has been asked about this project yet — the custodian panel above the tabs asks, and every
          question lands here
        </p>
      ) : (
        <ul className="mt-1 overflow-hidden rounded-lg border border-border bg-card">
          {entries.map((entry) => (
            <li className="border-b border-border/60 last:border-b-0" key={entry.id}>
              <Entry entry={entry} now={now} projectId={projectId} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
