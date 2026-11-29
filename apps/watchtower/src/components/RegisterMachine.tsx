// Register a machine the hc core dials that this gateway's registry has no row
// for — the machines page's one write about the fleet itself.
//
// The card said `register me` and offered nothing to press; this is the control.
// Three fields, because three things are decisions a person can see the result
// of: the label drawn on the card, the ssh target *this gateway* uses (file
// reads, model lists — not how hc reaches it), and the board's machine id, which
// is what projects and cards point at. All three are prefilled from what the core
// already says, so the common case is one tap on `register`.
//
// The board id is not free text with no consequence: it is what a project's
// spaces and a card's run record, so the form prefills it from the machine's own
// name rather than from the label (a label is something a person edits later).
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { machineSlug } from '../lib/machineSlug';

interface Answer {
  ok?: boolean;
  error?: string;
  detail?: string;
  machine?: { id?: string };
}

/** `label`/`target` inline, the way the shell form on this page does it. */
const FIELD =
  'min-h-8 min-w-0 rounded-md border border-border bg-background px-2 text-[0.6875rem] text-foreground';
const CAPTION = 'font-mono text-[0.625rem] text-muted-foreground';

export default function RegisterMachine({
  name,
  target,
  open,
  onOpenChange,
}: {
  name: string;
  target: string | null;
  /** Controlled: the banner's button opens the form that lives on the card. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [label, setLabel] = useState(name);
  const [sshTarget, setSshTarget] = useState(target ?? '');
  const [boardId, setBoardId] = useState(machineSlug(name));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const register = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/machines', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          label: label.trim() || name,
          // Empty means "this gateway has no ssh path to it", which is a real
          // answer and what the file drawer then says — not a reason to refuse.
          target: sshTarget.trim() || null,
          storeId: boardId.trim() || null,
        }),
      });
      // Read the body as text and parse inside a guard: a gateway behind a proxy
      // that is down answers an /api/ write with an HTML page, and `res.json()`
      // on that throws a parser message that tells nobody anything.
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
        setError(body.detail ?? body.error ?? `registration failed (${res.status})`);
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
      <div className="mb-2">
        <p className="text-[0.6875rem] text-muted-foreground">
          the core dials this machine and this registry has no row for it — registering adds it to
          this gateway and to the board
        </p>
        <button
          className="mt-1 inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
          data-action="register-machine"
          onClick={() => onOpenChange(true)}
          type="button"
        >
          <Plus aria-hidden="true" size={11} />
          register
        </button>
      </div>
    );
  }

  return (
    <form
      className="mb-2"
      onSubmit={(event) => {
        event.preventDefault();
        void register();
      }}
    >
      <div className="grid gap-1.5 sm:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-0.5">
          <span className={CAPTION}>label</span>
          <input
            autoFocus
            className={FIELD}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={name}
            value={label}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-0.5">
          <span className={CAPTION}>ssh target</span>
          <input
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
            value={boardId}
          />
        </label>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          className="inline-flex min-h-8 items-center rounded-md border border-border px-2 text-[0.6875rem] hover:bg-accent disabled:opacity-50"
          data-action="register-machine-submit"
          disabled={busy}
          type="submit"
        >
          {busy ? 'registering…' : 'register'}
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
          hc machine add is already done — and the ssh target is this gateway's own path, not
          hc's
        </span>
      </div>
      {error ? <p className="mt-1 break-words text-[0.6875rem] text-destructive">{error}</p> : null}
    </form>
  );
}
