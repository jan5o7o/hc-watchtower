// The one control that removes a failed session, in both lists that show one.
//
// A failed row is the only kind of session with nothing to keep: its create never
// finished, so there is no transcript to read back and no process to resume. It
// used to be removable only by *closing* it, which turned it into a closed record
// — a claim that it ran and was stopped — and left a row in the list forever
// (`reconcile` deliberately never rewrites a failed row).
//
// One tap and no dialog, because there is nothing to lose here; the gateway's
// rule is the gate (only a failed row, only once its terminal is over), and a
// refusal comes back as a sentence the caller shows. It is `Trash2` — the board's
// archive-adjacent ghost is `Archive`, and a bin says "gone" where a bin-with-a-
// restore would not be true.
import { useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { useDeleteSession } from '../hooks/useSessions';
import { cn } from '../lib/utils';

export default function DeleteSessionButton({
  sessionId,
  name,
  onRefused,
  className,
}: {
  sessionId: string;
  /** The row's title, for the accessible name — "remove" alone names a control,
   *  not which of five identical rows it belongs to. */
  name: string;
  onRefused?: (message: string) => void;
  className?: string;
}) {
  const remove = useDeleteSession();
  // The refusal also lands in the button's own `title` while it is the reason
  // the row is still there: a caller that shows a red line elsewhere should not
  // be the only place the words exist, and a hover says it without a trip.
  const [refusal, setRefusal] = useState<string | null>(null);

  return (
    <button
      type="button"
      title={refusal ?? `remove this failed session from the list — it has no transcript to keep`}
      aria-label={`remove ${name}`}
      onClick={(event) => {
        // The row it sits in opens the chat on a tap; removing it is a different
        // answer, so it must not also navigate.
        event.stopPropagation();
        setRefusal(null);
        remove.mutate(sessionId, {
          onSuccess: (result) => {
            if (result.ok) return;
            const message = result.error ?? 'the row was not removed';
            setRefusal(message);
            onRefused?.(message);
          },
          onError: (err) => {
            const message = err instanceof Error ? err.message : String(err);
            setRefusal(message);
            onRefused?.(message);
          },
        });
      }}
      disabled={remove.isPending}
      className={cn(
        'inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground',
        'hover:bg-destructive/10 hover:text-destructive disabled:opacity-50',
        className,
      )}
    >
      {remove.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
    </button>
  );
}
