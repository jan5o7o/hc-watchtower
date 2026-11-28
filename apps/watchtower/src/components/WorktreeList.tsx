// The project's worktrees, where the archive sits: the other side of the board.
//
// A worktree is the answer to the one thing a shared checkout cannot do — run two
// cards at once. So the list says what a person needs before starting one: which
// branch it has out, where it is, whether it is still on the machine, how many
// cards point at it, and the two acts that belong to it (start a session in it,
// remove it). Creating one is a branch name and a machine; everything else — the
// path, the directory, the base — is the gateway's business.
//
// The rows this gateway cut are removable; a checkout git has that we did not cut
// (a person's own `git worktree add` in a session) is listed as read-only, because
// deleting somebody else's checkout is not this page's job.
import { useState } from 'react';
import { AlertTriangle, ExternalLink, FolderGit2, Loader2, Plus, Pencil, TerminalSquare, Trash2 } from 'lucide-react';
import {
  useCreateWorktree,
  useRemoveWorktree,
  useSetWorktreePreview,
  useWorktrees,
  type WorktreeEntry,
} from '../hooks/useWorktrees';
import { cn } from '../lib/utils';

const PILL = 'rounded-full border px-2 py-0.5 font-mono text-[0.625rem] font-medium';

/**
 * The URL as a reader needs it: host and port, not the whole thing.
 *
 * A preview URL is usually the same hostname with a different port — the port is
 * the identifying part — and 420 px of row cannot hold `https://…/projects/13`.
 */
function previewLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname);
  } catch {
    return url;
  }
}

/** `exists` has three answers; only one of them means "gone". */
function healthOf(worktree: WorktreeEntry): { tone: string; label: string; title: string } {
  if (worktree.exists === null) {
    return {
      tone: 'border-warning/50 state-ink-pending',
      label: 'unreachable',
      title: `${worktree.machineLabel} could not be asked — this is not "the checkout is gone"`,
    };
  }
  if (!worktree.exists) {
    return {
      tone: 'border-destructive/40 text-destructive',
      label: 'missing',
      title: 'the directory is gone — git may still list it; removing the row prunes both',
    };
  }
  return { tone: 'border-border text-muted-foreground', label: 'on disk', title: worktree.path };
}

function Row({
  worktree,
  onSession,
  onRemove,
  removing,
  refusal,
}: {
  worktree: WorktreeEntry;
  onSession: () => void;
  onRemove: (force: boolean) => void;
  removing: boolean;
  refusal: { message: string; dirty: boolean } | null;
}) {
  const health = healthOf(worktree);
  const setPreview = useSetWorktreePreview(worktree.project_id);
  const [editingPreview, setEditingPreview] = useState(false);
  const [draftPreview, setDraftPreview] = useState(worktree.preview_url ?? '');
  return (
    <li className="border-b border-border/60 px-2.5 py-2 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2">
        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{worktree.branch}</span>
        <span className={cn(PILL, health.tone)} title={health.title}>
          {health.label}
        </span>
        {typeof worktree.cards === 'number' && worktree.cards > 0 ? (
          <span
            className="shrink-0 font-mono text-[0.625rem] text-muted-foreground"
            title={`${worktree.cards} card${worktree.cards === 1 ? '' : 's'} name this directory`}
          >
            {worktree.cards} card{worktree.cards === 1 ? '' : 's'}
          </span>
        ) : null}
        {typeof worktree.sessions === 'number' && worktree.sessions > 0 ? (
          <span
            className="shrink-0 font-mono text-[0.625rem] text-muted-foreground"
            title={`${worktree.sessions} session${worktree.sessions === 1 ? '' : 's'} created in this checkout`}
          >
            {worktree.sessions} sess{worktree.sessions === 1 ? '' : 's'}
          </span>
        ) : null}
        <button
          type="button"
          onClick={onSession}
          title="start a session in this checkout"
          aria-label={`start a session in ${worktree.branch}`}
          className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <TerminalSquare className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onRemove(false)}
          disabled={removing}
          title="remove this worktree — refused while it holds uncommitted work"
          aria-label={`remove the worktree ${worktree.branch}`}
          className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50"
        >
          {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        </button>
      </div>
      <p className="mt-0.5 truncate pl-5 font-mono text-[0.625rem] text-muted-foreground" title={worktree.path}>
        {worktree.machineLabel} · {worktree.path}
        {worktree.base_branch ? ` · from ${worktree.base_branch}` : ''}
      </p>
      {/* Where it is being served. The app does not host the preview — a dev
          server or a built instance does — so this line is the record: a link to
          click, and a field to say where it is (or clear it). The agent is told
          the same address in its brief, which is why it is worth one field. */}
      <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-5">
        {editingPreview ? (
          <form
            className="flex min-w-0 flex-1 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              setPreview.mutate(
                { id: worktree.id, previewUrl: draftPreview },
                { onSuccess: () => setEditingPreview(false) },
              );
            }}
          >
            <input
              autoFocus
              value={draftPreview}
              onChange={(event) => setDraftPreview(event.target.value)}
              placeholder="https://host:port/… (empty clears it)"
              aria-label={`preview URL for ${worktree.branch}`}
              className="min-h-8 min-w-0 flex-1 rounded border border-border bg-background px-1.5 font-mono text-[0.625rem]"
            />
            <button
              type="submit"
              disabled={setPreview.isPending}
              className="inline-flex min-h-8 shrink-0 items-center rounded border border-border px-2 text-[0.625rem] hover:bg-accent disabled:opacity-50"
            >
              {setPreview.isPending ? <Loader2 className="animate-spin" size={10} /> : 'save'}
            </button>
            <button
              type="button"
              onClick={() => setEditingPreview(false)}
              className="inline-flex min-h-8 shrink-0 items-center rounded px-1.5 text-[0.625rem] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              cancel
            </button>
          </form>
        ) : worktree.preview_url ? (
          <>
            {/* A dot, not a word: the address is a person's word, and this is the
                one thing the gateway can add to it — something answered. Up/down/
                unknown, never "the preview is broken": a closed port is a stopped
                server, which is a normal state. */}
            <span
              className={cn(
                'dot shrink-0',
                worktree.preview_live === true ? 'dot-up' : worktree.preview_live === false ? 'dot-down' : 'dot-unknown',
              )}
              aria-hidden="true"
            />
            <a
              href={worktree.preview_url}
              target="_blank"
              rel="noreferrer"
              title={
                worktree.preview_live === true
                  ? `${worktree.preview_url} — answering`
                  : worktree.preview_live === false
                    ? `${worktree.preview_url} — nothing is answering right now (a stopped server or a closed port)`
                    : worktree.preview_url
              }
              className="inline-flex min-h-7 min-w-0 items-center gap-1 truncate rounded-full border border-brand/50 px-2 font-mono text-[0.625rem] text-foreground hover:bg-accent"
            >
              <ExternalLink size={10} aria-hidden="true" />
              <span className="truncate">{previewLabel(worktree.preview_url)}</span>
            </a>
            <button
              type="button"
              onClick={() => {
                setDraftPreview(worktree.preview_url ?? '');
                setEditingPreview(true);
              }}
              aria-label={`change the preview URL for ${worktree.branch}`}
              title="change or clear the preview URL"
              className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Pencil size={10} />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftPreview('');
              setEditingPreview(true);
            }}
            data-action="set-preview"
            title="where is this checkout being served? (a dev server, a built instance)"
            className="inline-flex min-h-7 items-center gap-1 rounded px-1 text-[0.625rem] text-muted-foreground/70 hover:bg-accent hover:text-foreground"
          >
            <Plus size={10} /> preview url
          </button>
        )}
      </div>
      {refusal ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 rounded border border-destructive/40 px-2 py-1">
          <p className="min-w-0 flex-1 break-words text-[0.6875rem] text-destructive">{refusal.message}</p>
          {refusal.dirty ? (
            /* The second press, and only after the file list is on screen: a
               worktree can hold a run's only copy of its work. */
            <button
              type="button"
              onClick={() => onRemove(true)}
              disabled={removing}
              // A confirm that discards work is a control, not a footnote: the
              // house 36 px, not the 32 a row's quiet label gets.
              className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-destructive/40 px-2.5 text-[0.6875rem] text-destructive hover:bg-destructive/10 disabled:opacity-50"
            >
              discard those files
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export interface WorktreeListProps {
  projectId: string;
  /** The machines this project may run on, as `[registry id, label]`. */
  machines: Array<{ id: string; label: string }>;
  /** Open a session in a checkout: the compose form, aimed at that folder. */
  onSession: (machineId: string, path: string) => void;
  /** The project's own branch, as the first suggestion for a new worktree. */
  defaultBranch?: string | null;
}

export default function WorktreeList({ projectId, machines, onSession, defaultBranch }: WorktreeListProps) {
  const worktrees = useWorktrees(projectId);
  const create = useCreateWorktree(projectId);
  const remove = useRemoveWorktree(projectId);
  const [adding, setAdding] = useState(false);
  const [branch, setBranch] = useState('');
  const [base, setBase] = useState(defaultBranch ?? '');
  const [machineId, setMachineId] = useState(machines[0]?.id ?? 'local');
  const [previewUrl, setPreviewUrl] = useState('');
  const [refusals, setRefusals] = useState<Record<string, { message: string; dirty: boolean }>>({});

  const rows = worktrees.data?.worktrees ?? [];
  const hasRepo = worktrees.data?.repo !== false;
  const theirs = (worktrees.data?.git ?? []).filter(
    (entry) => !entry.bare && !rows.some((row) => row.path === entry.path),
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!branch.trim() || create.isPending) return;
    create.mutate(
      { machineId, branch, base: base.trim() || undefined, previewUrl: previewUrl.trim() || undefined },
      {
        onSuccess: () => {
          setBranch('');
          setPreviewUrl('');
          setAdding(false);
        },
      },
    );
  };

  const askRemove = (worktree: WorktreeEntry, force: boolean) => {
    remove.mutate(
      { id: worktree.id, force },
      {
        onError: (err: Error) => {
          // A dirty refusal is the one with a way out (`discard those files`).
          const dirty = /uncommitted work/.test(err.message);
          setRefusals((current) => ({ ...current, [worktree.id]: { message: err.message, dirty } }));
        },
        onSuccess: () =>
          setRefusals((current) => {
            const next = { ...current };
            delete next[worktree.id];
            return next;
          }),
      },
    );
  };

  return (
    <div id="board-worktrees" className="mt-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 text-[0.6875rem] text-muted-foreground">
          a worktree is one card's own checkout, so two cards can be live at once instead of taking turns in one directory
        </p>
        {/* No repo, no worktree: a workspace-anchored project's checkout is the
            only copy of its work, and git has nothing to cut from. Offering the
            form anyway would be an action whose only answer is a refusal. */}
        {hasRepo ? (
          <button
            type="button"
            onClick={() => setAdding((open) => !open)}
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Plus size={11} /> {adding ? 'cancel' : 'new worktree'}
          </button>
        ) : null}
      </div>

      {adding ? (
        <form
          onSubmit={submit}
          className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-border bg-card p-2 sm:flex-row sm:items-end"
        >
          <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[0.625rem] text-muted-foreground">
            branch
            <input
              autoFocus
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
              placeholder="card/build-the-shell"
              aria-label="worktree branch"
              className="min-h-9 w-full rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[0.625rem] text-muted-foreground">
            from
            <input
              value={base}
              onChange={(event) => setBase(event.target.value)}
              placeholder={defaultBranch ?? 'the checkout’s HEAD'}
              aria-label="base branch"
              className="min-h-9 w-full rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[0.625rem] text-muted-foreground">
            preview url
            <input
              value={previewUrl}
              onChange={(event) => setPreviewUrl(event.target.value)}
              placeholder="optional — https://host:port"
              aria-label="preview URL"
              className="min-h-9 w-full rounded-md border border-border bg-background px-2 font-mono text-[0.6875rem]"
            />
          </label>
          <label className="flex min-w-0 shrink-0 flex-col gap-0.5 text-[0.625rem] text-muted-foreground">
            machine
            <select
              value={machineId}
              onChange={(event) => setMachineId(event.target.value)}
              aria-label="machine"
              className="min-h-9 rounded-md border border-border bg-background px-2 text-xs"
            >
              {machines.map((machine) => (
                <option key={machine.id} value={machine.id}>
                  {machine.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={create.isPending || !branch.trim()}
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {create.isPending ? <Loader2 className="animate-spin" size={12} /> : null} create
          </button>
        </form>
      ) : null}

      {create.error ? <p className="mt-1 text-xs text-destructive">{(create.error as Error).message}</p> : null}

      {worktrees.isPending ? (
        <p className="mt-2 px-1 text-xs text-muted-foreground">reading the worktrees…</p>
      ) : worktrees.isError ? (
        <p className="mt-2 text-xs text-destructive">
          the worktrees could not be read: {(worktrees.error as Error).message}
        </p>
      ) : !hasRepo ? (
        /* No repo, no worktree — and not "you chose none". A workspace-anchored
           project's checkout is the only copy of its work, so there is nothing to
           cut from, and a form here would be an action whose only answer is a
           refusal. */
        <div className="mt-1.5 rounded-md border border-dashed border-border/70 px-2 py-2">
          <p className="text-[0.6875rem] text-muted-foreground">
            this project has no repo yet — its checkout is the only copy, so there is nothing to cut a
            worktree from.
          </p>
          <p className="mt-0.5 text-[0.625rem] text-muted-foreground/70">
            promote it in the details tab and worktrees become available.
          </p>
        </div>
      ) : rows.length === 0 && theirs.length === 0 ? (
        /* An empty list is a claim, and it is the true one here: no worktree means
           every card in this project runs in the same checkout, one at a time. */
        <div className="mt-1.5 rounded-md border border-dashed border-border/70 px-2 py-2">
          <p className="text-[0.6875rem] text-muted-foreground">no worktrees — this project has one checkout, so cards take turns.</p>
          <p className="mt-0.5 text-[0.625rem] text-muted-foreground/70">
            create one and a card can start in it; two cards then run at once.
          </p>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <ul className="mt-1.5 overflow-hidden rounded-md border border-border bg-card">
          {rows.map((worktree) => (
            <Row
              key={worktree.id}
              worktree={worktree}
              onSession={() => onSession(worktree.machine_id, worktree.path)}
              onRemove={(force) => askRemove(worktree, force)}
              removing={remove.isPending && remove.variables?.id === worktree.id}
              refusal={refusals[worktree.id] ?? null}
            />
          ))}
        </ul>
      ) : null}

      {hasRepo && theirs.length > 0 ? (
        <div className="mt-2">
          <p className="flex items-center gap-1 text-[0.625rem] text-muted-foreground">
            <AlertTriangle size={10} aria-hidden="true" /> checked out on that machine, not created here — read only
          </p>
          <ul className="mt-1 overflow-hidden rounded-md border border-border/60 bg-card/60">
            {theirs.map((entry) => (
              <li key={entry.path} className="border-b border-border/50 px-2 py-1 last:border-b-0">
                <p className="truncate font-mono text-[0.625rem] text-muted-foreground">
                  {entry.branch ?? 'detached'} · {entry.path}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
