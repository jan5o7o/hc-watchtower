// What a run cost, drawn where a record is read.
//
// One component for the two lists that answer "what happened here" — an archived
// card's run and a closed session's log — because it is one fact in one shape:
// the model, the tokens and the money, with the split under it because "7.3k
// tokens" alone cannot be checked against a bill.
//
// Two rules it exists to keep:
//   * **no record is drawn as nothing**, never as `0 tok · $0` — the gateway
//     writes null when a transcript had no usage (a shell, an old pi, a log that
//     was already gone), and "it was free" is a different fact from "nobody
//     measured it";
//   * **an estimate says so.** pi computes `cost` from a price list unless the
//     provider reported it, so the money carries `~` and the line under it spells
//     out which of the two this is. `measured` is in the hover, because a total
//     read an hour ago and one read at the end of the run are different claims.
import { usageBreakdown, usageCostLabel, usageDetail, usageModelLabel, tokenCount, type RunUsage } from '../lib/usage';
import { cn } from '../lib/utils';

export default function UsageFacts({
  usage,
  className,
}: {
  usage: RunUsage | null | undefined;
  className?: string;
}) {
  if (!usage) return null;
  const model = usageModelLabel(usage);
  const detail = usageDetail(usage) ?? undefined;

  return (
    /* `border-t` like every other section in a disclosure body: the facts are
       their own strip above the messages, not the first line of them. */
    <div className={cn('border-t border-border/60 px-3 py-2', className)} data-usage>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-[0.625rem]">
        {/* The three sit together, left-aligned. The model shrinks first — it is
            the longest field, and `max-w-full` + `truncate` means a very long id
            clips at the row's edge (full `provider/model` in the title) instead of
            pushing the cost out of the row. It is *not* `flex-1`: at 1280 that
            pinned the numbers to the far edge and left a 845 px gap between a run
            and what it cost. */}
        <span className="min-w-0 max-w-full truncate text-foreground" title={detail}>
          {model ?? 'no model recorded'}
        </span>
        <span className="shrink-0 text-muted-foreground">{tokenCount(usage.totalTokens)} tok</span>
        <span className="shrink-0 text-muted-foreground">{usageCostLabel(usage)}</span>
      </div>
      <p className="mt-0.5 break-words font-mono text-[0.625rem] text-muted-foreground">
        {usageBreakdown(usage)} ·{' '}
        {usage.estimated ? 'estimated from the price list' : 'cost as the provider reported it'}
      </p>
    </div>
  );
}
