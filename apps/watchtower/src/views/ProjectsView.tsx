// Projects — the one section whose truth does not come from herdr.
//
// Projects, their workspaces, their runs and where a policy allows them to live
// are owned by the store on loopback; the gateway forwards that one endpoint
// and this view renders it. The single thing it writes is a new project, and it
// writes it through the gateway — there is still no local copy, no cache and no
// import from that repo. Nothing else here mutates: a project that is gone
// upstream must be gone here on the next read.
//
// Layout follows the Sessions list — one card, hairline-ruled rows, the row is
// the control — because the two are the same kind of index. Expansion is in
// place rather than a detail column: on a phone the list is the whole screen, so
// a master–detail split would mean navigating away from what you just tapped.
//
// Why the shapes below are re-declared instead of imported: `contract.ts` lives
// in the store's own app, and the gateway must not depend on that checkout
// (nor this bundle on server code). They are structural copies of
// `ProjectFleetView` v1 — see ~/projects/etch/contract.ts.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderTree,
  MoreVertical,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import StatusTabs from '../components/StatusTabs';
import { bucketOf, compareActivity, countBuckets, projectActivity, type Bucket } from '../lib/activity';
import { formatAgo, useNow } from '../hooks/useFleet';
import { useSessionsSummary, type SessionSummary } from '../hooks/useSessionsSummary';
import { useNav } from '../hooks/useNav';
import { lookupDirs, splitDirPath } from '../lib/dirCache';
import ProjectDetail, { type Tab } from './ProjectDetail';
import MachineDot from '../components/MachineDot';
import MachineStatusDot from '../components/MachineStatusDot';
import { IndexSkeleton, ProjectPageSkeleton } from '../components/Skeletons';
import { machineOptionLabel, useMachineLiveness } from '../hooks/useMachineLiveness';
import { useLiveMachines } from '../hooks/useLiveMachines';
import { livenessByKey } from '../lib/machineStatus';
import { useMachineColors } from '../hooks/useMachineColors';
import { PageHeader } from '../components/shell/PageHeader';
import { defaultSpace } from '../lib/spaces';
import { machinesOnRecord } from '../lib/machinesInUse';
import { cn } from '../lib/utils';

// ── the wire shapes we read (subset of contract.ts) ───────────────────

interface RunSummary {
  id: string;
  state: string;
  argv: string[];
  exitCode: number | null;
}

interface WorkspaceSummary {
  id: string;
  machineId: string;
  branch: string;
  state: string;
  /** Absolute checkout on `machineId`; a session started here is opened in it. */
  path: string | null;
  /** What this space is for, in the owner's words. Optional, and often absent. */
  note: string | null;
  /**
   * The one space a session starts in, marked by the store. Absent from an older
   * store: `lib/spaces.ts` then falls back to the newest, which is what this
   * field meant before it was a choice.
   */
  isDefault: boolean;
  /** Epoch ms. The newest workspace is the one a new session prefers. */
  createdAt: number | null;
  lastSeenAt: number | null;
  run: RunSummary | null;
}

/**
 * A gateway machine, with the id the store knows it by. Projects and
 * workspaces speak watchtower ids (`vps`, `machine-a`); sessions and the compose
 * form speak gateway ids (`local`, `pop`). `watchtower_id` is the only bridge
 * between the two, and passing one where the other is expected names a machine
 * that does not exist.
 */
interface MachineSummary {
  id: string;
  label: string;
  /** The machine's id in the store. Read from the machine row's `watchtower_id` key, below. */
  storeId: string | null;
}

interface Rejection {
  machineId: string;
  reason: string;
}

/**
 * One row of a project's meta — a note, a link or an image, in one shape.
 *
 * One table with a `type` on each row (schema v8), so the details tab is a few
 * views of one list rather than one list per kind, each free to be missing
 * something. Metadata only: an image's bytes are fetched from its own URL by the
 * `<img>` that shows it, so a project list never downloads a screenshot.
 *
 * `group` (v12) is the images card's entry — the note above a set of pictures,
 * which name it in `groupId`. It is a row like the others and must survive this
 * parse: a type dropped here is a note nobody can see, and the pictures would
 * read as theirs alone.
 *
 * Parsed tolerantly like everything else here — an older store omits `meta`,
 * which must read as "none", not as an error.
 */
interface ProjectMetaRow {
  id: string;
  type: 'note' | 'link' | 'image' | 'group';
  label: string | null;
  body: string | null;
  /** Image only: the entry it belongs to; null/absent is a lone picture. */
  groupId: string | null;
  mime: string | null;
  bytes: number | null;
  createdAt: number | null;
}

interface ProjectLinkRow {
  id: string;
  label: string;
  url: string;
  createdAt: number | null;
}

interface ProjectImageRow {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: number | null;
}

interface ProjectRow {
  id: string;
  name: string;
  repo: string | null;
  defaultBranch: string;
  state: string;
  /** 'repo' | 'workspace' — what the project's copy is anchored to. */
  anchor: string;
  /** The paragraph that explains the project; markdown, or null. */
  notes: string | null;
  /** When the project's own record was written and last edited, from the store. */
  createdAt: number | null;
  updatedAt: number | null;
  needs: string[];
  /** Everything the details tab carries besides the record: notes, links, images. */
  meta: ProjectMetaRow[];
  /** Derived from `meta` by the store, and kept for a store that predates it. */
  links: ProjectLinkRow[];
  images: ProjectImageRow[];
  workspaces: WorkspaceSummary[];
  placement: { ranked: string[]; rejected: Rejection[] };
  /**
   * The placement policy. Kept because two of its fields are facts about the
   * project rather than routing: `prefer` is the default machine the details tab
   * lists beside the spaces, and `require`/`forbid` are carried back untouched
   * when that form writes a new default.
   */
  policy?: { prefer: string[]; require: string[]; forbid: string[] };
}

/**
 * A response we could not use, with the one distinction the view makes: was the
 * watchtower itself missing (the 502 the gateway sends), or something else.
 */
class ProjectsError extends Error {
  readonly unreachable: boolean;

  constructor(message: string, unreachable: boolean) {
    super(message);
    this.name = 'ProjectsError';
    this.unreachable = unreachable;
  }
}

const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const asNullableString = (value: unknown): string | null => {
  const text = asString(value);
  return text.length > 0 ? text : null;
};

/**
 * Everything below is tolerant on purpose. The payload comes from another
 * process that can be a version ahead of (or behind) this build, and a missing
 * `placement` or a `workspaces: null` must degrade to "nothing to show" rather
 * than throw inside render — an error card is a worse answer than a row that
 * says less.
 */
function toRun(value: unknown): RunSummary | null {
  const run = asRecord(value);
  if (!run) return null;
  return {
    id: asString(run.id),
    state: asString(run.state, 'unknown'),
    argv: asStringArray(run.argv),
    exitCode: typeof run.exitCode === 'number' ? run.exitCode : null,
  };
}

/**
 * Two entries with the same id — or two with no id at all — would become one
 * React key for two rows, and a row's own toggle would then land on a different
 * project than the one it shows. The app has paid for that once already in the
 * sessions list, so ids are made unique here rather than trusted.
 */
function uniqueId(wanted: string, seen: Set<string>): string {
  let id = wanted;
  let n = 1;
  while (seen.has(id)) id = `${wanted}#${++n}`;
  seen.add(id);
  return id;
}

function toWorkspace(value: unknown): WorkspaceSummary | null {
  const workspace = asRecord(value);
  if (!workspace) return null;
  const id = asString(workspace.id);
  const machineId = asString(workspace.machineId);
  if (!id && !machineId) return null;
  return {
    id: id || `${machineId}:${asString(workspace.branch)}`,
    machineId: machineId || 'unknown machine',
    branch: asString(workspace.branch, '—'),
    state: asString(workspace.state, 'unknown'),
    path: asNullableString(workspace.path),
    // `== null` on purpose: an older store omits `note` entirely, which is "no
    // note", never a rendering failure.
    note: asNullableString(workspace.note),
    isDefault: workspace.isDefault === true,
    createdAt: asNumber(workspace.createdAt),
    lastSeenAt: asNumber(workspace.lastSeenAt),
    run: toRun(workspace.run),
  };
}

function toMachine(value: unknown): MachineSummary | null {
  const machine = asRecord(value);
  if (!machine) return null;
  const id = asString(machine.id);
  if (!id) return null;
  return {
    id,
    label: asString(machine.label) || id,
    // `watchtower_id` is the key `/api/machines` returns — the machine table's
    // column name, which the gateway keeps (storage, not vocabulary). The value
    // is this machine's id in the store, so it is `storeId` everywhere in here.
    storeId: asNullableString(machine.watchtower_id),
  };
}

function toLink(value: unknown): ProjectLinkRow | null {
  const link = asRecord(value);
  if (!link) return null;
  const url = asString(link.url);
  if (!url) return null;
  return {
    id: asString(link.id) || url,
    label: asString(link.label) || url,
    url,
    createdAt: asNumber(link.createdAt),
  };
}

function toMeta(value: unknown): ProjectMetaRow | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id);
  const type = asString(row.type);
  if (!id || (type !== 'note' && type !== 'link' && type !== 'image' && type !== 'group')) return null;
  return {
    id,
    type,
    label: asNullableString(row.label),
    body: asNullableString(row.body),
    // Absent on a store that predates entries: a lone picture, never an error.
    groupId: asNullableString(row.groupId),
    mime: asNullableString(row.mime),
    bytes: asNumber(row.bytes),
    createdAt: asNumber(row.createdAt),
  };
}

function toImage(value: unknown): ProjectImageRow | null {
  const image = asRecord(value);
  if (!image) return null;
  const id = asString(image.id);
  if (!id) return null;
  return {
    id,
    name: asString(image.name) || 'image',
    mime: asString(image.mime, 'image/png'),
    bytes: asNumber(image.bytes) ?? 0,
    createdAt: asNumber(image.createdAt),
  };
}

function toProject(value: unknown): ProjectRow | null {
  const project = asRecord(value);
  if (!project) return null;
  const name = asString(project.name) || asString(project.id);
  if (!name) return null;

  const placement = asRecord(project.placement);
  const rejected = Array.isArray(placement?.rejected)
    ? placement.rejected
        .map((entry) => {
          const row = asRecord(entry);
          if (!row) return null;
          return {
            machineId: asString(row.machineId, 'unknown machine'),
            reason: asString(row.reason, 'no reason given'),
          };
        })
        .filter((entry): entry is Rejection => entry !== null)
    : [];

  return {
    id: asString(project.id) || name,
    name,
    // A repo-less project has no repo: `null`, not an em dash, so a link is never
    // rendered to nowhere and the page can say "none yet".
    repo: typeof project.repo === 'string' && project.repo.trim() ? project.repo.trim() : null,
    defaultBranch: asString(project.defaultBranch, 'main'),
    state: asString(project.state, 'unknown'),
    anchor: asString(project.anchor, 'repo'),
    // '' and null both mean "no notes": the details tab shows one empty state.
    notes: asNullableString(project.notes),
    // Read for the tab a project belongs in: creating or editing one is activity.
    createdAt: asNumber(project.createdAt),
    updatedAt: asNumber(project.updatedAt),
    needs: asStringArray(project.needs),
    // One list, three types. `links`/`images`/`notes` are the shapes a store that
    // predates the table sends; the details tab reads `meta` and is handed an
    // empty list when there is none, which is what "none" looks like.
    meta: Array.isArray(project.meta)
      ? project.meta.map(toMeta).filter((row): row is ProjectMetaRow => row !== null)
      : [],
    links: Array.isArray(project.links)
      ? project.links.map(toLink).filter((link): link is ProjectLinkRow => link !== null)
      : [],
    images: Array.isArray(project.images)
      ? project.images.map(toImage).filter((image): image is ProjectImageRow => image !== null)
      : [],
    workspaces: Array.isArray(project.workspaces)
      ? project.workspaces.map(toWorkspace).filter((workspace): workspace is WorkspaceSummary => workspace !== null)
      : [],
    placement: { ranked: asStringArray(placement?.ranked), rejected },
    // `policy` is on the contract but a store may hand back an older shape: an
    // absent policy is "no default machine", never an error.
    policy: {
      prefer: asStringArray(asRecord(project.policy)?.prefer),
      require: asStringArray(asRecord(project.policy)?.require),
      forbid: asStringArray(asRecord(project.policy)?.forbid),
    },
  };
}

async function fetchProjects(signal: AbortSignal): Promise<ProjectRow[]> {
  const res = await fetch('/api/projects', { headers: { accept: 'application/json' }, signal });

  if (!res.ok) {
    // The gateway's 502 carries `{error, detail}`; anything else may not carry
    // JSON at all, and the status is then the whole story.
    let detail = `${res.status} ${res.statusText}`.trim();
    let unreachable = false;
    try {
      const body = asRecord(await res.json());
      if (typeof body?.detail === 'string' && body.detail) detail = body.detail;
      unreachable = body?.error === 'store_unreachable';
    } catch {
      /* a body that is not JSON is already described by the status */
    }
    throw new ProjectsError(detail, unreachable);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ProjectsError('/api/projects did not return JSON', false);
  }
  if (!Array.isArray(body)) {
    throw new ProjectsError('/api/projects did not return a list of projects', false);
  }

  const seenProjects = new Set<string>();
  const rows: ProjectRow[] = [];
  for (const entry of body) {
    const project = toProject(entry);
    if (!project) continue;
    const seenWorkspaces = new Set<string>();
    rows.push({
      ...project,
      id: uniqueId(project.id, seenProjects),
      workspaces: project.workspaces.map((workspace) => ({
        ...workspace,
        id: uniqueId(workspace.id, seenWorkspaces),
      })),
    });
  }
  return rows;
}


async function fetchMachines(signal: AbortSignal): Promise<MachineSummary[]> {
  const res = await fetch('/api/machines', { headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error('/api/machines did not return JSON');
  }
  if (!Array.isArray(body)) {
    throw new Error('/api/machines did not return a list of machines');
  }

  const rows: MachineSummary[] = [];
  for (const entry of body) {
    const machine = toMachine(entry);
    if (machine) rows.push(machine);
  }
  return rows;
}

// ── presentation helpers ──────────────────────────────────────────────

/**
 * Project status, from the two things the payload actually knows: whether the
 * project is archived, and whether any workspace is live right now. An active
 * project with no live workspace is a *warning* dot, not a red one — before the
 * move task exists, that is the normal state of every project.
 */
function projectDot(project: ProjectRow): string {
  if (project.state === 'archived') return 'unknown';
  return project.workspaces.some((workspace) => workspace.state === 'live') ? 'up' : 'starting';
}

const WORKSPACE_DOT: Record<string, string> = {
  provisioning: 'starting',
  live: 'up',
  draining: 'starting',
  archived: 'unknown',
};

const RUN_DOT: Record<string, string> = {
  starting: 'starting',
  running: 'up',
  exited: 'unknown',
  lost: 'down',
};

// Same three-way reading as the sessions list: amber while it is coming up, green
// while an agent is alive, red when creation failed, grey once it is closed.
const SESSION_DOT: Record<string, string> = {
  pending: 'starting',
  created: 'starting',
  running: 'up',
  failed: 'down',
  closed: 'unknown',
};

/**
 * The one pill in the app: padding, 10px, and a hue that survives a 10px label.
 * `state-ink-*` is the same colour mix the session pill uses, so a project's
 * states read as the same family of states — and the class names stay literals,
 * because Tailwind only emits what it can see in the source.
 */
const PILL = 'rounded-full border px-2 py-0.5 text-[0.625rem] font-medium';
const PILL_NEUTRAL = 'border-border bg-muted/40 text-muted-foreground';
const PILL_LIVE = 'border-success/50 bg-success/15 state-ink-running';
const PILL_PENDING = 'border-warning/50 bg-warning/15 state-ink-pending';
const PILL_LOST = 'border-destructive/50 bg-destructive/15 state-ink-failed';

function workspacePill(state: string): string {
  if (state === 'live') return PILL_LIVE;
  if (state === 'provisioning' || state === 'draining') return PILL_PENDING;
  return PILL_NEUTRAL;
}

function runPill(state: string): string {
  if (state === 'running') return PILL_LIVE;
  if (state === 'starting') return PILL_PENDING;
  if (state === 'lost') return PILL_LOST;
  return PILL_NEUTRAL;
}

// `inline-flex` + `gap-1`, because a chip now carries its machine's colour dot
// as its first child: in an inline box the dot and the id would sit on the
// text's baseline with no space between them. The `+N` overflow chip has no dot
// and is unaffected — a flex row with one child is the same picture.
const MACHINE_CHIP =
  'inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 font-mono text-[0.625rem] text-muted-foreground';

/**
 * The compose card's field pair, copied from the session form rather than
 * imported: `Field` and `inputClass` are local to SessionsView, and one form's
 * layout is not worth an export. A filled field, not a bordered box — on a card,
 * `bg-muted` gives the row its shape without a second rule competing with the
 * card's own border.
 */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

const inputClass =
  'min-h-9 w-full rounded-md border border-input bg-muted px-3 text-sm outline-none focus:ring-1 focus:ring-ring';

function expandedId(projectId: string): string {
  return `project-detail-${projectId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

/**
 * Where a session started from a project should open.
 *
 * The project's default space wins: it is the folder the project is actually
 * living in, and its `machineId` is a *watchtower* id that must be translated
 * through `watchtower_id` before the form — or the gateway — sees it. The rest
 * of the spaces follow, newest first, because a space on a machine this gateway
 * cannot see is still no reason to refuse the one that it can. Without a space
 * the project's first-ranked machine is used, with the home folder, because a
 * placement says nothing about a checkout path. An unmapped id is never passed
 * on: `null` means "let the form ask", which is a question the reader can
 * answer, unlike a machine the gateway has never heard of.
 */
function newSessionTarget(
  project: ProjectRow,
  machineByStoreId: Map<string, MachineSummary>,
): { machineId: string | null; cwd: string | null } {
  const primary = defaultSpace(project.workspaces);
  const ordered = [
    ...(primary ? [primary] : []),
    ...[...project.workspaces]
      .sort((a, b) => (b.createdAt ?? b.lastSeenAt ?? 0) - (a.createdAt ?? a.lastSeenAt ?? 0))
      .filter((space) => space.id !== primary?.id),
  ];
  for (const workspace of ordered) {
    const machine = machineByStoreId.get(workspace.machineId);
    if (!machine) continue;
    return { machineId: machine.id, cwd: workspace.path };
  }

  const ranked = project.placement.ranked[0];
  const machine = ranked ? machineByStoreId.get(ranked) : undefined;
  if (machine) return { machineId: machine.id, cwd: '~' };
  return { machineId: null, cwd: null };
}

// ── navigating to the compose form ────────────────────────────────────

/**
 * View state lives in the URL (`useNav`), and `setMany` composes the correct
 * route path and search params in one call. A "new session from here" click
 * sets tab, project, compose flag, machine and folder together so Back returns
 * to the project list instead of to a half-written form.
 */



/**
 * The tab the project URL names.
 *
 * One function, not two copies of a five-way comparison: the page and its
 * skeleton both need it, and they must agree or a cold load lands on a tab the
 * data then renders differently. The bare index is the sessions page — the tab
 * bar leads with Sessions and that is where the work is — and an unknown
 * segment (an older link, a tab this build does not have) falls back to it
 * rather than to a guess.
 */
const PROJECT_TABS: readonly Tab[] = ['details', 'board', 'sessions', 'workspaces', 'custodian'];

function projectTab(ptab: string | null): Tab {
  return ptab && (PROJECT_TABS as readonly string[]).includes(ptab) ? (ptab as Tab) : 'sessions';
}

// ── the view ──────────────────────────────────────────────────────────

export default function ProjectsView() {
  const projects = useQuery({
    // Not `['fleet']`: this is a second upstream with its own failures, and the
    // fleet's invalidation signal must not refetch it (or vice versa).
    queryKey: ['projects'],
    queryFn: ({ signal }) => fetchProjects(signal),
    // The watchtower is not always running on the host the gateway is on, and
    // three retries before saying so is three seconds of a screen that could
    // already have explained itself.
    retry: false,
    refetchInterval: 30_000,
  });

  // The sessions this project list points into. A failure here is deliberately
  // quiet — see the panel below — so it cannot take the project card with it.
  // Its own key: this query maps rows down to the summary shape the project list
  // needs, and sharing `['sessions']` with SessionsView meant whichever fetched
  // last decided what the other saw — a chat then opened without its `kind`.
  // Shared with the sidebar (`useSessionsSummary`): both rank projects by when
  // they were last used, and two reads of the same key cannot disagree.
  const sessions = useSessionsSummary();

  // Read for two things only: a session's machine label, and the watchtower id
  // that turns a project's machine into a machine the compose form can use.
  const machines = useQuery({
    queryKey: ['machines'],
    queryFn: ({ signal }) => fetchMachines(signal),
    retry: false,
    refetchInterval: 60_000,
  });

  const nav = useNav();
  // The create form names a machine that will hold the only copy of a repo-less
  // project, so an offline one has to say so before it is chosen.
  const liveness = useMachineLiveness();
  // ...and the same fleet read again, as the alias-aware map a badge asks with
  // (`livenessByKey`): a picker is keyed by this gateway's id and carries the
  // core's state word, while a row's chips are labelled with the store id. Both
  // readers share one query key, so this costs no request of its own, and one
  // `MachineStatusDot` answers for both this index and the project page.
  const fleet = useLiveMachines();
  const fleetLiveness = useMemo(
    () =>
      fleet.data
        ? livenessByKey(
            fleet.data.machines.map((machine) => ({
              id: machine.id,
              storeId: machine.store_id ?? null,
              coreName: machine.core_name ?? null,
              reachable: machine.reachable,
            })),
          )
        : null,
    [fleet.data],
  );
  // One colour per machine, from the same fleet read: a row's dot says which
  // machine the project lives on, in the colours the machines page teaches.
  const colors = useMachineColors();
  const setMany = nav.setMany;
  const projectParam = nav.project;
  const ptab = nav.ptab;
  const client = useQueryClient();
  const rows = projects.data ?? [];

  // Which of the three tabs is open. Local state, not the URL: it is a view of
  // one page, like the tabs inside a project (`?ptab=` exists only because those
  // are routes), and there is no reason to make `/projects?bucket=archived` a
  // link someone can be sent to.
  const [bucket, setBucket] = useState<Bucket>('active');

  /**
   * Archiving — the only write this view makes to a project that already exists.
   *
   * It is a flag on the project's record, not a shutdown: nothing is stopped and
   * nothing is deleted, which is why the same button restores it and why it needs
   * no confirmation step. The store is the one that says what the project became,
   * so the answer is checked instead of assumed: a store too old for this write
   * (or one that answered 200 and changed nothing) must not leave the reader
   * looking at a tab that disagrees with the truth.
   */
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const archive = useMutation({
    mutationFn: async ({ id, archived }: { id: string; archived: boolean }) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ state: archived ? 'archived' : 'active' }),
      });
      const body = asRecord(await res.json().catch(() => null));
      if (!res.ok) {
        const said =
          (typeof body?.detail === 'string' && body.detail) ||
          (typeof body?.error === 'string' && body.error) ||
          '';
        throw new Error(said || `${res.status} ${res.statusText}`.trim());
      }
      const wanted = archived ? 'archived' : 'active';
      if (asString(body?.state, '') !== wanted) {
        throw new Error(`the store answered 200 but the project is still "${asString(body?.state, 'unreported')}"`);
      }
    },
    onSuccess: () => {
      setArchiveError(null);
      // Prefix match, so this also invalidates `['projects','nav']` — the sidebar
      // and the sessions page read the same flag.
      void client.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: (error) => setArchiveError(error instanceof Error ? error.message : String(error)),
  });

  /**
   * Renaming, the one write that changes the project's own label.
   *
   * It is safe to be a one-column PATCH because the id is assigned rather than
   * derived: the URL, the board's cards, the workspaces and every session still
   * point at *this* project afterwards. The answer is checked against what was
   * asked for, the same way the archive toggle checks `state` — a store that
   * answered 200 without renaming must not leave the header claiming it did.
   *
   * The session rows keep a `project_name` snapshot, and the gateway rewrites it
   * from this same answer, so `['sessions']` is invalidated too: the sessions
   * page groups by that label and would otherwise show the old name until the
   * next poll.
   */
  const rename = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const wanted = name.trim();
      const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: wanted }),
      });
      // A gateway behind Cloudflare that is down answers with an HTML page;
      // `res.json()` on that is a stack trace instead of a sentence.
      const body = asRecord(await res.json().catch(() => null));
      if (!res.ok) {
        const said =
          (typeof body?.detail === 'string' && body.detail) ||
          (typeof body?.error === 'string' && body.error) ||
          '';
        throw new Error(said || `${res.status} ${res.statusText}`.trim());
      }
      if (asString(body?.name, '') !== wanted) {
        throw new Error(`the store answered 200 but the project is called "${asString(body?.name, 'unreported')}"`);
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['sessions'] });
    },
  });

  // The compose form. All controlled and all local: nothing is half-saved, so
  // closing it is the same as clearing it.
  // Compute defaults for workspace-anchored creation. The core's own machine
  // (the host) is the default; the path is ~/projects/<slug>.
  // This used once, when the form toggles to workspace mode.
  const defaultMachineId = useMemo(() => {
    const first = (machines.data ?? []).find((m) => m.storeId !== null)?.storeId ?? null;
    // Fall back to any machine that has no watchtower id — likely the host itself.
    return first ?? (machines.data ?? [])[0]?.storeId ?? 'vps';
  }, [machines.data]);

  const [formOpen, setFormOpen] = useState(false);
  // The header's two answers (create, refresh) live behind one vertical ⋯ below
  // `lg`, the same shape the project page's own header uses at that width. Local
  // state because it is a disclosure, not a place.
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  // One dismissal rule, the same one the project's header menu and the
  // custodian's ⋯ use: a press outside the menu, or Escape, closes it.
  useEffect(() => {
    if (!actionsOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!actionsRef.current?.contains(event.target as Node)) setActionsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActionsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [actionsOpen]);
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  // 'repo'   — a GitHub repo you already know the name of
  // 'folder' — an existing checkout: pick machine + folder, detect the repo
  // 'new'    — nothing yet: an empty folder, promoted later by a bootstrap card
  const [mode, setMode] = useState<'repo' | 'folder' | 'new'>('repo');
  const [detected, setDetected] = useState<{ repo: string | null; branch: string | null; path: string } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [dirDirs, setDirDirs] = useState<{ name: string; path: string }[]>([]);
  const [dirChildren, setDirChildren] = useState<{ name: string; path: string }[]>([]);
  const [branch, setBranch] = useState('');
  const [machineId, setMachineId] = useState(defaultMachineId);
  const [cwd, setCwd] = useState('');
  const [prefer, setPrefer] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // The form speaks the registry's machine ids; `/api/dirs` and `/api/git/detect`
  // speak this gateway's. The bridge is `watchtower_id` — the same trap that made
  // the first repo-less create answer `unknown_machine "vps"`.
  const gatewayMachineId = useMemo(() => {
    const row = (machines.data ?? []).find((m) => m.storeId === machineId);
    return row?.id ?? null;
  }, [machines.data, machineId]);

  // The only machines a policy can name: the ones the store knows by id.
  // A gateway machine without a `watchtower_id` cannot be preferred, so it is
  // not offered — a chip that can never be honoured is a lie with a tap target.
  const preferChoices = useMemo(() => {
    const byStoreId = new Map<string, string>();
    for (const machine of machines.data ?? []) {
      if (machine.storeId && !byStoreId.has(machine.storeId)) {
        byStoreId.set(machine.storeId, machine.label);
      }
    }
    return [...byStoreId].map(([id, label]) => ({ id, label }));
  }, [machines.data]);

  const togglePrefer = (storeId: string) => {
    setPrefer((current) =>
      current.includes(storeId)
        ? current.filter((id) => id !== storeId)
        : [...current, storeId],
    );
  };

  // Autocomplete as you type, and the folder's children underneath it — the same
  // two reads the session compose form uses, so a path that works there works
  // here.
  useEffect(() => {
    if (mode !== 'folder' || !gatewayMachineId) return;
    const { dir, prefix } = splitDirPath(cwd);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void lookupDirs(gatewayMachineId, dir)
        .then(({ entries }) => {
          if (cancelled) return;
          setDirDirs(entries.filter((entry) => entry.name.startsWith(prefix)));
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, machineId, cwd]);

  useEffect(() => {
    if (mode !== 'folder' || !cwd.endsWith('/') || !gatewayMachineId) {
      setDirChildren([]);
      return;
    }
    let cancelled = false;
    void lookupDirs(gatewayMachineId, cwd.replace(/\/+$/, '') || '/')
      .then(({ entries }) => {
        if (!cancelled) setDirChildren(entries);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mode, machineId, cwd]);

  const detectRepo = async (path: string) => {
    setDetecting(true);
    setDetected(null);
    try {
      const res = await fetch('/api/git/detect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ machineId: gatewayMachineId, path }),
      });
      const body = (await res.json()) as { ok?: boolean; repo?: string | null; branch?: string | null; path?: string; detail?: string; error?: string };
      if (!res.ok || !body.ok) {
        setCreateError(body.detail ?? body.error ?? 'could not read that folder');
        return;
      }
      setDetected({ repo: body.repo ?? null, branch: body.branch ?? null, path: body.path ?? path });
      if (body.branch) setBranch(body.branch);
      // Naming a project after its folder is one less field to type; a name the
      // reader already typed is never overwritten.
      if (!name.trim()) {
        const base = (body.path ?? path).replace(/\/+$/, '').split('/').pop();
        if (base) setName(base);
      }
      if (!body.repo) setCreateError('that folder is not a git checkout — pick another, or use "new folder"');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  };

  const closeForm = () => {
    setFormOpen(false);
    setName('');
    setRepo('');
    setMode('repo');
    setDetected(null);
    setDirDirs([]);
    setDirChildren([]);
    setBranch('');
    setMachineId(defaultMachineId);
    setCwd('');
    setPrefer([]);
    setNotes('');
    setCreateError(null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating || !name.trim()) return;
    if (mode === 'repo' && !repo.trim()) return;
    if (mode === 'folder' && !cwd.trim()) return;
    setCreateError(null);
    setCreating(true);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
      };
      if (mode === 'repo') {
        body.repo = repo.trim();
        body.policy = { prefer, require: [], forbid: [] };
        if (branch.trim()) body.defaultBranch = branch.trim();
      } else if (mode === 'folder') {
        // An existing checkout: the repo is read from the folder, and the folder
        // is recorded as the first placement so it never has to be re-derived.
        const target = detected?.path ?? cwd.replace(/\/+$/, '');
        body.repo = (detected?.repo ?? '').trim();
        body.machineId = machineId;
        body.path = target;
        if (branch.trim()) body.defaultBranch = branch.trim();
      } else {
        // Workspace-anchored: send machineId and path; repo is absent
        body.machineId = machineId;
        body.path = cwd.trim() || undefined; // omit if empty → server defaults
      }
      if (notes.trim()) body.notes = notes.trim();

      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });

      if (res.status === 201) {
        // Enter the project you just made: the list is for finding one, and a
        // create is the one moment you know exactly which one you want.
        const created = (await res.json().catch(() => null)) as { id?: string; name?: string } | null;
        closeForm();
        await client.invalidateQueries({ queryKey: ['projects'] });
        if (created?.id) {
          setMany({ tab: 'projects', project: created.id, projectName: created.name ?? null, session: null });
        }
        return;
      }

      let detail = `${res.status} ${res.statusText}`.trim();
      try {
        const answered = asRecord(await res.json());
        const said =
          (typeof answered?.detail === 'string' && answered.detail) ||
          (typeof answered?.error === 'string' && answered.error) ||
          '';
        if (said) detail = said;
      } catch {
        /* a body that is not JSON is already described by the status */
      }
      setCreateError(detail);
    } catch {
      setCreateError('could not reach the gateway');
    } finally {
      setCreating(false);
    }
  };

  const machineById = useMemo(
    () => new Map((machines.data ?? []).map((machine) => [machine.id, machine])),
    [machines.data],
  );
  const machineByStoreId = useMemo(() => {
    const map = new Map<string, MachineSummary>();
    for (const machine of machines.data ?? []) {
      if (machine.storeId) map.set(machine.storeId, machine);
    }
    return map;
  }, [machines.data]);
  const sessionsByProject = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const session of sessions.data ?? []) {
      if (!session.project_id) continue;
      const list = map.get(session.project_id);
      if (list) list.push(session);
      else map.set(session.project_id, [session]);
    }
    return map;
  }, [sessions.data]);
  // One clock for every "12s ago", so the rows agree with each other.
  const now = useNow();

  const startInProject = (project: ProjectRow) => {
    const target = newSessionTarget(project, machineByStoreId);
    setMany({
      tab: 'sessions',
      // The compose form lives on the global sessions route today; the project
      // travels as `ctxProject` so the created session is filed under it.
      // Moving the form under /projects/<id>/sessions is the next step.
      project: null,
      ptab: null,
      projectName: project.name,
      ctxProject: project.id,
      ctxProjectName: project.name,
      compose: '1',
      // The index's own way in makes a pi session; a shell from here would have
      // no project view to open it from. Cleared explicitly so a `kind` left in
      // the URL by the project page's menu cannot travel into this form.
      kind: null,
      // A session created here also closes back to this project, not to the
      // picker: it belongs to the project you were looking at.
      from: 'project',
      fromProject: project.id,
      fromProjectName: project.name,
      // Null removes the parameter: an unmapped machine must be asked for, not
      // guessed, and a session id left in the URL would open a chat over the form.
      // `ctxMachine` is the compose form's target — the form's own context, like
      // `ctxProject` — and it is cleared with the rest of the prefill.
      ctxMachine: target.machineId,
      cwd: target.cwd,
      session: null,
    });
  };

  // `?project=` is the page you are on, so a refresh or a shared link returns to
  // it. A project that disappears upstream resolves to null and the list shows
  // instead of a detail page about an id that no longer exists.
  const open = useMemo(
    () => (projectParam ? (rows.find((project) => project.id === projectParam) ?? null) : null),
    [rows, projectParam],
  );

  // An archive failure belongs to the project it was about: opening another one
  // must not show the last project's complaint under this one's header. Declared
  // above the early return below, because hooks cannot be conditional.
  useEffect(() => setArchiveError(null), [projectParam]);

  const detail =
    projects.error instanceof Error
      ? projects.error.message
      : projects.error
        ? String(projects.error)
        : '';
  // A 502 names the watchtower; every other failure gets its own words, so the
  // card is never a lie about which process is missing.
  const unreachable = projects.error instanceof ProjectsError ? projects.error.unreachable : false;
  const liveCount = rows.filter((project) => projectDot(project) === 'up').length;

  /**
   * The index, split into the three tabs and ordered inside each of them.
   *
   * "Active" is read from what actually moves: a running session leads, then the
   * newest `last_seen` of this project's sessions and the newest workspace touch.
   * Watchtower's own `updatedAt` is project-edit time — starting a session or
   * moving a card does not bump it — so on its own it would sort by "when you
   * last renamed something", which is not the question. It is not ignored
   * either: creating, renaming or promoting a project *is* activity, and a
   * project made a minute ago has nothing else to point at.
   *
   * Which tab a row lands in lives in `lib/activity.ts`, because the sessions
   * list answers the same question and the two pages must agree on the answer.
   */
  const ranked = useMemo(
    () =>
      rows
        .map((project) => {
          const activity = projectActivity({
            ...project,
            sessions: sessionsByProject.get(project.id) ?? [],
          });
          return {
            project,
            activity,
            bucket: bucketOf(activity, now, project.state === 'archived'),
          };
        })
        .sort(
          (a, b) =>
            compareActivity(a.activity, b.activity) || a.project.name.localeCompare(b.project.name),
        ),
    [rows, sessionsByProject, now],
  );

  // A count is a claim about the world, so it is only printed once the read that
  // produced it has landed — the same rule the empty states follow.
  const counts = projects.isPending ? null : countBuckets(ranked);
  const visible = ranked.filter((row) => row.bucket === bucket);

  // A project URL keeps its own shape while the first read is in flight. The tab
  // is already in the URL, so the skeleton can be the page the reader asked for;
  // rendering the index here instead made `/projects/<id>/workspaces` flash a
  // list, and a list is not a placeholder for a project — it is a different page.
  if (!open && projectParam && projects.isPending) {
    return (
      <ProjectPageSkeleton tab={projectTab(ptab)} />
    );
  }

  // One project is a page, not a panel: the board needs the width, and a card is
  // reached by opening the project rather than by scanning an accordion.
  if (open) {
    return (
      <ProjectDetail
        project={open}
        sessions={sessionsByProject.get(open.id) ?? []}
        machineById={machineById}
        machineByStoreId={machineByStoreId}
        onOpenSession={(session) =>
          setMany({
            tab: 'sessions',
            session: session.id,
            // Project-scoped, so the canonical URL is /projects/<id>/sessions/<sid>.
            project: open.id,
            ptab: 'sessions',
            // The compose form has been consumed either way: leaving `compose=1`
            // in the search would reopen it on the way back from the chat, and
            // `kind` and `ctxMachine` are part of that form, not of a chat.
            compose: null,
            kind: null,
            ctxMachine: null,
            // The chat is a detour: closing it comes back here, to this project.
            from: 'project',
            fromProject: open.id,
            fromProjectName: open.name,
          })
        }
        // The header's two ways in. `kind` rides in the URL with `compose=1`
        // because the form is rendered by the route it navigates to, and state
        // held here would not survive that mount.
        onStartSession={(kind) =>
          setMany({
            project: open.id,
            ptab: 'sessions',
            compose: '1',
            kind: kind === 'terminal' ? 'terminal' : null,
          })
        }
        composing={nav.compose === '1'}
        // The menu's choice rides in the URL beside `compose=1`; anything else
        // (an old link, a hand-typed value) is a pi session, which is what this
        // control meant before it had two answers.
        composeKind={nav.kind === 'terminal' ? 'terminal' : 'pi'}
        onCancelCompose={() =>
          setMany({ project: open.id, ptab: 'sessions', compose: null, kind: null, ctxMachine: null })
        }
        tab={projectTab(ptab)}
        onOpenTaskSession={(id) =>
          setMany({
            tab: 'sessions',
            session: id,
            project: open.id,
            ptab: 'sessions',
            // The form that produced this session is done; `compose=1` would
            // bring it back — empty — the next time this page is opened.
            compose: null,
            kind: null,
            ctxMachine: null,
            from: 'project',
            fromProject: open.id,
            fromProjectName: open.name,
          })
        }
        machinesLoading={machines.isPending}
        sessionsLoading={sessions.isPending}
        onArchive={(archived) => archive.mutate({ id: open.id, archived })}
        archiving={archive.isPending}
        archiveError={archiveError}
        onRename={async (name) => {
          await rename.mutateAsync({ id: open.id, name });
        }}
        renaming={rename.isPending}
        now={now}
      />
    );
  }

  return (
    <section className="min-w-0">
      {/* The title keeps this row at every width (`sameRow`): below `lg` the
          page's two actions are one 36 px ⋯, and the project page's heading
          already puts it on the title's row — a phone line spent on a ⋯ is a
          line taken from the list. */}
      <PageHeader
        title="Projects"
        subtitle={liveCount > 0 ? `${liveCount} live · sessions · placement · workspaces · runs` : 'sessions · placement · workspaces · runs'}
        rightClassName="flex items-center gap-1"
        sameRow
      >
        {/* The one write this view has. It sits where the session form's own
            trigger sits, and reads like it: 44px, outlined, toggling to close.
            From `lg` up only — below it the two answers are one ⋯ (see below),
            because a phone's header row is shared with the title. */}
        <button
          type="button"
          onClick={() => (formOpen ? closeForm() : setFormOpen(true))}
          aria-expanded={formOpen}
          title={formOpen ? 'close the form' : 'create a project in the store'}
          className={cn(
            'hidden min-h-11 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs lg:inline-flex',
            formOpen
              ? 'border-border bg-accent text-foreground'
              : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          {formOpen ? (
            <X aria-hidden="true" className="shrink-0" size={13} />
          ) : (
            <Plus aria-hidden="true" className="shrink-0" size={13} />
          )}
          New project
        </button>
        <button
          type="button"
          onClick={() => void projects.refetch()}
          disabled={projects.isFetching}
          aria-label="refresh projects"
          title="read the store again"
          className="hidden min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 lg:inline-flex"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', projects.isFetching && 'animate-spin')} />
        </button>

        {/* Below `lg`: the same two answers in one ⋯, in the title's own row
            (`sameRow`), where the project page's heading puts its own. */}
        <div className="relative shrink-0 lg:hidden" ref={actionsRef}>
          <button
            type="button"
            onClick={() => setActionsOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={actionsOpen}
            aria-label="project actions"
            title="create a project, or read the store again"
            className={cn(
              'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
              actionsOpen && 'bg-accent text-foreground',
            )}
          >
            <MoreVertical aria-hidden="true" size={15} />
          </button>
          {actionsOpen ? (
            /* `popover`, opaque: the menu overlays the page it is on, and it is
               right-aligned because the trigger sits at the row's end. */
            <div
              role="menu"
              aria-label="project actions"
              className="absolute right-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-lg border border-border bg-popover"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActionsOpen(false);
                  if (formOpen) closeForm();
                  else setFormOpen(true);
                }}
                className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60"
              >
                <span className="flex items-center gap-1.5 text-xs text-foreground">
                  {formOpen ? (
                    <X aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                  ) : (
                    <Plus aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                  )}
                  {formOpen ? 'cancel' : 'new project'}
                </span>
                <span className="text-[0.625rem] text-muted-foreground">
                  {formOpen ? 'close the form without creating anything' : 'create a project in the store'}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActionsOpen(false);
                  void projects.refetch();
                }}
                disabled={projects.isFetching}
                className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60 disabled:opacity-50"
              >
                <span className="flex items-center gap-1.5 text-xs text-foreground">
                  <RefreshCw
                    aria-hidden="true"
                    className={cn('h-3 w-3 shrink-0 text-muted-foreground', projects.isFetching && 'animate-spin')}
                  />
                  refresh projects
                </span>
                <span className="text-[0.625rem] text-muted-foreground">read the store again</span>
              </button>
            </div>
          ) : null}
        </div>
      </PageHeader>

      {/* Above the list, in place, like a new session: the row that appears
          after a create lands directly under the form that made it. */}
      {formOpen ? (
        <form
          onSubmit={submit}
          className="fade-in mb-3 flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3"
        >
          <Field label="name">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="etch"
              autoComplete="off"
              autoFocus
              spellCheck={false}
              className={inputClass}
            />
          </Field>
          {/* Three ways a project starts, in the order they usually happen:
              an existing checkout (repo read from it), a repo you name, or
              nothing yet. */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">start from</span>
            {(
              [
                { id: 'folder', label: 'existing folder' },
                { id: 'repo', label: 'repo (GitHub)' },
                { id: 'new', label: 'new folder (no repo yet)' },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={mode === option.id}
                onClick={() => {
                  setMode(option.id);
                  setCreateError(null);
                  setDetected(null);
                }}
                className={cn(
                  'inline-flex min-h-8 items-center rounded-md px-2.5 text-xs',
                  mode === option.id
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          {mode === 'folder' ? (
            <>
              <Field label="machine">
                <select
                  value={machineId}
                  onChange={(event) => {
                    setMachineId(event.target.value);
                    setDetected(null);
                  }}
                  className={cn(inputClass, 'font-mono')}
                >
                  {(machines.data ?? [])
                    .filter((m) => m.storeId !== null)
                    .map((m) => (
                      <option key={m.id} value={m.storeId!}>
                        {machineOptionLabel(m.label, liveness, m.id)}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="folder">
                <input
                  value={cwd}
                  onChange={(event) => {
                    setCwd(event.target.value);
                    setDetected(null);
                  }}
                  placeholder="~/projects/"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'font-mono')}
                />
              </Field>
              {/* Two lists with one job: while the path is half-typed the
                  suggestions complete it; once it ends in `/` those suggestions
                  *are* the folder's children, so only one of them is shown. */}
              {dirDirs.length > 0 && !cwd.endsWith('/') ? (
                <ul className="max-h-40 overflow-y-auto rounded-md border border-border bg-background">
                  {dirDirs.map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        onClick={() => {
                          setCwd(`${entry.path}/`);
                          void detectRepo(entry.path);
                        }}
                        className="flex w-full items-center gap-1.5 px-2 py-1 text-left font-mono text-[0.6875rem] hover:bg-accent"
                      >
                        <FolderTree size={11} className="shrink-0 text-muted-foreground" />
                        {entry.name}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {dirChildren.length > 0 ? (
                <ul className="max-h-40 overflow-y-auto rounded-md border border-dashed border-border px-2 py-1">
                  {dirChildren.map((entry) => (
                    <li key={entry.path} className="font-mono text-[0.6875rem] text-muted-foreground">
                      {entry.name}/
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void detectRepo(cwd.replace(/\/+$/, ''))}
                  disabled={detecting || !cwd.trim()}
                  className="inline-flex min-h-8 items-center rounded-md border border-border px-2.5 text-xs hover:bg-accent disabled:opacity-50"
                >
                  {detecting ? 'reading…' : 'detect repo'}
                </button>
                {detected ? (
                  <span className="min-w-0 truncate font-mono text-[0.6875rem]">
                    {detected.repo ? `${detected.repo} · ${branch || detected.branch || 'main'}` : 'no git repo in that folder'}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}

          {mode === 'repo' ? (
            <>
              <Field label="repo">
                <input
                  value={repo}
                  onChange={(event) => setRepo(event.target.value)}
                  placeholder="owner/name"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'font-mono')}
                />
              </Field>
              <Field label="default branch">
                <input
                  value={branch}
                  onChange={(event) => setBranch(event.target.value)}
                  placeholder="main"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'font-mono')}
                />
              </Field>
              {preferChoices.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">prefer</span>
                  <div className="flex flex-wrap gap-1.5">
                    {preferChoices.map((machine) => {
                      const active = prefer.includes(machine.id);
                      return (
                        <button
                          key={machine.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => togglePrefer(machine.id)}
                          title={machine.id}
                          className={cn(
                            'inline-flex min-h-9 items-center rounded-full border px-3 text-xs',
                            active
                              ? 'border-primary/50 bg-accent text-foreground'
                              : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                          )}
                        >
                          {machine.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </>
          ) : mode === 'new' ? (
            <>
              <p className="text-xs text-muted-foreground">
                A repo-less project lives on one machine only. The checkout is the
                single copy of the work. Provide the machine and path, or leave
                both empty to use the defaults.
              </p>
              <Field label="machine">
                <select
                  value={machineId}
                  onChange={(event) => setMachineId(event.target.value)}
                  className={cn(inputClass, 'font-mono')}
                >
                  {(machines.data ?? []).filter((m) => m.storeId !== null).map((m) => (
                    <option key={m.id} value={m.storeId!}>
                      {machineOptionLabel(m.label, liveness, m.id)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="path">
                <input
                  value={cwd}
                  onChange={(event) => setCwd(event.target.value)}
                  placeholder="~/projects/name"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'font-mono')}
                />
              </Field>
            </>
          ) : null}

          <Field label="notes">
            <input
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="what this is for"
              autoComplete="off"
              className={inputClass}
            />
          </Field>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={creating || !name.trim() || (mode === 'repo' && !repo.trim()) || (mode === 'folder' && !detected?.repo)}
              className="inline-flex min-h-10 flex-1 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {creating ? 'creating…' : 'create project'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="inline-flex min-h-10 items-center justify-center rounded-md border border-border px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Cancel
            </button>
          </div>
          {/* One line, under the fields, and the form stays open: a rejected
              name or a taken one is a correction, not a lost submission. */}
          {createError ? <p className="break-words text-xs text-destructive">{createError}</p> : null}
        </form>
      ) : null}

      {projects.isError ? (
        <div className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-3">
          <p className="flex items-start gap-2 text-xs font-medium text-destructive">
            <AlertTriangle aria-hidden="true" className="mt-px shrink-0" size={14} />
            <span className="min-w-0 break-words">
              {unreachable ? 'the store is not running on this host' : 'projects could not be read'}
            </span>
          </p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{detail || 'no reason reported'}</p>
          {projects.data ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Showing the last reading below; it may be out of date.
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => void projects.refetch()}
            disabled={projects.isFetching}
            // 44px, not the 40px the other text buttons use: this is the one
            // control on the card, and it is the control a thumb reaches for
            // after the section has already told the reader it is broken.
            className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className={cn('shrink-0', projects.isFetching && 'animate-spin')} size={13} />
            Retry
          </button>
        </div>
      ) : null}

      {!projects.isPending && rows.length === 0 && !projects.isError ? (
        <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
          <FolderGit2 className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
          <p className="text-sm">No projects yet.</p>
          <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
            Projects live in the store — this view reads what it reports, and creating one here
            is the only thing it writes, through the gateway.
          </p>
        </div>
      ) : null}

      {/* One index, three tabs: what is moving, what went quiet five days ago, and
          what has been put away. The bar is above the list rather than under the
          header, so the rows underneath are unmistakably the thing it filters. */}
      {rows.length > 0 || projects.isPending ? (
        <StatusTabs
          value={bucket}
          onChange={setBucket}
          counts={counts}
          noun="project"
          label="which projects"
        />
      ) : null}

      {/* The list's placeholder sits where the list sits — under the tab bar it
          filters, in the same card — so the rows that arrive do not push the
          tabs down. */}
      {projects.isPending ? <IndexSkeleton label="reading projects…" rows={3} /> : null}

      {/* An empty tab is a claim, so it says which claim: this one has nothing
          in it, as opposed to the section having nothing in it. */}
      {!projects.isPending && !projects.isError && rows.length > 0 && visible.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
          <p className="text-sm">
            {bucket === 'active'
              ? 'Nothing has moved in the last five days.'
              : bucket === 'stale'
                ? 'No stale projects.'
                : 'Nothing is archived.'}
          </p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
            {bucket === 'active'
              ? 'A session, a workspace touch or an edit counts as activity; everything else is in stale.'
              : bucket === 'stale'
                ? 'Every project has been touched inside five days.'
                : 'Archiving a project keeps it here instead of in the list. It stops nothing and can be undone from the project page.'}
          </p>
        </div>
      ) : null}

      {visible.length > 0 ? (
        <ul className="overflow-hidden rounded-lg border border-border bg-card">
          {visible.map(({ project }) => {
            // Where the project *is*, never where it *may* go. `placement.ranked`
            // is a routing answer — for a permissive policy it is the whole fleet
            // — so a row built from it advertised machines nothing had ever run
            // on. The machines are the ones with a space (a workspace row, the
            // folder the project lives in) plus the one the policy makes the
            // default, which is the same rule the details tab's `machines` facts
            // use (`machinesOnRecord`). One rule, two surfaces, because the row
            // and the project's own record must not disagree about where it is.
            const onRecord = machinesOnRecord(
              project.placement.ranked,
              project.policy?.prefer ?? [],
              project.workspaces,
            );
            // A project can have up to twelve spaces, so the row still cuts the
            // list; the count it does not draw is on-record machines, not the
            // ranking's length.
            const chips = onRecord.slice(0, 4);
            const more = onRecord.length - chips.length;
            const placed = new Set(project.workspaces.map((workspace) => workspace.machineId));
            const projectSessions = sessionsByProject.get(project.id) ?? [];
            // The only thing a session adds to the collapsed row: a live one is
            // worth knowing about without opening the panel. A count was clutter.
            const runningHere = projectSessions.some((session) => session.state === 'running');
            return (
              <li key={project.id} className="border-b border-border/60 last:border-b-0">
                {/* The row is the tap target at 44px, not the 36px list row: on
                    a phone this is the only control in the section, and the
                    chevron says it opens the project. */}
                <button
                  type="button"
                  onClick={() => setMany({ tab: 'projects', project: project.id, projectName: project.name })}
                  className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-accent/50"
                >
                  <span className={cn('dot', `dot-${projectDot(project)}`)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5">
                      <span className="min-w-0 truncate text-sm">{project.name}</span>
                      {project.state === 'archived' ? (
                        <span className={cn(PILL, PILL_NEUTRAL, 'shrink-0')}>archived</span>
                      ) : null}
                      {runningHere ? (
                        <span
                          aria-label="a session here is running"
                          className={cn('dot', 'dot-up')}
                          role="img"
                          title="a session here is running"
                        />
                      ) : null}
                      {project.workspaces.length > 0 ? (
                        <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-muted-foreground">
                          {project.workspaces.length}w
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
                      {project.repo ? (
                        <span className="min-w-0 truncate font-mono text-[0.625rem] text-muted-foreground">
                          {project.repo}
                        </span>
                      ) : (
                        <span className="rounded-full border border-border px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground">
                          no repo
                        </span>
                      )}
                      {chips.map((machineId) => {
                        // A chip is one of two claims, and it says which in its
                        // `title`: a checkout is on this machine, or this is the
                        // machine a session starts on by default. A default with
                        // no space yet therefore carries `· default` instead of
                        // reading as a checkout that is not there.
                        //
                        // The chip keeps the store id (`machine-a`), not the
                        // machine's long label (`machine-a` is lucky; `host.example
                        // (this server)` is not): a row is one line of mono
                        // chips and the label is in the title, the same word the
                        // machines page uses for it.
                        const here = placed.has(machineId);
                        const label = machineByStoreId.get(machineId)?.label ?? machineId;
                        return (
                          <span
                            className={MACHINE_CHIP}
                            key={machineId}
                            title={
                              here
                                ? `${label} — a space here`
                                : `${label} — the default machine, with no space here yet`
                            }
                          >
                            {/* The machine's own colour, inside the badge that
                                names it. It used to lead the meta line as one
                                detached dot for the default space's machine, so
                                a row read `● repo · machine-a · vps` with nothing
                                saying which of the chips that colour belonged
                                to — and a colour that belongs to a machine
                                belongs on the badge carrying its name, the same
                                way the machine card wears its own. One dot per
                                badge, and no dot for a machine this gateway
                                cannot see (`MachineDot` draws nothing for a
                                null colour). */}
                            <MachineDot color={colors.colorFor(machineId)} label={label} />
                            {/* The name and its `· default` footnote are one
                                text node pair, not two flex children: the
                                `gap-1` above is the dot's space, and a chip's
                                own words keep the space they had. */}
                            <span>
                              {machineId}
                              {here ? null : (
                                <span className="text-muted-foreground/70"> · default</span>
                              )}
                            </span>
                            {/* Identity in front (the colour above), state
                                behind: `● machine-b ●` reads "machine-b, and it is
                                up". The same dot the project page's header
                                draws, from the same rule — a row and a page
                                that name one machine must not disagree about
                                whether it answers. */}
                            <MachineStatusDot
                              machineId={machineId}
                              liveness={fleetLiveness}
                              label={label}
                            />
                          </span>
                        );
                      })}
                      {more > 0 ? <span className={MACHINE_CHIP}>+{more}</span> : null}
                      {/* Said only when it is the reason there is nothing to
                          name: no space and no default, and a policy that would
                          accept no machine at all. */}
                      {onRecord.length === 0 && project.placement.ranked.length === 0 ? (
                        <span className="text-[0.625rem] text-muted-foreground">no eligible machine</span>
                      ) : null}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <p className="mt-2 text-xs text-muted-foreground">
        Projects, workspaces and placement live in the store; creating one above and archiving one on its
        page are the only things written from here, and only through the gateway. Starting and stopping a
        workspace is the move task, which does not exist yet.
      </p>
    </section>
  );
}
