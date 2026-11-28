// "This project has outgrown its shape" — computed, not guessed.
//
// Fetched when the project page is opened (the visit is the trigger), and only
// when something is unset: a project with a repo and a default machine answers
// `[]` without contacting a machine. The rules live in server/nudges.ts; this
// component is one line and, when it can, the one button that fixes it.
import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';

export interface Nudge {
  id: string;
  text: string;
  action?: 'promote' | 'set-default-machine' | 'restore-checkout';
  machineId?: string;
}

export default function Nudges({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<Nudge[]>([]);
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/nudges`, {
          headers: { accept: 'application/json' },
        });
        if (!alive || !res.ok) return;
        const body = (await res.json()) as Nudge[];
        if (alive && Array.isArray(body)) setItems(body);
      } catch {
        /* a missing nudge is not an error worth showing */
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId]);

  if (items.length === 0) return null;

  const promote = async (id: string) => {
    if (!repo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: repo.trim() }),
      });
      const body = (await res.json()) as { error?: string; detail?: string };
      if (!res.ok) {
        setError(body.detail ?? body.error ?? `promote answered ${res.status}`);
        return;
      }
      // The page is now a repo-anchored project: reload rather than patch the
      // local copy, so every panel (badge, repo link, custodian context) agrees.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5">
      {items.map((item) => (
        <div key={item.id} className="flex flex-wrap items-center gap-2 text-xs">
          <AlertTriangle size={12} className="shrink-0 state-ink-pending" aria-hidden="true" />
          <span className="min-w-0 flex-1">{item.text}</span>
          {item.action === 'promote' ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                void promote(projectId);
              }}
            >
              <input
                value={repo}
                onChange={(event) => setRepo(event.target.value)}
                placeholder="owner/name"
                className="min-h-7 w-40 rounded border border-border bg-background px-1.5 font-mono text-[0.6875rem]"
              />
              <button
                type="submit"
                disabled={busy || !repo.trim()}
                className="inline-flex min-h-7 items-center gap-1 rounded border border-border px-2 text-[0.6875rem] hover:bg-accent disabled:opacity-50"
              >
                {busy ? <Loader2 size={10} className="animate-spin" /> : null} promote
              </button>
            </form>
          ) : null}
        </div>
      ))}
      {error ? <p className="mt-1 text-[0.6875rem] text-destructive">{error}</p> : null}
    </div>
  );
}
