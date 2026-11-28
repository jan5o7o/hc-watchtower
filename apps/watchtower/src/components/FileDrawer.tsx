// Read-only file browser for one session's workspace.
//
// A right-hand drawer over the chat: a lazy tree on one side, a preview on the
// other. Nothing here writes — there is no edit affordance by design, and the
// gateway refuses anything outside the pane's own working directory.
//
// Two derivations happen in the browser rather than the gateway:
//   * the workspace root comes from the first tree response, not a second call;
//   * "touched by this session" is read out of the transcript that is already
//     loaded, because a dedicated endpoint would be a second read of data the
//     panel is already holding.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  Eye,
  File as FileIcon,
  FileCode,
  FileImage,
  FileJson,
  FolderTree,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  X,
  type LucideIcon,
} from 'lucide-react';
import SplitPane from './SplitPane';
import Breadcrumb from '../components/ui/breadcrumb';

import SkeletonLoader from '../components/ui/skeleton-loader';
import Markdown from '../components/Markdown';
import {
  clearFileCache,
  lookupFilePreview,
  lookupFileTree,
  type FileEntry,
  type FilePreview,
} from '../lib/dirCache';
import { useTranscript, type TranscriptItem } from '../hooks/useTranscript';
import { cn } from '../lib/utils';
import { usageBreakdown, usageCostLabel, type RunUsage } from '../lib/usage';

const NO_ITEMS: TranscriptItem[] = [];

/** Argument keys pi records the acted-on file under; it uses no single one. */
const PATH_KEYS = [
  'file_path',
  'filePath',
  'path',
  'absolute_path',
  'target_file',
  'notebook_path',
  'file',
  'filename',
];

/**
 * The files a session touched, read out of the transcript already in the browser.
 *
 * pi records neither a consistent key nor a consistent absolute/relative form, so
 * every candidate is kept as-is and the tree handles both shapes when matching.
 */
export function collectTouchedPaths(items: TranscriptItem[]): string[] {
  const found = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'assistant') continue;
    for (const tool of item.tools) {
      const value = pathFromInput(tool.input);
      if (value) found.add(value);
    }
  }
  return [...found];
}

function pathFromInput(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function iconFor(entry: FileEntry, open: boolean): LucideIcon {
  if (entry.isDir) return open ? FolderOpen : Folder;
  switch (entry.kind) {
    case 'code':
      return FileCode;
    case 'markdown':
    case 'text':
      return FileText;
    case 'json':
      return FileJson;
    case 'image':
      return FileImage;
    default:
      return FileIcon;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Passed in from the chat panel, which already has these loaded. */
export interface FileDetails {
  title: string;
  projectName: string | null;
  machineId: string;
  workspaceId: string | null;
  paneId: string | null;
  agentName: string | null;
  state: string;
  modelLabel: string | null;
  messages: number;
  toolCalls: number;
  createdAt: number | null;
  lastSeen: number | null;
  /**
   * What the run cost, when the gateway recorded it: the model it ended on, the
   * tokens and the money pi estimated. Null is "not recorded" — a shell, a run
   * whose transcript was already gone, or an old row — and the section says so
   * instead of showing zeroes, because a price nobody measured is not a price.
   */
  usage: RunUsage | null;
}

export default function FilePanel({
  sessionId,
  details,
  tab,
  onTabChange,
}: {
  sessionId: string;
  details: FileDetails;
  /** Which pane to show. The session panel's tab bar owns this now. */
  tab: 'details' | 'files';
  onTabChange: (tab: 'details' | 'files') => void;
}) {
  const transcript = useTranscript(sessionId);
  const items = transcript.data?.ok ? transcript.data.items : NO_ITEMS;

  const touched = useMemo(() => collectTouchedPaths(items), [items]);
  // Absolute paths match exactly; a path pi recorded relative to the cwd is
  // matched by basename within the workspace. Keeping the two apart stops a
  // common filename from lighting up every row of the same name.
  const touchedPaths = useMemo(() => new Set(touched.filter((p) => p.startsWith('/'))), [touched]);
  const touchedNames = useMemo(
    () => new Set(touched.filter((p) => !p.startsWith('/')).map((p) => p.split('/').filter(Boolean).pop() ?? p)),
    [touched],
  );

  const [root, setRoot] = useState<string | null>(null);
  const [listings, setListings] = useState<Record<string, FileEntry[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<FileEntry | null>(null);
  const [preview, setPreview] = useState<{
    loading: boolean;
    result?: FilePreview;
    error?: string;
  } | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const fileCount = useMemo(
    () => Object.values(listings).reduce((n, list) => n + list.length, 0),
    [listings],
  );
  const rootError = errors[''];

  const loadDir = useCallback(
    async (dir: string, refresh = false) => {
      setLoading((prev) => new Set(prev).add(dir));
      try {
        const { tree } = await lookupFileTree(sessionId, dir, false, refresh);
        setRoot(tree.root);
        // Keyed by the *requested* directory, not the resolved one: a symlinked
        // folder's realpath differs from the row's path, and the row looks its
        // children up by the path it knows.
        setListings((prev) => ({ ...prev, [dir]: tree.entries }));
        setErrors((prev) => {
          if (!(dir in prev)) return prev;
          const next = { ...prev };
          delete next[dir];
          return next;
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setErrors((prev) => ({ ...prev, [dir]: message }));
      } finally {
        setLoading((prev) => {
          const next = new Set(prev);
          next.delete(dir);
          return next;
        });
      }
    },
    [sessionId],
  );

  // The panel is mounted when its tab is showing, so this is the "first show"
  // load. A ref rather than a dep keeps StrictMode's double effect to one fetch.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadDir('');
  }, [loadDir]);

  const toggleDir = useCallback(
    (entry: FileEntry) => {
      if (expanded.has(entry.path)) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.delete(entry.path);
          return next;
        });
        return;
      }
      setExpanded((prev) => new Set(prev).add(entry.path));
      // Lazy: children are fetched on the first expand and cached from then on.
      if (!listings[entry.path]) void loadDir(entry.path);
    },
    [expanded, listings, loadDir],
  );

  useEffect(() => {
    if (!selected) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreview({ loading: true });
    lookupFilePreview(sessionId, selected.path, reloadNonce > 0).then(
      (result) => {
        if (!cancelled) setPreview({ loading: false, result });
      },
      (err: unknown) => {
        if (!cancelled) {
          setPreview({ loading: false, error: err instanceof Error ? err.message : String(err) });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, selected, reloadNonce]);

  // Highlighting is lazy on purpose: the dynamic import keeps highlight.js and
  // its grammars in their own chunk, so the chat bundle is untouched. Markdown
  // is not highlighted here — it goes through the Markdown renderer instead.
  useEffect(() => {
    const result = preview && !preview.loading ? preview.result : undefined;
    if (!result || result.kind !== 'text') {
      setHighlighted(null);
      return;
    }
    let cancelled = false;
    setHighlighted(null);
    void import('../lib/highlight')
      .then(({ highlightCode }) => {
        if (!cancelled) setHighlighted(highlightCode(result.text, result.language));
      })
      .catch(() => {
        if (!cancelled) setHighlighted(null);
      });
    return () => {
      cancelled = true;
    };
  }, [preview]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoom(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  const refresh = useCallback(() => {
    clearFileCache(sessionId);
    setRoot(null);
    setExpanded(new Set());
    setListings({});
    setErrors({});
    setReloadNonce((n) => n + 1);
    void loadDir('', true);
  }, [sessionId, loadDir]);

  const crumbs = useMemo(() => {
    if (!root) return [];
    const base = root.split('/').filter(Boolean).pop() ?? root;
    const trail: { label: string; href?: string }[] = [{ label: base }];
    if (selected) {
      const rel = selected.path.startsWith(root) ? selected.path.slice(root.length) : selected.path;
      for (const part of rel.split('/').filter(Boolean)) trail.push({ label: part });
    }
    // The vendored breadcrumb renders every non-last item as a link; `#` keeps
    // that a no-op rather than inventing routes this drawer does not have.
    return trail.map((item, index) => (index < trail.length - 1 ? { ...item, href: '#' } : item));
  }, [root, selected]);

  const renderEntries = (entries: FileEntry[], depth: number): ReactNode =>
    entries.map((entry) => {
      const isOpen = entry.isDir && expanded.has(entry.path);
      const isSelected = selected?.path === entry.path;
      const Icon = iconFor(entry, isOpen);
      const childEntries = listings[entry.path];
      const childError = errors[entry.path];
      const childLoading = loading.has(entry.path);
      const touchedFile = !entry.isDir && (touchedPaths.has(entry.path) || touchedNames.has(entry.name));
      const childPad = 8 + (depth + 1) * 14;

      return (
        <Fragment key={entry.path}>
          <button
            type="button"
            aria-expanded={entry.isDir ? isOpen : undefined}
            aria-current={isSelected ? 'true' : undefined}
            onClick={() => (entry.isDir ? toggleDir(entry) : setSelected(entry))}
            style={{ paddingLeft: 8 + depth * 14 }}
            className={cn(
              'group flex w-full items-center gap-1.5 rounded-md py-1 pr-1.5 text-left text-xs transition-colors',
              isSelected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
            )}
          >
            {entry.isDir ? (
              <ChevronRight
                className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')}
              />
            ) : (
              <span className="h-3 w-3 shrink-0" />
            )}
            <Icon
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                touchedFile ? 'text-success' : 'text-muted-foreground',
              )}
            />
            <span className={cn('min-w-0 flex-1 truncate', isSelected && 'font-medium')}>{entry.name}</span>
            {touchedFile ? (
              <span
                aria-label="touched by this session"
                title="touched by this session"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-success"
              />
            ) : null}
            {!entry.isDir ? (
              <span className="shrink-0 text-[0.625rem] tabular-nums text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                {formatBytes(entry.size)}
              </span>
            ) : null}
          </button>
          {entry.isDir && isOpen ? (
            childLoading && !childEntries ? (
              <div style={{ paddingLeft: childPad }} className="py-1">
                <SkeletonLoader className="h-3 w-32" />
              </div>
            ) : childError ? (
              <p style={{ paddingLeft: childPad }} className="py-1 text-[0.625rem] text-destructive">
                {childError}
              </p>
            ) : (childEntries ?? []).length === 0 ? (
              <p style={{ paddingLeft: childPad }} className="py-1 text-[0.625rem] text-muted-foreground">
                empty
              </p>
            ) : (
              renderEntries(childEntries ?? [], depth + 1)
            )
          ) : null}
        </Fragment>
      );
    });

  const tree = (
    <div className="p-1">
      {root === null ? (
        loading.has('') ? (
          <div className="space-y-1.5 p-1">
            <SkeletonLoader className="h-3.5 w-40" />
            <SkeletonLoader className="h-3.5 w-32" />
            <SkeletonLoader className="h-3.5 w-36" />
          </div>
        ) : errors[''] ? (
          <p className="p-2 text-xs text-destructive">{errors['']}</p>
        ) : null
      ) : (
        renderEntries(listings[''] ?? [], 0)
      )}
    </div>
  );

  const previewKind = preview && !preview.loading ? preview.result?.kind : undefined;

  const previewBody = !selected ? (
    <p className="flex h-full items-start px-4 py-3 text-left text-xs text-muted-foreground">
      Pick a file to preview it.
    </p>
  ) : preview?.loading ? (
    <div className="space-y-2">
      <SkeletonLoader className="h-3.5 w-1/3" />
      <SkeletonLoader className="h-24 w-full" />
    </div>
  ) : preview?.error ? (
    <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
      {preview.error}
    </p>
  ) : previewKind === 'markdown' && preview?.result?.kind === 'markdown' ? (
    // react-markdown does the styling; the wrapper only bounds the width so a
    // long table scrolls instead of stretching the drawer.
    <div className="max-w-none text-sm">
      <Markdown>{preview.result.text}</Markdown>
    </div>
  ) : previewKind === 'text' && preview?.result?.kind === 'text' ? (
    <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
      {highlighted !== null ? (
        <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
      ) : (
        preview.result.text
      )}
    </pre>
  ) : previewKind === 'image' && preview?.result?.kind === 'image' ? (
    <img
      src={preview.result.dataUrl}
      alt={selected.name}
      onClick={() => setZoom(true)}
      className="ml-0 max-h-[45vh] w-auto max-w-full cursor-zoom-in rounded-md border border-border object-contain lg:max-h-[52vh]"
    />
  ) : preview?.result && (preview.result.kind === 'binary' || preview.result.kind === 'too-large') ? (
    <div className="flex h-full flex-col items-start justify-start gap-1 px-4 py-3 text-left">
      <p className="text-xs text-muted-foreground">
        {preview.result.kind === 'binary' ? 'Binary file — not rendered.' : 'Too large to preview.'}
      </p>
      <p className="font-mono text-[0.625rem] text-muted-foreground">{formatBytes(preview.result.bytes)}</p>
    </div>
  ) : null;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background/40"
      role="region"
      aria-label={tab === 'files' ? 'session files' : 'session details'}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3">
        {tab === 'details' ? (
          <div className="min-h-0 flex-1 overflow-y-auto text-xs">
            {/* One card of rows, not a card per group: the hairlines between
                rows carry the structure, so four boxes stop competing with
                the values inside them. */}
            <div className="overflow-hidden rounded-lg border border-border bg-background/40">
              <Section label="session">
                <Row k="title" v={details.title} />
                <Row k="project" v={details.projectName ?? '—'} />
                <Row k="state" v={details.state} />
                <Row k="agent" v={details.agentName ?? '—'} />
                <Row k="created" v={details.createdAt ? new Date(details.createdAt).toLocaleString() : '—'} />
              </Section>
              <Section label="where">
                <Row k="machine" v={details.machineId} />
                <Row k="workspace" v={details.workspaceId ?? '—'} />
                <Row k="pane" v={details.paneId ?? '—'} />
                <Row k="root" v={root ?? 'resolving…'} mono />
              </Section>
              <Section label="model">
                <Row k="running" v={details.modelLabel ?? '—'} mono />
              </Section>
              <Section label="usage">
                {details.usage ? (
                  <>
                    {/* `model` is what the run *finished* on, from pi's own
                        transcript — the same fact the sessions list shows, and
                        the one a bill is grouped by. */}
                    <Row k="model" v={details.usage.model ?? '—'} mono />
                    <Row
                      k="tokens"
                      v={`${details.usage.totalTokens} (${usageBreakdown(details.usage)})`}
                      mono
                    />
                    <Row
                      k="cost"
                      v={`${usageCostLabel(details.usage)} ${
                        details.usage.estimated ? 'estimated' : 'reported'
                      }`}
                      mono
                    />
                    <Row
                      k="measured"
                      v={
                        details.usage.readAt
                          ? new Date(details.usage.readAt).toLocaleString()
                          : '—'
                      }
                    />
                  </>
                ) : (
                  <Row k="cost" v="not recorded for this run" />
                )}
              </Section>
              <Section label="activity">
                <Row k="messages" v={String(details.messages)} />
                <Row k="tool calls" v={String(details.toolCalls)} />
                <Row k="files" v={fileCount > 0 ? String(fileCount) : rootError ?? 'reading…'} />
              </Section>
            </div>
            {/* Room to grow: repo, branch, notes, links — whatever the project
                turns out to need tracked alongside the session. */}
            <p className="px-1 pt-2 text-[0.625rem] text-muted-foreground">
              project notes, repo and branch belong here next.
            </p>
          </div>
        ) : null}

        {tab === 'files' ? (
          <>
        {/* One row: the control, the main path it re-reads, and the trail of
            the selection. The path used to sit on its own line below this one,
            which spent a row of a panel that never has any to spare. */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={refresh}
            aria-label="refresh files"
            title="re-read from the machine"
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <span
            className="min-w-0 max-w-[45%] shrink-0 truncate font-mono text-[0.625rem] text-muted-foreground"
            title={root ?? undefined}
          >
            {root ?? 'resolving the workspace root…'}
          </span>

          <Breadcrumb items={crumbs} className="min-w-0 flex-1" />
        </div>

        {/* A row at every width — this panel never stacks, because it only ever
            appears inside the session's own drawer, where the tree beside the
            preview is the whole point. The seam is draggable, so a deep tree and
            a wide diff no longer have to agree on one fixed 128/176/256px width. */}
        <SplitPane
          id="drawer-tree"
          defaultSize={32}
          min={25}
          max={60}
          stackBelow={null}
          label="resize the file tree"
          className="min-h-0 flex-1 gap-2"
        >
          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background/40">
            <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2 py-1.5 text-xs text-muted-foreground">
              <FolderTree className="h-3 w-3" /> tree
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{tree}</div>
          </div>

          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background/40">
            <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2 py-1.5 text-xs text-muted-foreground">
              <Eye className="h-3 w-3" />
              <span className="truncate">{selected?.name ?? 'preview'}</span>
              {selected && !selected.isDir ? (
                <span className="ml-auto shrink-0 tabular-nums">
                  {formatBytes(selected.size)}
                </span>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-2">{previewBody}</div>
          </div>
        </SplitPane>
        </>
        ) : null}
      </div>

      {/* Portalled out of the panel: an ancestor transform would otherwise trap
          this `fixed` overlay. */}
      {zoom && selected && preview?.result?.kind === 'image'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={selected.name}
              onClick={() => setZoom(false)}
              className="fixed inset-0 z-[70] flex items-center justify-center bg-background/90 p-4"
            >
              <img
                src={preview.result.dataUrl}
                alt={selected.name}
                className="max-h-full max-w-full rounded-md object-contain"
              />
              <button
                type="button"
                aria-label="close preview"
                onClick={() => setZoom(false)}
                className="absolute right-4 top-4 inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** A titled group of facts inside the details card. */
function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="border-b border-border/60 px-2.5 py-1.5 text-[0.625rem] text-muted-foreground">
        {label}
      </p>
      <div className="px-2.5">{children}</div>
    </div>
  );
}

/** One label/value pair: fixed label, truncating value. */
function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    // A hairline under each row rather than a gap between them — the row pattern
    // the fleet view uses.
    <div className="flex items-baseline gap-3 border-b border-border/60 py-1.5 last:border-b-0">
      <span className="w-20 shrink-0 text-[0.625rem] text-muted-foreground">{k}</span>
      <span className={cn('min-w-0 flex-1 truncate', mono && 'font-mono text-[0.625rem]')} title={v}>
        {v}
      </span>
    </div>
  );
}
