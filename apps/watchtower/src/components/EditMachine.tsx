// Edit a registered machine's registry row — the two facts a typo used to
// freeze until someone opened `machines.json` and restarted.
//
// The ssh target is this gateway's own path to the machine (the file drawer,
// transcripts, the model list — not how hc reaches it). The board machine id is
// what projects and cards point at. Both are prefilled with what the registry
// holds, and both may be cleared: an empty target is "reached through the core
// only", an empty board id is "no project can be placed here".
//
// The page writes the file through `PATCH /api/machines/:id` and then reloads the
// fleet, so what is drawn after the edit is the row the gateway now reads — not
// an optimistic guess this component made.
import { useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useState } from 'react';

interface Answer {
  ok?: boolean;
  error?: string;
  detail?: string;
  machine?: { id?: string };
}

const FIELD =
  'min-h-8 min-w-0 rounded-md border border-border bg-background px-2 text-[0.6875rem] text-foreground';
const CAPTION = 'font-mono text-[0.625rem] text-muted-foreground';

export default function EditMachine({
  id,
  target,
  storeId,
  open,
  onOpenChange,
}: {
  id: string;
  target: string | null;
  storeId: string | null;
  /** Controlled: the settings section's button opens the form it owns. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [sshTarget, setSshTarget] = useState(target ?? '');
  const [boardId, setBoardId] = useState(storeId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/machines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          // Empty means clearing it, which both fields allow and the API stores
          // as null. A whitespace-only field is the same gesture.
          target: sshTarget.trim() || null,
          storeId: boardId.trim() || null,
        }),
      });
      // Read the body as text and parse inside a guard: a write behind a down
      // proxy answers with an HTML page, and `res.json()` on that throws a
      // parser message that tells nobody anything.
      const text = await res.text();
      let body: Answer | null = null;
      try {
        body = JSON.parse(text) as Answer;
      } catch {
        body = null;
      }
      if (!body) {
        setError(
          `the gateway answered ${res.status} with ${
            text.trimStart().startsWith('<') ? 'an HTML page' : 'no JSON'
          } — is the gateway up?`,
        );
        return;
      }
      if (!res.ok || !body.ok) {
        setError(body.detail ?? body.error ?? `the edit failed (${res.status})`);
        return;
      }
      // One invalidate for both readers of the fleet: `['machines']` is what the
      // project pages read, and `['machines','live']` (this page) is under it.
      await client.invalidateQueries({ queryKey: ['machines'] });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        className="mt-1.5 inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
        data-action="edit-machine"
        onClick={() => onOpenChange(true)}
        type="button"
      >
        <Pencil aria-hidden="true" size={11} />
        edit
      </button>
    );
  }

  return (
    <form
      className="mt-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-1.5 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-0.5">
          <span className={CAPTION}>ssh target</span>
          <input
            autoFocus
            className={`${FIELD} font-mono`}
            onChange={(event) => setSshTarget(event.target.value)}
            placeholder="none — reached through the core"
            title="the ssh path this gateway uses for the file drawer, transcripts and the model list — it must work without a password prompt (docs/machine-access.md)"
            value={sshTarget}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-0.5">
          <span className={CAPTION}>board machine id</span>
          <input
            className={`${FIELD} font-mono`}
            onChange={(event) => setBoardId(event.target.value)}
            placeholder="none — the board will not know it"
            title="the id projects and cards use to place work on this machine; it must name a machine the board already has"
            value={boardId}
          />
        </label>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          className="inline-flex min-h-8 items-center rounded-md border border-border px-2 text-[0.6875rem] hover:bg-accent disabled:opacity-50"
          data-action="edit-machine-submit"
          disabled={busy}
          type="submit"
        >
          {busy ? 'saving…' : 'save'}
        </button>
        <button
          className="text-[0.6875rem] text-muted-foreground hover:text-foreground"
          onClick={() => {
            onOpenChange(false);
            setError(null);
          }}
          type="button"
        >
          cancel
        </button>
        <span className="text-[0.625rem] text-muted-foreground">
          written to this gateway's machines.json, no restart
        </span>
      </div>
      <p className="mt-1 text-[0.6875rem] text-muted-foreground">
        a changed board id has to name a machine the board already has — this edit does not
        rename the board's own row
      </p>
      {error ? <p className="mt-1 break-words text-[0.6875rem] text-destructive">{error}</p> : null}
    </form>
  );
}
