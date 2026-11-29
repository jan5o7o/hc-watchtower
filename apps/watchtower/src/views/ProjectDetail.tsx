// One project, as a page.
//
// The list is for scanning; this is where the work is. It opens on the board
// because a task is the unit of work and a session is only what happens when one
// is started — the old accordion put sessions first and the board in a footnote.
//
// Tabs are local state, not URL: switching between board and sessions inside one
// project is not a place you would link someone to, and `?project=` (which *is*
// in the URL) already makes the project itself shareable.
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateSession, useResumeSession } from '../hooks/useSessions';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderTree,
  ImagePlus,
  KanbanSquare,
  ListChecks,
  Loader2,
  MessagesSquare,
  MoreVertical,
  Pencil,
  Pi,
  Plus,
  RotateCcw,
  ScrollText,
  SlidersHorizontal,
  SquareTerminal,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import AILoader from '../components/ui/ai-loader';
import Skeleton from '../components/ui/skeleton-loader';
import ImageViewer from '../components/ImageViewer';
import ProjectBoard from '../components/ProjectBoard';
import Collapsible from '../components/Collapsible';
import Markdown from '../components/Markdown';
import SessionLog from '../components/SessionLog';
import SpaceSuggestions from '../components/SpaceSuggestions';
import { ListSkeleton } from '../components/Skeletons';
import Custodian from '../components/Custodian';
import CustodianLogs from '../components/CustodianLogs';
import DeleteSessionButton from '../components/DeleteSessionButton';
import Nudges from '../components/Nudges';
import { machineOptionLabel, useMachineLiveness, type Liveness } from '../hooks/useMachineLiveness';
import { useLiveMachines } from '../hooks/useLiveMachines';
import { livenessByKey } from '../lib/machineStatus';
import { useWorktrees } from '../hooks/useWorktrees';
import { useTaskSessions } from '../hooks/useTasks';
import { useSessionModels } from '../hooks/useSessionModels';
import { machinesInUse, machinesOnRecord } from '../lib/machinesInUse';
import MachineDot from '../components/MachineDot';
import MachineStatusDot from '../components/MachineStatusDot';
import { useMachineColors } from '../hooks/useMachineColors';
import { sessionModelLabel, type SessionModel } from '../lib/sessionModel';
import { nameHint, sessionSlug } from '../lib/sessionName';
import { imageEntries, IMAGE_NOTE_MAX, type ImageEntry } from '../lib/imageEntries';
import { imageGallery, indexOfImage } from '../lib/imageViewer';
import { cleanSpacePath, defaultSpace, relatedSpaces, spacePathSeeds } from '../lib/spaces';
import { SESSION_TYPE_LABEL, sessionType, type SessionType } from '../lib/sessionType';
import type { RunUsage } from '../lib/usage';
import TabBar from '../components/TabBar';
import { cn } from '../lib/utils';

const PILL = 'rounded-full border px-2 py-0.5 text-[0.625rem] font-medium';
const PILL_NEUTRAL = 'border-border bg-muted/40 text-muted-foreground';
// `inline-flex` + `gap-1`, because a chip carries its machine's colour dot as
// its first child (the same badge shape the projects index draws): in an inline
// box the dot and the id would sit on the text's baseline with no space between
// them. Its last child is the machine's liveness dot — the shared
// `MachineStatusDot`, so the index and this page cannot disagree about a
// machine. The `+N` overflow chip has neither and is unaffected.
const MACHINE_CHIP =
  'inline-flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground';

const RUN_DOT: Record<string, string> = { running: 'up', starting: 'starting', exited: 'down', lost: 'down' };
const SESSION_DOT: Record<string, string> = { running: 'up', pending: 'starting', closed: 'unknown', failed: 'down' };

/** One icon per kind of session; the label is its accessible text (see the rows). */
const SESSION_TYPE_ICON: Record<SessionType, LucideIcon> = {
  pi: Pi,
  terminal: SquareTerminal,
  task: ListChecks,
};

/** One row of a project's meta: a note, a link, an image or an image entry. */
export interface MetaRow {
  id: string;
  type: 'note' | 'link' | 'image' | 'group';
  /** A note's or entry's optional title, a link's label, an image's file name. */
  label: string | null;
  /**
   * A note's markdown, a link's URL, an image entry's description; null for an
   * image, whose bytes are separate.
   */
  body: string | null;
  /**
   * Image only: the `group` row this picture is filed under. Absent/null is a
   * lone image — a row added before entries existed, or one added on its own.
   */
  groupId?: string | null;
  mime: string | null;
  bytes: number | null;
  position?: number;
  createdAt?: number | null;
  updatedAt?: number | null;
}

export interface DetailProject {
  id: string;
  name: string;
  repo: string | null;
  defaultBranch: string;
  state: string;
  /** `repo` (any machine can rebuild it) or `workspace` (the folder is the only copy). */
  anchor?: string;
  /**
   * The project's newest note — a view of the newest `meta` row of type `note`,
   * carried for a store or a gateway that predates the table. The list to read is
   * `meta`; this is not a separate field of the record any more.
   */
  notes?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  needs: string[];
  /**
   * Everything the details tab carries besides the record: notes, links and
   * images, in the order they were added. One array with a `type` on each row,
   * because they are one table — and there are several of each, which is why
   * a project's notes are a list now and not one paragraph.
   */
  meta?: MetaRow[];
  /** Derived from `meta` by the store, for a peer that predates it. */
  links?: Array<{ id: string; label: string; url: string; createdAt?: number | null }>;
  images?: Array<{ id: string; name: string; mime: string; bytes: number; createdAt?: number | null }>;
  workspaces: Array<{
    id: string;
    path: string | null;
    branch: string;
    machineId: string;
    state: string;
    /** What this space is for, in the owner's words; optional, often absent. */
    note?: string | null;
    /**
     * The one space a session starts in, marked by the store. Absent when the
     * store predates the marker, and `lib/spaces.ts` reads that as "not marked".
     */
    isDefault?: boolean;
    run?: { state: string; argv: string[]; exitCode: number | null } | null;
  }>;
  placement: { ranked: string[]; rejected: Array<{ machineId: string; reason: string }> };
  /**
   * The placement policy. `prefer` is the default machine (a fact beside the
   * spaces); `require`/`forbid` are carried back on a write so editing the
   * default here does not clear the rest of the policy.
   */
  policy?: { prefer: string[]; require?: string[]; forbid?: string[] };
}

export interface DetailSession {
  id: string;
  title: string | null;
  agent_name: string | null;
  machine_id: string;
  /** `pi` or `terminal`: a terminal session is a shell with no model and no transcript. */
  kind: string | null;
  state: string;
  last_seen: number | null;
  /** What the run cost, when the gateway recorded it (`RunUsage`). */
  usage?: RunUsage | null;
}

export interface ProjectDetailProps {
  project: DetailProject;
  sessions: DetailSession[];
  machineById: Map<string, { label: string }>;
  machineByStoreId: Map<string, { id: string; label: string }>;
  onOpenSession: (session: DetailSession) => void;
  /** Which kind of session the header's control is starting. */
  onStartSession: (kind: SessionKind) => void;
  /** `?compose=1` on the sessions route: the form is part of this page now. */
  composing: boolean;
  /** `?kind=` next to `compose=1`: what the open form is making. */
  composeKind: SessionKind;
  onCancelCompose: () => void;
  onOpenTaskSession: (sessionId: string) => void;
  /**
   * Put this project away, or bring it back. One call: a flag on the project's
   * own record, so the control is a toggle and there is nothing to confirm.
   */
  onArchive: (archived: boolean) => void;
  /** The PATCH is in flight — the button says so instead of taking a second tap. */
  archiving: boolean;
  /** Why the last attempt failed, one line, from the store itself. */
  archiveError: string | null;
  /**
   * Rename the project. Rejects with the store's own words when it refuses
   * (a taken name, a name that is not a name), and resolves once the new name
   * is truth — the panel closes on success and stays open on refusal, because
   * the text a person typed is the only copy of it.
   *
   * Nothing else about the page changes: the id stays, so the URL, the board
   * and every session of this project are untouched by the rename.
   */
  onRename: (name: string) => Promise<void>;
  /** The rename PATCH is in flight. */
  renaming: boolean;
  now: number;
  /** Board, sessions or workspaces — the route decides, so Back walks the tabs. */
  tab: Tab;
  /**
   * A read that has not landed yet. Two of them, because they are the two that
   * would otherwise make the page assert something false: the machine registry
   * (`no eligible machine`, and every folder row missing) and the session list
   * (`no sessions in this project yet`, `0 active`).
   */
  machinesLoading: boolean;
  sessionsLoading: boolean;
}

function ago(at: number | null, now: number): string {
  if (!at) return '—';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export type Tab = 'details' | 'board' | 'sessions' | 'workspaces' | 'custodian';

/** The route strings the five project tabs navigate to (ids, not display order). */
type ProjectTabRoute =
  | '/projects/$projectId/details'
  | '/projects/$projectId/board'
  | '/projects/$projectId/sessions'
  | '/projects/$projectId/workspaces'
  | '/projects/$projectId/custodian';

/** One project tab, as the bar renders it. */
interface ProjectTabDef {
  id: Tab;
  to: ProjectTabRoute;
  icon: LucideIcon;
  label: string;
  /** How many rows this tab holds, drawn by `TabBar` in the shared mono count. */
  count?: number | null;
}

/**
 * The two things the header's control can start.
 *
 * `pi` is the agent: a model, a chat, a transcript and tokens. `terminal` is the
 * machine's own login shell: same folder, same login PATH, and nothing that
 * costs a token. They are one control because they are one question — "open
 * something here" — and the answer was previously only the first of them.
 */
export type SessionKind = 'pi' | 'terminal';

export default function ProjectDetail({
  project,
  sessions: unsortedSessions,
  machineById,
  machineByStoreId,
  onOpenSession,
  onStartSession,
  composing,
  composeKind,
  onCancelCompose,
  onOpenTaskSession,
  onArchive,
  archiving,
  archiveError,
  onRename,
  renaming,
  now,
  tab,
  machinesLoading,
  sessionsLoading,
}: ProjectDetailProps) {



  // The header's control is a split button: the label starts a pi session, the
  // caret opens the menu that also offers a shell. Local state because it is a
  // disclosure, not a place — nothing about an open menu belongs in a URL.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Below `lg` the same actions collapse into one ⋯: a title, a split button
  // and an archive toggle do not fit one 420 px line, and the title is the one
  // that must not lose the argument. The menu is a second disclosure, so its
  // state is its own — the wide caret and the phone's ⋯ are never on screen
  // together.
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  // Closed sessions are a record, put away by default: one tap (`show closed · N`)
  // reveals them. See the sessions section inside the sessions tab.
  const [showClosed, setShowClosed] = useState(false);
  // Why a failed row is still on the list after a tap on its bin. The gateway's
  // refusal is the whole answer (its terminal is still live, the row is not
  // failed), so it is shown in its own words rather than swallowed by the row.
  const [sessionError, setSessionError] = useState<string | null>(null);

  /**
   * The name, as an editable field.
   *
   * `draft` starts as the project's own name and is reset whenever the page
   * moves to another project, so a half-typed rename cannot follow the reader
   * to the next one. A refusal keeps the field open with the store's words under
   * it: reopening a form with the text thrown away is how a typo becomes a
   * second typo.
   */
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(project.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  useEffect(() => {
    setEditingName(false);
    setDraftName(project.name);
    setRenameError(null);
  }, [project.id]);

  // One dismissal rule for both menus: a press outside the menu, or Escape,
  // closes it. The wide caret's menu and the phone's ⋯ are two surfaces of the
  // same disclosure, so they cannot have two behaviours.
  useEffect(() => {
    if (!menuOpen && !actionsOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuOpen && !menuRef.current?.contains(target)) setMenuOpen(false);
      if (actionsOpen && !actionsRef.current?.contains(target)) setActionsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setActionsOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, actionsOpen]);

  const start = (kind: SessionKind) => {
    setMenuOpen(false);
    setActionsOpen(false);
    onStartSession(kind);
  };

  const rename = async () => {
    const name = draftName.trim();
    if (!name || name === project.name) {
      // Nothing to write: closing is the whole answer, and an empty name was
      // never sent (the save button is disabled for it too).
      setEditingName(false);
      setRenameError(null);
      return;
    }
    setRenameError(null);
    try {
      await onRename(name);
      setEditingName(false);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err));
    }
  };

  // Active first, then most recent — the two questions the tab answers are "what
  // is happening" and "what did I do last", in that order.
  const ACTIVE = new Set(['running', 'pending', 'created']);
  const sessions = [...unsortedSessions].sort((a, b) => {
    const aActive = ACTIVE.has(a.state) ? 1 : 0;
    const bActive = ACTIVE.has(b.state) ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return (b.last_seen ?? 0) - (a.last_seen ?? 0);
  });
  // A closed session is a record, not work in progress, so it is drawn apart
  // from the ones that are happening — and opening one opens its last messages
  // where it sits, because the list is what the reader was reading.
  const openSessions = sessions.filter((session) => session.state !== 'closed');
  const closedSessions = sessions.filter((session) => session.state === 'closed');
  const live = sessions.filter((session) => session.state === 'running').length;
  // The header says what is *happening* here, not how much happened ever: a
  // project with eighty closed sessions is not a busy one, and the total said
  // "80 sessions" about work that finished in the spring. `ACTIVE` is the same
  // set the sort above uses to put the happening ones first (and the set
  // `lib/activity.ts` calls a live session), so the number and the order agree.
  const active = sessions.filter((session) => ACTIVE.has(session.state)).length;
  // Machines this project is *on*, not the policy's whole ranked list: a chip
  // under the name used to advertise three machines nothing had ever run on.
  // The rest stay in the workspaces tab, which lists the project's spaces and is
  // the one place a shell can be opened on them.
  const inUse = machinesInUse(
    project.placement.ranked,
    project.workspaces,
    sessions.map((session) => session.machine_id),
    (storeId) => machineByStoreId.get(storeId)?.id,
  );
  // Which sessions a card started. Read only while the list is on screen: the
  // board and workspaces tabs do not show a type, and a read nobody looks at is
  // a read nobody should pay for.
  const taskSessions = useTaskSessions(tab === 'sessions' && !composing);
  // The model is a pi fact: a shell has none, so a terminal row never asks. One
  // batch read for the rows on screen, and only while this tab is open — the
  // board and workspaces tabs do not show it, and a remote read nobody looks at
  // is a read nobody should pay for.
  // Closed rows are not in this batch at all. They are folded away by default,
  // and even an opened section is a list a person is scanning rather than
  // reading — each row asks for its own model only when that row is opened
  // (`ClosedSessionRow`), so a project with months of history does not turn one
  // visit into a transcript read per closed session.
  const modelIds = sessions
    .filter((session) => session.kind !== 'terminal' && session.state !== 'closed')
    .map((session) => session.id);
  const sessionModels = useSessionModels(modelIds, tab === 'sessions' && !composing);
  const modelFor = (session: DetailSession): SessionModel | null =>
    session.kind === 'terminal' ? null : (sessionModels.data?.[session.id] ?? null);
  const chips = inUse.slice(0, 4);
  const more = inUse.length - chips.length;
  // A colour per machine, so the header's badges say *which* machine without a
  // second read: the same palette the machines page and the projects index draw.
  const colors = useMachineColors();
  // ...and whether each of them answers, from the same `/api/machines/live` read
  // the colours come from — so the liveness dot costs no request of its own. The
  // map answers in either vocabulary, because a chip is labelled with the board's
  // id while the payload keys its machines by this gateway's.
  const fleet = useLiveMachines();
  const liveness = useMemo(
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

  // The five tabs, in **display** order (id and route stay unchanged). Sessions
  // and Board open the work, so they come first; the rest follow. Labels are
  // capitalised now, and each tab carries an icon — the same shape the sessions
  // page's tabs and the session-kind menu use.
  const tabs: ProjectTabDef[] = [
    {
      id: 'sessions',
      to: '/projects/$projectId/sessions',
      icon: MessagesSquare,
      label: 'Sessions',
      count: sessions.length || null,
    },
    { id: 'board', to: '/projects/$projectId/board', icon: KanbanSquare, label: 'Board' },
    { id: 'custodian', to: '/projects/$projectId/custodian', icon: ScrollText, label: 'Custodian logs' },
    { id: 'details', to: '/projects/$projectId/details', icon: SlidersHorizontal, label: 'Details' },
    {
      id: 'workspaces',
      to: '/projects/$projectId/workspaces',
      icon: FolderTree,
      label: 'Workspaces',
      count: project.workspaces.length || null,
    },
  ];

  return (
    <section className="min-w-0">
      {/* No top margin: the shell's page padding is the page's top, so this
          header starts on the same line as every PageHeader in the app. The old
          `mt-1.5` was tuned while the site-wide title bar still sat above the
          content, and after it was deleted it read as a white band at the top
          of the project page alone. */}
      <header className="flex min-w-0 items-start gap-x-3 gap-y-1.5">
        {/* The title block shares the row with the actions on every width. The
            actions are the reason a title used to be squished: below `lg` they
            are one 36 px ⋯ and from `lg` up the inline split + archive, and the
            title keeps the rest of the row (truncating) with its meta on its own
            line under it. The ⋯ therefore sits at the row's right end, where the
            buttons it replaces always were. */}
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className={cn('dot', `dot-${project.state === 'archived' ? 'unknown' : live > 0 ? 'up' : 'unknown'}`)} />
            {editingName ? (
              /* In place, on the line the name already occupies: the field is
                 the name, so the page does not gain a dialog for one column. */
              <form
                className="flex min-w-0 flex-1 items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  void rename();
                }}
              >
                <input
                  // Focus on the name, selected: a rename usually starts by
                  // replacing it, and a caret at the start is a second tap.
                  autoFocus
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                  onFocus={(event) => event.currentTarget.select()}
                  onKeyDown={(event) => {
                    // Escape is the undo of a field that is one line long; there
                    // is nothing else it could mean here.
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setEditingName(false);
                      setDraftName(project.name);
                      setRenameError(null);
                    }
                  }}
                  maxLength={64}
                  aria-label="project name"
                  className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm"
                />
                <button
                  type="submit"
                  disabled={renaming || !draftName.trim()}
                  aria-label="save the name"
                  title="save"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {renaming ? <Loader2 aria-hidden="true" className="animate-spin" size={14} /> : <Check aria-hidden="true" size={14} />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingName(false);
                    setDraftName(project.name);
                    setRenameError(null);
                  }}
                  aria-label="cancel the rename"
                  title="cancel"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X aria-hidden="true" size={14} />
                </button>
              </form>
            ) : (
              <>
                <h1 className="min-w-0 truncate text-lg font-medium leading-tight">{project.name}</h1>
                {project.state === 'archived' ? (
                  <span className={cn(PILL, PILL_NEUTRAL, 'shrink-0')}>archived</span>
                ) : null}
                {/* Rename lives with the name it changes, not in a menu: it is
                    the one write that is about this project as a label rather
                    than about anything inside it. `-my-2` keeps the 36 px target
                    out of the line's height — centring the name against it put
                    the title 8 px below the row's top, which was the other half
                    of the white band this header used to open with — so the name
                    sits at the top like a page title in PageHeader, and the
                    pencil still reads as centred on it. */}
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(project.name);
                    setRenameError(null);
                    setEditingName(true);
                  }}
                  aria-label="rename this project"
                  title="rename — the id stays, so nothing in the project moves"
                  className="-my-2 inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Pencil aria-hidden="true" size={13} />
                </button>
              </>
            )}
          </div>
          {renameError ? (
            <p className="mt-1 break-words text-xs text-destructive">could not rename: {renameError}</p>
          ) : null}
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
            {project.repo ? (
              <span className="min-w-0 truncate font-mono text-[0.6875rem] text-muted-foreground">{project.repo}</span>
            ) : (
              <span className="rounded-full border border-border px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground">
                no repo — workspace is the anchor
              </span>
            )}
            {sessionsLoading ? (
              // The count is a claim; "0 active" while the list is still coming
              // is the wrong one.
              <Skeleton className="h-2.5 w-24" />
            ) : (
              <span className="font-mono text-[0.625rem] text-muted-foreground">
                {active} active
              </span>
            )}
            {/* No rank prefix: these say where the project is, and the ranking
                of where it *could* go is the placement list in the workspaces
                tab. */}
            {chips.map((machineId) => {
              // The machine's own colour, inside the badge that names it. The
              // header used to lead this line with one detached dot for the
              // default space's machine, so `● repo · machine-a · vps` had a
              // colour in front of every name but its own — the same detached
              // shape the projects index dropped. A colour that belongs to a
              // machine belongs on the badge carrying its name, and a machine
              // this gateway cannot see draws no dot (`MachineDot` answers
              // nothing for a null colour).
              const machine = machineByStoreId.get(machineId);
              const label = machine?.label ?? machineId;
              return (
                <span className={MACHINE_CHIP} key={machineId}>
                  <MachineDot color={colors.colorFor(machineId)} label={label} />
                  {machineId}
                  <MachineStatusDot machineId={machineId} liveness={liveness} label={label} />
                </span>
              );
            })}
            {more > 0 ? <span className={MACHINE_CHIP}>+{more}</span> : null}
          </div>
          </div>
        </div>

        {/* The actions (start-session split, archive): from `lg` up they sit at
            the top-right as they always did. Below `lg` they collapse into a
            single ⋯ — a 420 px line cannot hold a title, a split button and an
            archive toggle, and the title is the thing that must not lose the
            argument. The title therefore shares the page's row with the ⋯ and
            nothing else. */}
        <div className="flex shrink-0 items-center gap-x-2">
          {/* The other controls stand down while the name is being edited: the
              field is the whole job then, and at 420px a field sharing the row
              with a split button is a field 92px wide. */}
          {editingName ? null : (
            <>
              {/* Wide: two controls, one shape. The label is the common case (an
                  agent), the caret is the menu. A single "session" button made
                  the reader guess what they were about to start, and a lone
                  caret hid the agent — the thing this app is for — behind a
                  disclosure. */}
              <div className="relative hidden shrink-0 items-center lg:flex" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => start('pi')}
                  title="start a pi agent in this project"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-l-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Plus size={13} /> Pi session
                </button>
                <button
                  type="button"
                  onClick={() => setMenuOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label="choose the kind of session"
                  title="pi session or terminal session"
                  className={cn(
                    'inline-flex min-h-9 min-w-9 items-center justify-center rounded-r-md border border-l-0 border-border px-1 text-muted-foreground hover:bg-accent hover:text-foreground',
                    menuOpen && 'bg-accent text-foreground',
                  )}
                >
                  <ChevronDown aria-hidden="true" size={13} />
                </button>

                {menuOpen ? (
                  /* `popover`, opaque: the menu overlays the page it is on. */
                  <div
                    role="menu"
                    aria-label="start a session in this project"
                    className="absolute right-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-lg border border-border bg-popover"
                  >
                    <SessionKindItems onStart={start} />
                  </div>
                ) : null}
              </div>

              {/* Wide: the one thing you do *to* a project rather than inside it,
                  beside the control that starts work in it. Archiving is a flag
                  on the project's record — nothing is stopped, no workspace
                  moves, no card is touched — so it needs no confirmation and the
                  same button brings it back. */}
              <button
                type="button"
                onClick={() => onArchive(project.state !== 'archived')}
                disabled={archiving}
                aria-label={project.state === 'archived' ? 'restore this project' : 'archive this project'}
                title={
                  project.state === 'archived'
                    ? 'restore — back into the active list; nothing else changes'
                    : 'archive — keeps it out of the way; stops nothing, and can be undone here'
                }
                className="hidden min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 lg:inline-flex"
              >
                {archiving ? (
                  <Loader2 aria-hidden="true" className="animate-spin" size={14} />
                ) : project.state === 'archived' ? (
                  <ArchiveRestore aria-hidden="true" size={14} />
                ) : (
                  <Archive aria-hidden="true" size={14} />
                )}
              </button>

              {/* Below `lg`: the same actions in one ⋯. The title shares the
                  page's row with this and nothing else. */}
              <div className="relative shrink-0 lg:hidden" ref={actionsRef}>
                <button
                  type="button"
                  onClick={() => setActionsOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={actionsOpen}
                  aria-label="project actions"
                  title="start a session, or archive this project"
                  className={cn(
                    'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
                    actionsOpen && 'bg-accent text-foreground',
                  )}
                >
                  <MoreVertical aria-hidden="true" size={15} />
                </button>
                {actionsOpen ? (
                  <div
                    role="menu"
                    aria-label="project actions"
                    className="absolute right-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-lg border border-border bg-popover"
                  >
                    <SessionKindItems onStart={start} />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsOpen(false);
                        onArchive(project.state !== 'archived');
                      }}
                      disabled={archiving}
                      className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60 disabled:opacity-50"
                    >
                      <span className="flex items-center gap-1.5 text-xs text-foreground">
                        {archiving ? (
                          <Loader2 aria-hidden="true" className="shrink-0 animate-spin" size={12} />
                        ) : project.state === 'archived' ? (
                          <ArchiveRestore aria-hidden="true" className="shrink-0 text-muted-foreground" size={12} />
                        ) : (
                          <Archive aria-hidden="true" className="shrink-0 text-muted-foreground" size={12} />
                        )}
                        {project.state === 'archived' ? 'restore project' : 'archive project'}
                      </span>
                      <span className="text-[0.625rem] text-muted-foreground">
                        {project.state === 'archived'
                          ? 'back into the active list; nothing else changes'
                          : 'keeps it out of the way; stops nothing, and can be undone here'}
                      </span>
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </div>
      </header>

      {/* A refused archive says so where the button is, in the store's own words:
          a tab that silently failed is a reader who thinks it worked. */}
      {archiveError ? (
        <p className="mt-2 break-words text-xs text-destructive">
          could not change the archive state: {archiveError}
        </p>
      ) : null}

      {/* A computed statement that this project has outgrown its shape, with the
          one button that fixes it. Fetched on visit; empty on a settled project. */}
      <Nudges projectId={project.id} />

      {/* One question about this project, answered from its own facts. Above the
          tabs because it is about the whole project, not about one tab. */}
      <Custodian projectId={project.id} />

      {/* Tabs: the board is the project; the rest are what it has. All five are
          always rendered, and the row scrolls when they do not all fit a phone
          line — never folds, never wraps. It is `TabBar`, the same 36 px row as
          the two indexes and the session chat, so switching between those pages
          does not move the underline; the tabs are router links, which is why
          `render` exists. */}
      <TabBar
        label="project view"
        className="mt-3"
        value={tab}
        items={tabs}
        render={({ attrs, item, children }) => (
          <Link
            {...attrs}
            to={item.to}
            params={{ projectId: project.id }}
            // Keep the compose context (`ctxProject`, `cwd`, `kind`) across tab switches.
            search={(previous: Record<string, unknown>) => previous}
          >
            {children}
          </Link>
        )}
      />

      <div className="mt-3">
        {tab === 'details' ? (
          <ProjectDetails project={project} machineByStoreId={machineByStoreId} now={now} />
        ) : null}

        {tab === 'board' ? (
          <ProjectBoard
            project={project}
            machineByStoreId={machineByStoreId}
            onOpenSession={onOpenTaskSession}
          />
        ) : null}

        {tab === 'sessions' && composing ? (
          <NewSessionForm
            project={project}
            machineByStoreId={machineByStoreId}
            kind={composeKind}
            onCreated={onOpenTaskSession}
            onCancel={onCancelCompose}
          />
        ) : null}

        {tab === 'sessions' && !composing ? (
          sessionsLoading ? (
            <ListSkeleton label="reading this project's sessions…" rows={3} />
          ) : sessions.length === 0 ? (
            /* No sessions is an empty list, not a dead end. The two things a
               session can be are the two buttons here, and each one opens the
               same form the header's split button opens (`start` sets
               `?compose=1` and the kind beside it) — so this says what is
               missing and hands over the control instead of naming a button
               that lives somewhere else on the page. */
            <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
              <MessagesSquare aria-hidden="true" className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
              <p className="text-sm">No sessions in this project yet.</p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => start('pi')}
                  title="an agent — chat, transcript, tokens"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent"
                >
                  <Pi aria-hidden="true" className="shrink-0 text-muted-foreground" size={13} /> Pi session
                </button>
                <button
                  type="button"
                  onClick={() => start('terminal')}
                  title="a login shell — no model, no tokens"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent"
                >
                  <SquareTerminal aria-hidden="true" className="shrink-0 text-muted-foreground" size={13} /> Terminal session
                </button>
              </div>
              <p className="mx-auto mt-2 max-w-xs text-xs text-muted-foreground">
                pi is an agent with a model and a transcript; a shell is the machine&rsquo;s own login
                shell and costs no tokens.
              </p>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              {sessionError ? (
                <p className="break-words text-xs text-destructive">could not remove that session: {sessionError}</p>
              ) : null}
              {/* The ones that are happening: unchanged, one tap opens the chat. */}
              {openSessions.length > 0 ? (
                <ul className="overflow-hidden rounded-lg border border-border bg-card">
                  {openSessions.map((session) => {
                    const type = sessionType(session, taskSessions);
                    const TypeIcon = SESSION_TYPE_ICON[type];
                    const task = type === 'task' ? taskSessions.get(session.id) : undefined;
                    const model = modelFor(session);
                    const machineLabel = machineById.get(session.machine_id)?.label ?? session.machine_id;
                    return (
                      <li className="border-b border-border/60 last:border-b-0" key={session.id}>
                        <div className="flex min-w-0 items-center gap-1 pr-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenSession(session)}
                            className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 text-left hover:bg-accent/50"
                          >
                          {/* The title and its meta: one row on a wide screen, two
                              lines on a phone. The title takes the width and the
                              machine and the time move under it — a title squeezed
                              to “…” beside two labels is a row nobody can read. */}
                          <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5">
                            <span className="flex min-w-0 items-center gap-2.5 sm:flex-1">
                              <span className={cn('dot', `dot-${SESSION_DOT[session.state] ?? 'unknown'}`)} />
                              {/* The row's type is written as an icon, not a word: a
                                  shell and an agent are both sessions here, and a
                                  task run is a third origin nothing else in the row
                                  would say. Icon-only is only honest with the label
                                  in `title`/`aria-label` — the task one names the
                                  card, which is the useful part. */}
                              <span
                                role="img"
                                aria-label={SESSION_TYPE_LABEL[type]}
                                title={task ? `${SESSION_TYPE_LABEL[type]}: ${task.title}` : SESSION_TYPE_LABEL[type]}
                                className="shrink-0 text-muted-foreground"
                              >
                                <TypeIcon aria-hidden="true" className="h-3.5 w-3.5" />
                              </span>
                              <span className="min-w-0 flex-1 truncate text-sm">
                                {session.title || session.agent_name || 'untitled session'}
                              </span>
                            </span>
                            <span className="flex min-w-0 items-center gap-2 pl-10 font-mono text-[0.625rem] text-muted-foreground sm:ml-auto sm:shrink-0 sm:pl-0">
                              <SessionModelLabel model={model} />
                              {/* The machine's own colour beside its name — the
                                  same palette as every other surface, asked by
                                  the id this row holds (a session's gateway id).
                                  The row already opens with a state dot, so the
                                  identity dot sits with the words instead. */}
                              <span className="flex min-w-0 items-center gap-1">
                                <MachineDot color={colors.colorFor(session.machine_id)} label={machineLabel} />
                                <span className="truncate">{machineLabel}</span>
                              </span>
                              <span className="shrink-0">{ago(session.last_seen, now)}</span>
                            </span>
                          </span>
                          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          </button>
                          {/* A failed row keeps one more answer than "open it":
                              it can be removed. Every other row here is work or a
                              record — one opens, one is read — but a session whose
                              create never finished is a row with nothing behind it,
                              and this is the only place to say so. */}
                          {session.state === 'failed' ? (
                            <DeleteSessionButton
                              sessionId={session.id}
                              name={session.title || session.agent_name || 'this session'}
                              onRefused={setSessionError}
                            />
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}

              {/* The ones that have ended. A record, not a place: the row opens
                  its last messages underneath, so reading one does not cost the
                  list — the same disclosure the custodian's Q and A rows use.

                  They are hidden by default: a wall of closed transcripts hides
                  the ones that matter, and the count is always one tap away. This
                  is deliberately the opposite of the sessions index's Closed tab,
                  which is a normal open tab a person goes to on purpose. */}
              {closedSessions.length > 0 ? (
                <section className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setShowClosed((open) => !open)}
                    aria-expanded={showClosed}
                    className="mb-1 inline-flex min-h-9 items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {showClosed ? (
                      <ChevronDown aria-hidden="true" size={13} />
                    ) : (
                      <ChevronRight aria-hidden="true" size={13} />
                    )}
                    {showClosed ? 'hide closed' : 'show closed'} · {closedSessions.length}
                  </button>
                  {showClosed ? (
                    <>
                      <ul className="overflow-hidden rounded-lg border border-border bg-card">
                        {closedSessions.map((session) => (
                          <li className="border-b border-border/60 last:border-b-0" key={session.id}>
                            <ClosedSessionRow
                              session={session}
                              task={taskSessions.get(session.id)}
                              now={now}
                              machineLabel={machineById.get(session.machine_id)?.label ?? session.machine_id}
                              machineColor={colors.colorFor(session.machine_id)}
                              onResumed={(resumed) => onOpenSession(resumed)}
                            />
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        a closed session has no page — tap one to read its last messages here
                      </p>
                    </>
                  ) : null}
                </section>
              ) : null}
            </div>
          )
        ) : null}

        {tab === 'workspaces' ? (
          <ProjectSpaces
            project={project}
            machineByStoreId={machineByStoreId}
            loading={machinesLoading}
            onOpenSession={(sessionId) => onOpenTaskSession(sessionId)}
          />
        ) : null}
        {tab === 'custodian' ? <CustodianLogs projectId={project.id} /> : null}
      </div>
    </section>
  );
}


/**
 * The two kinds a session can be, as menu items.
 *
 * The wide caret's menu and the phone's ⋯ both offer them, so they are written
 * once: the two labels are the app's own two answers, and a menu that disagreed
 * with the other would be a second place to say "a shell". The separator is
 * `last:border-b-0`, so the same pair works in a menu that ends with an action
 * of its own.
 */
function SessionKindItems({ onStart }: { onStart: (kind: SessionKind) => void }) {
  return (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => onStart('pi')}
        className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60"
      >
        <span className="flex items-center gap-1.5 text-xs text-foreground">
          <Pi aria-hidden="true" size={12} className="shrink-0 text-muted-foreground" /> Pi session
        </span>
        <span className="text-[0.625rem] text-muted-foreground">an agent — chat, transcript, tokens</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => onStart('terminal')}
        className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60"
      >
        <span className="flex items-center gap-1.5 text-xs text-foreground">
          <SquareTerminal aria-hidden="true" size={12} className="shrink-0 text-muted-foreground" /> Terminal session
        </span>
        <span className="text-[0.625rem] text-muted-foreground">a login shell — no model, no tokens</span>
      </button>
    </>
  );
}


/**
 * One closed session, as a disclosure.
 *
 * Closed is the end of a session's life, not a different page: the row keeps the
 * list's shape — state dot, type icon, title, machine, when — and opens its last
 * messages underneath instead of navigating. Writing this as a `Collapsible`
 * (the custodian log's Q and A row) rather than a bespoke expander is the point:
 * one disclosure behaviour in the app, keyboard and animation included.
 *
 * The transcript is read only while the row is open, and never polled: the file
 * of a closed session cannot change. Resume is the one action a record has — a
 * closed pi session can be started again on its machine, and that *is* a place
 * worth leaving for, so a successful resume opens the chat.
 */
function ClosedSessionRow({
  session,
  task,
  now,
  machineLabel,
  machineColor,
  onResumed,
}: {
  session: DetailSession;
  /** Set when a board card started this run, so the type icon can name it. */
  task: { title: string } | undefined;
  now: number;
  machineLabel: string;
  /** The machine's colour, or null when this fleet cannot see it. */
  machineColor: string | null;
  onResumed: (session: DetailSession) => void;
}) {
  const resume = useResumeSession();
  const [error, setError] = useState<string | null>(null);
  // The row owns its open state because its model is a transcript read on that
  // session's machine: it is asked for here, once, only after the row is opened
  // — the same moment the log below is read. Every other closed row on the tab
  // stays one line and one *unread* session.
  const [open, setOpen] = useState(false);
  const models = useSessionModels(open && session.kind !== 'terminal' ? [session.id] : [], true, false);
  const model = session.kind === 'terminal' ? null : (models.data?.[session.id] ?? null);
  const type = sessionType(session, task ? new Set([session.id]) : null);
  const TypeIcon = SESSION_TYPE_ICON[type];
  const title = session.title || session.agent_name || 'untitled session';

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      rowClassName="min-h-11 px-3 py-2.5"
      label={
        /* The title and its meta: one row on a wide screen, two lines on a
           phone. The meta moved out of the right slot so the title is not
           squeezed to an ellipsis beside a machine name and a time. */
        <span className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5">
          <span className="flex min-w-0 items-center gap-2.5 sm:flex-1">
            <span className={cn('dot shrink-0', `dot-${SESSION_DOT[session.state] ?? 'unknown'}`)} />
            <span
              role="img"
              aria-label={SESSION_TYPE_LABEL[type]}
              title={task ? `${SESSION_TYPE_LABEL[type]}: ${task.title}` : SESSION_TYPE_LABEL[type]}
              className="shrink-0 text-muted-foreground"
            >
              <TypeIcon aria-hidden="true" className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2 pl-10 font-mono text-[0.625rem] text-muted-foreground sm:ml-auto sm:shrink-0 sm:pl-0">
            <SessionModelLabel model={model} />
            {/* One colour means one machine here too: the closed row keeps the
                list's shape, so it keeps the identity dot beside the name. */}
            <span className="flex min-w-0 items-center gap-1">
              <MachineDot color={machineColor} label={machineLabel} />
              <span className="truncate">{machineLabel}</span>
            </span>
            <span className="shrink-0">{ago(session.last_seen, now)}</span>
          </span>
        </span>
      }
      trailing={
        session.kind === 'terminal' ? null : (
          <button
            type="button"
            title="reopen this session on its machine and continue it"
            onClick={(event) => {
              // The row's own disclosure is the thing a tap anywhere else
              // opens; this button is a second answer, so it must not also
              // toggle the log.
              event.stopPropagation();
              setError(null);
              resume.mutate(session.id, {
                onSuccess: (result) => {
                  if (result.ok && result.session) {
                    onResumed({ ...result.session, kind: result.session.kind ?? null });
                    return;
                  }
                  setError(result.error ?? 'the transcript is no longer available on its machine');
                },
                onError: (err) => setError(err instanceof Error ? err.message : String(err)),
              });
            }}
            disabled={resume.isPending}
            aria-label={`resume ${session.agent_name ?? title}`}
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            {resume.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
          </button>
        )
      }
    >
      <SessionLog
        sessionId={session.id}
        kind={session.kind ?? null}
        usage={session.usage ?? null}
      />
      {error ? <p className="border-t border-border/60 px-3 py-2 text-xs text-destructive">{error}</p> : null}
    </Collapsible>
  );
}


/**
 * One row's model, in the meta line beside its machine and time.
 *
 * The full `provider/model` is in the hover, because a row is 420 px wide on a
 * phone and a provider-qualified id can be longer than the title. Nothing is
 * drawn when there is no answer: an unknown model is not the same fact as "this
 * session has no model", and only a shell is the latter.
 */
function SessionModelLabel({ model }: { model: SessionModel | null }) {
  const label = sessionModelLabel(model);
  if (!label) return null;
  return (
    <span className="max-w-40 shrink-0 truncate" title={label}>
      {label}
    </span>
  );
}

/**
 * The compose form, on the project's own sessions route.
 *
 * It used to open on `/sessions` with the project as a *context* parameter: the
 * session was filed correctly but the URL said "a session form", not "this
 * project's new session". Here the route already names the project, so the form
 * only asks for the two things a route cannot know — where, and what to call it.
 */
function NewSessionForm({
  project,
  machineByStoreId,
  kind,
  onCreated,
  onCancel,
}: {
  project: DetailProject;
  machineByStoreId: Map<string, { id: string; label: string }>;
  /** What this form is making, chosen by the header's menu before it opened. */
  kind: SessionKind;
  onCreated: (sessionId: string) => void;
  onCancel: () => void;
}) {
  const terminal = kind === 'terminal';
  const machines = [...machineByStoreId.values()];
  // The space the project marks as its default — the same answer a card's start
  // and the shell buttons use — never "whichever row was created last".
  const primary = defaultSpace(project.workspaces);
  // The title the list will show, seeded with the project's own word. It is only
  // a title: the terminal's name is assigned per session (`wt-<row>-<tag>`), so
  // two sessions in one project may share one without clashing.
  const [name, setName] = useState(`${terminal ? 'term-' : ''}${sessionSlug(project.name).slice(0, 24)}`);
  // The field takes a phrase; hc takes an assigned identifier. Saying so *while*
  // it is typed is the difference between "the app let me write a name" and "the
  // app silently rewrote my name".
  const hint = nameHint(name);
  const [machineId, setMachineId] = useState(
    (primary && machineByStoreId.get(primary.machineId)?.id) ?? machines[0]?.id ?? 'local',
  );
  // A shell lands in the checkout when the project has one. Without one it lands
  // in home, the only folder we can honestly assume exists (the workspaces tab's
  // shell button makes the same call) — a terminal whose start button is disabled
  // for want of a path is a terminal nobody can open.
  const [cwd, setCwd] = useState(primary?.path ?? (terminal ? '~' : ''));
  // The project's worktrees, one tap each. Same rule as the sessions index's
  // form: a worktree is a (machine, path) pair, so a chip sets both — half of it
  // is a session in the wrong place.
  const worktrees = useWorktrees(project.id);
  const worktreeChoices = (worktrees.data?.worktrees ?? []).filter((entry) => entry.exists !== false);
  const [error, setError] = useState<string | null>(null);
  const create = useCreateSession();
  const liveness = useMachineLiveness();

  return (
    <form
      className="flex max-w-lg flex-col gap-2 rounded-lg border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        // The button is disabled while pending, but Enter in a field still
        // submits: one press must never become two sessions.
        if (create.isPending || !name.trim() || !cwd.trim()) return;
        setError(null);
        create.mutate(
          {
            machineId,
            name: name.trim(),
            cwd: cwd.trim(),
            projectId: project.id,
            projectName: project.name,
            // The gateway picks the program from this: pi with a transcript, or
            // the machine's login shell with neither a model nor a transcript.
            kind: terminal ? 'terminal' : 'pi',
          },
          {
            onSuccess: (result) => {
              if (!result.ok || !result.session) {
                setError(result.error ?? 'the gateway refused the session');
                return;
              }
              onCreated(result.session.id);
            },
            onError: (err) => setError(err instanceof Error ? err.message : String(err)),
          },
        );
      }}
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xs text-muted-foreground">
          new {terminal ? 'terminal' : 'pi'} session in {project.name}
        </h3>
        <button type="button" onClick={onCancel} className="text-xs text-muted-foreground hover:text-foreground">
          cancel
        </button>
      </div>
      <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
        name
        <input
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="fix the login redirect"
          className="min-h-9 rounded-md border border-border bg-background px-2 text-xs text-foreground"
        />
        {hint ? (
          <span className="truncate font-mono text-[0.625rem] text-muted-foreground/70">
            terminal name · {hint}
          </span>
        ) : null}
      </label>
      <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
        machine
        <select
          value={machineId}
          onChange={(event) => setMachineId(event.target.value)}
          className="min-h-9 rounded-md border border-border bg-background px-2 text-xs text-foreground"
        >
          {machines.map((machine) => (
            <option key={machine.id} value={machine.id}>
              {machineOptionLabel(machine.label, liveness, machine.id)}
            </option>
          ))}
        </select>
      </label>
      {worktreeChoices.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <span className="text-[0.625rem] text-muted-foreground">worktree</span>
          {worktreeChoices.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                setMachineId(entry.machine_id);
                setCwd(entry.path);
              }}
              title={entry.path}
              aria-pressed={cwd === entry.path}
              data-action="pick-worktree"
              className={cn(
                'min-h-7 max-w-full shrink-0 truncate rounded-full border px-2 text-[0.625rem]',
                cwd === entry.path
                  ? 'border-brand/50 bg-accent text-foreground'
                  : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {entry.branch}
            </button>
          ))}
        </div>
      ) : null}
      <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
        folder
        <input
          value={cwd}
          onChange={(event) => setCwd(event.target.value)}
          placeholder="/path/to/checkout"
          className="min-h-9 rounded-md border border-border bg-background px-2 font-mono text-xs"
        />
      </label>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <button
        type="submit"
        disabled={create.isPending || !name.trim() || !cwd.trim()}
        className="mt-1 inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
      >
        {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : terminal ? <SquareTerminal className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        {create.isPending ? (terminal ? 'opening…' : 'starting…') : 'start'}
      </button>
      {/* The POST does not answer until the terminal exists — workspace, then pi,
          then the row — so this is a wait, not a hang. Saying which wait it is
          is the difference between "it is working" and "it is stuck". */}
      {create.isPending ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <AILoader variant="dots" />
          <span>
            {terminal
              ? 'opening a login shell in that folder'
              : 'creating a workspace and starting pi — a few seconds on a remote machine'}
          </span>
        </div>
      ) : null}
    </form>
  );
}


/**
 * The project's spaces: the one a session starts in, then the rest.
 *
 * A space is a machine and the folder the project lives in on it. The rows are
 * the store's — stage and prod read the same ones — and exactly one of them is
 * marked the default, which is the answer both the compose form and a card's
 * start ask for. The rest are *related*: the iOS tree, an older clone, the
 * folder on the laptop. A note on each is optional, because "the iOS tree" is
 * something you know the day you need it, not a field to be refused for.
 *
 * This replaces the tab's two older lists — a row per eligible machine with a
 * free-text folder, and a separate "placed" list. Both answered "where is this
 * project", and the answer was in two places.
 *
 * The address of a space is the pair (machine, folder): changing either is a new
 * space, which is why the row offers remove-and-add rather than an editable
 * machine. Nothing here touches a checkout — a space is a place a session may
 * start, and the shell button is the only thing that opens one.
 */
function ProjectSpaces({
  project,
  machineByStoreId,
  loading,
  onOpenSession,
}: {
  project: DetailProject;
  machineByStoreId: Map<string, { id: string; label: string }>;
  /** The registry read is still in flight, so a machine list is not known yet. */
  loading: boolean;
  onOpenSession: (sessionId: string) => void;
}) {
  const client = useQueryClient();
  const primary = defaultSpace(project.workspaces);
  const related = relatedSpaces(project.workspaces);
  // The checkout of a repo-less project is the only copy of its work, so it is
  // the one space that is not a placement to tidy away — and the only one it
  // gets. The store refuses both; the page does not offer them. A repo-less
  // project with no space yet is the exception the store allows (a row missing is
  // not a second copy), so the form stays.
  const anchorLocked = project.anchor === 'workspace' && project.workspaces.length > 0;

  const machines = [...machineByStoreId.entries()].map(([storeId, machine]) => ({ storeId, ...machine }));
  const suggestedMachine =
    project.placement.ranked.find((storeId) => machineByStoreId.has(storeId)) ?? machines[0]?.storeId ?? '';
  const slug =
    project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';

  // `null` means "not typed yet", so the suggestion can follow the project and
  // the machine list as they land; `''` is a field somebody cleared, and it stays
  // cleared.
  const [machineId, setMachineId] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The same palette the machines page, the projects index and this page's
  // header wear, keyed by the store id a space carries. No extra read: it is the
  // fleet payload the page already subscribes to.
  const colors = useMachineColors();

  const machineValue = machineId ?? suggestedMachine;
  const pathValue = path ?? `~/projects/${slug}`;
  // The machine the field is about, both as the store numbers it (`machineValue`)
  // and as this gateway does (`/api/dirs` asks by the gateway id).
  const machineRow = machines.find((machine) => machine.storeId === machineValue);
  // What the form can offer before anybody types: the project's default folder,
  // and the checkout as it is spelled on the machines it already lives on. A
  // folder that is already a space is left out — see `spacePathSeeds`.
  const seeds = spacePathSeeds({
    slug,
    spaces: project.workspaces,
    machineId: machineValue,
    labelFor: (id) => machineByStoreId.get(id)?.label ?? id,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  /** Every write on this tab: the store answers or it refuses, and it says why. */
  const write = async (key: string, url: string, init: RequestInit): Promise<boolean> => {
    setBusy(key);
    setError(null);
    try {
      await detailsWrite(url, init);
      await refresh();
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const spacesUrl = `/api/projects/${encodeURIComponent(project.id)}/workspaces`;
  const json = { 'content-type': 'application/json', accept: 'application/json' } as const;

  const add = async () => {
    // A picked folder is browsed *into* (`~/projects/x/` lists what is under
    // it), so the slash the picker added is not part of the address.
    const folder = cleanSpacePath(pathValue);
    if (busy || !machineValue || !folder) return;
    const ok = await write('add', spacesUrl, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ machineId: machineValue, path: folder, note: note.trim() || null }),
    });
    if (!ok) return;
    // The machine stays (a second folder there is the common case); the folder
    // and the note go back to their suggestions, because the next space is a
    // different one.
    setPath(null);
    setNote('');
  };

  const openShell = async (space: DetailProject['workspaces'][number]) => {
    const machine = machineByStoreId.get(space.machineId);
    if (!machine) {
      setError('that machine is not in this gateway\'s registry — its space is still on file');
      return;
    }
    const key = `shell:${space.id}`;
    setBusy(key);
    setError(null);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({
          machineId: machine.id,
          name: `term-${slug}-${Math.random().toString(36).slice(2, 5)}`,
          cwd: space.path ?? '~',
          kind: 'terminal',
          projectId: project.id,
          projectName: project.name,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; session?: { id: string }; error?: string };
      if (!res.ok || !body.ok || !body.session) {
        setError(body.error ?? 'could not open a shell there');
        return;
      }
      // The chat reads the session list, which was fetched before this row
      // existed: without this the route opens on "pick a session".
      await client.invalidateQueries({ queryKey: ['sessions'] });
      onOpenSession(body.session.id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const makeDefault = (space: DetailProject['workspaces'][number]) =>
    void write(space.id, `${spacesUrl}/${encodeURIComponent(space.id)}`, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({ isDefault: true }),
    });

  const saveNote = (space: DetailProject['workspaces'][number], text: string) =>
    write(`note:${space.id}`, `${spacesUrl}/${encodeURIComponent(space.id)}`, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({ note: text }),
    });

  const remove = (space: DetailProject['workspaces'][number]) =>
    void write(`remove:${space.id}`, `${spacesUrl}/${encodeURIComponent(space.id)}`, {
      method: 'DELETE',
      headers: { accept: 'application/json' },
    });

  // One description of a row, used by both lists: a space looks the same whether
  // or not it is the one work starts in.
  const row = (space: DetailProject['workspaces'][number], isDefault: boolean) => (
    <SpaceRow
      key={space.id}
      space={space}
      isDefault={isDefault}
      machineLabel={machineByStoreId.get(space.machineId)?.label ?? space.machineId}
      machineColor={colors.colorFor(space.machineId)}
      // The anchor of a repo-less project is the only copy of the work.
      canRemove={!(anchorLocked && space.id === project.workspaces[0]?.id)}
      shelling={busy === `shell:${space.id}`}
      savingNote={busy === `note:${space.id}`}
      removing={busy === `remove:${space.id}`}
      makingDefault={busy === space.id}
      disabled={busy !== null}
      onShell={() => void openShell(space)}
      onMakeDefault={() => makeDefault(space)}
      onRemove={() => remove(space)}
      onSaveNote={(text) => saveNote(space, text)}
    />
  );

  return (
    <div className="flex min-w-0 max-w-2xl flex-col gap-3">
      <DetailsCard
        title="default space"
        action={<span className="font-mono text-[0.625rem] text-muted-foreground">where a session starts</span>}
      >
        {primary ? (
          <ul>{row(primary, true)}</ul>
        ) : (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            no space yet — add the machine and folder this project lives in, and it becomes the default
          </p>
        )}
      </DetailsCard>

      <DetailsCard
        title="related spaces"
        action={
          related.length > 0 ? (
            <span className="font-mono text-[0.625rem] text-muted-foreground">{related.length}</span>
          ) : null
        }
      >
        {related.length > 0 ? (
          <ul>{related.map((space) => row(space, false))}</ul>
        ) : (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {primary
              ? 'no related spaces — another machine or another folder this project is checked out in'
              : 'a second checkout, a build tree, an older clone'}
          </p>
        )}

        {anchorLocked ? (
          <p className="border-t border-border/60 px-3 py-2 text-[0.625rem] text-muted-foreground">
            this project&apos;s checkout is the only copy of its work, so it lives in exactly one place —
            give it a repo on the details tab to keep more than one
          </p>
        ) : loading ? (
          // The machine select would be empty while the registry is in flight,
          // and an empty select is a claim that there is no machine to add.
          <div aria-busy="true" role="status" className="flex items-center gap-1.5 border-t border-border/60 p-3">
            <Skeleton className="h-9 w-32" />
            <Skeleton className="h-9 flex-1" />
            <Skeleton className="h-9 w-20" />
          </div>
        ) : machines.length === 0 ? (
          <p className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
            no machine is in this gateway&apos;s registry, so there is nowhere to place a folder
          </p>
        ) : (
          <form
            className="flex flex-col gap-1.5 border-t border-border/60 p-3 sm:flex-row sm:items-center"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <select
              value={machineValue}
              onChange={(event) => setMachineId(event.target.value)}
              aria-label="machine"
              className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs sm:w-44"
            >
              {machines.map((machine) => (
                <option key={machine.storeId} value={machine.storeId}>
                  {machine.label}
                </option>
              ))}
            </select>
            <input
              value={pathValue}
              onChange={(event) => setPath(event.target.value)}
              placeholder="~/projects/name"
              aria-label="folder"
              className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs"
            />
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="note (optional)"
              maxLength={500}
              aria-label="note (optional)"
              className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs sm:w-40"
            />
            <button
              type="submit"
              disabled={busy !== null || !pathValue.trim()}
              className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
            >
              {busy === 'add' ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <Plus aria-hidden="true" size={13} />
              )}
              add space
            </button>
          </form>
        )}
        {error ? <p className="px-3 pb-2 break-words text-[0.625rem] text-destructive">{error}</p> : null}

        {/* The folders worth picking, below the form row rather than over it: the
            add button lives in that row, and a list that opened under the input
            and closed on blur would move the button while a finger was on it.
            Nothing here appears on focus, so no control travels. */}
        {!anchorLocked && !loading ? (
          <SpaceSuggestions
            machineId={machineRow?.id ?? null}
            machineLabel={machineRow?.label}
            value={pathValue}
            // Untouched (null) means the field still holds the suggestion it was
            // prefilled with — list the whole directory there, not a prefix.
            browsing={path === null}
            seeds={seeds}
            spaces={project.workspaces}
            disabled={busy !== null}
            onPick={(folder) => setPath(`${folder}/`)}
          />
        ) : null}
      </DetailsCard>

      {/* The one confusion the two lists invite: a worktree looks like a space
          (machine + folder) and is not one. A space is where the project lives;
          a worktree is where one run lived, created by the gateway and swept with
          the card — so it is listed on the board, next to the work it belongs to,
          not here. Said once, where a person would look for it. */}
      <DetailsCard title="worktrees">
        <p className="px-3 py-2 text-xs text-muted-foreground">
          a card can run in a worktree of this project — its own checkout on a branch — instead of
          sharing this space. Worktrees are not spaces: they are created and removed with the work,
          and they are listed on the board, behind the <span className="font-medium">worktrees</span> label.
        </p>
      </DetailsCard>

      <DetailsCard title="placement">
        {project.placement.ranked.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            no machine is eligible for this project right now
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            {project.placement.ranked.map((storeId, position) => (
              <span className={MACHINE_CHIP} key={storeId}>
                {position + 1}· {machineByStoreId.get(storeId)?.label ?? storeId}
              </span>
            ))}
          </div>
        )}
        {project.placement.rejected.length > 0 ? (
          <ul>
            {project.placement.rejected.map((rejection) => (
              <li
                className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 border-t border-border/60 px-3 py-1.5"
                key={rejection.machineId}
              >
                <span className={cn(MACHINE_CHIP, 'shrink-0')}>
                  {machineByStoreId.get(rejection.machineId)?.label ?? rejection.machineId}
                </span>
                <span className="min-w-0 break-words text-[0.625rem] text-muted-foreground">{rejection.reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {project.needs.length > 0 ? (
          <p className="border-t border-border/60 px-3 py-2 text-[0.625rem] text-muted-foreground">
            needs: {project.needs.join(' · ')}
          </p>
        ) : null}
      </DetailsCard>
    </div>
  );
}

/** One space: where it is on which machine, what it is for, and what to do with it. */
function SpaceRow({
  space,
  isDefault,
  machineLabel,
  machineColor,
  canRemove,
  shelling,
  savingNote,
  removing,
  makingDefault,
  disabled,
  onShell,
  onMakeDefault,
  onRemove,
  onSaveNote,
}: {
  space: DetailProject['workspaces'][number];
  isDefault: boolean;
  machineLabel: string;
  /** The machine's colour, or null when this gateway cannot see it. */
  machineColor: string | null;
  /** False for the anchor of a repo-less project: that folder is the only copy. */
  canRemove: boolean;
  shelling: boolean;
  savingNote: boolean;
  removing: boolean;
  makingDefault: boolean;
  /** Another row's write is in flight; one at a time, like every form here. */
  disabled: boolean;
  onShell: () => void;
  onMakeDefault: () => void;
  onRemove: () => void;
  onSaveNote: (note: string) => Promise<boolean>;
}) {
  return (
    <li className="border-b border-border/60 px-3 py-2 last:border-b-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn('dot shrink-0', `dot-${space.state === 'ready' || space.state === 'live' ? 'up' : 'starting'}`)} />
        {/* The leading dot is the space's state; this one is the machine it is
            on, drawn in the fleet's own colour. Kept together with the name in
            one group so the colour reads as that machine and not as a second
            state mark. */}
        <span className="flex min-w-0 shrink-0 items-center gap-1">
          <MachineDot color={machineColor} label={machineLabel} />
          <span className="shrink-0 text-xs">{machineLabel}</span>
        </span>
        {space.branch ? <span className={cn(PILL, PILL_NEUTRAL, 'shrink-0')}>{space.branch}</span> : null}
        {space.run ? (
          <span className={cn(PILL, PILL_NEUTRAL, 'shrink-0')}>run {space.run.state}</span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {isDefault ? null : (
            <button
              type="button"
              onClick={onMakeDefault}
              disabled={disabled}
              aria-label={`make ${space.path ?? 'this space'} the default space`}
              title="make this the space a session starts in"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {makingDefault ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <Star aria-hidden="true" size={13} />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onShell}
            disabled={disabled}
            aria-label={`open a shell in ${space.path ?? 'this folder'}`}
            title="open a shell in this folder (no agent, no tokens)"
            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            {shelling ? (
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
            ) : (
              <SquareTerminal aria-hidden="true" size={13} />
            )}
          </button>
          {canRemove ? (
            <button
              type="button"
              onClick={onRemove}
              disabled={disabled}
              aria-label={`remove the space ${space.path ?? 'on this machine'}`}
              title="remove this space (the folder itself is untouched)"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {removing ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" size={13} />
              )}
            </button>
          ) : null}
        </div>
      </div>
      <p className="mt-0.5 break-all font-mono text-[0.625rem] text-muted-foreground">{space.path ?? 'no folder recorded'}</p>
      {space.run ? (
        <p className="mt-0.5 break-words font-mono text-[0.625rem] text-muted-foreground">
          {space.run.exitCode === null ? 'no exit code' : `exit ${space.run.exitCode}`}
          {space.run.argv.length > 0 ? ` · ${space.run.argv.join(' ')}` : ''}
        </p>
      ) : null}
      <SpaceNote space={space} disabled={disabled} saving={savingNote} onSave={onSaveNote} />
    </li>
  );
}

/**
 * The note on a space: one sentence about why that folder exists.
 *
 * Optional in the strong sense — a space without one is a space, and the row
 * says `add a note` rather than an empty field, because an always-visible empty
 * input reads as a requirement. Opened by the pencil text, saved on Enter,
 * abandoned on Escape, and closed only when the store says it kept it: a refusal
 * must not throw away the sentence somebody typed.
 */
function SpaceNote({
  space,
  disabled,
  saving,
  onSave,
}: {
  space: DetailProject['workspaces'][number];
  disabled: boolean;
  saving: boolean;
  onSave: (note: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const stored = space.note ?? '';
  const [draft, setDraft] = useState(stored);
  // A poll must not overwrite what is being typed, and leaving the field must not
  // keep a draft the row no longer holds.
  useEffect(() => {
    if (!editing) setDraft(stored);
  }, [stored, editing]);

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        disabled={disabled}
        title={stored ? 'edit the note for this space' : 'say what this folder is for'}
        className="mt-1 flex min-h-6 max-w-full items-start gap-1 text-left text-[0.625rem] text-muted-foreground hover:text-foreground disabled:opacity-50"
      >
        <Pencil aria-hidden="true" size={10} className="mt-0.5 shrink-0" />
        <span className={cn('min-w-0 break-words', stored ? '' : 'italic')}>{stored || 'add a note'}</span>
      </button>
    );
  }

  return (
    <div className="mt-1 flex min-w-0 items-center gap-1">
      <input
        autoFocus
        value={draft}
        maxLength={500}
        placeholder="what is this folder for?"
        aria-label="note for this space"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(stored);
            setEditing(false);
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            void onSave(draft.trim()).then((ok) => {
              if (ok) setEditing(false);
            });
          }
        }}
        className="min-h-7 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-[0.625rem]"
      />
      <button
        type="button"
        onClick={() => {
          void onSave(draft.trim()).then((ok) => {
            if (ok) setEditing(false);
          });
        }}
        disabled={saving}
        aria-label="save the note"
        title="save the note"
        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        {saving ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <Check aria-hidden="true" size={13} />}
      </button>
      <button
        type="button"
        onClick={() => {
          setDraft(stored);
          setEditing(false);
        }}
        aria-label="cancel the note"
        title="cancel"
        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X aria-hidden="true" size={13} />
      </button>
    </div>
  );
}


/**
 * The details tab: what this project is, what it points at, and what it looks
 * like.
 *
 * Four cards in one column, in the order a person reads them: the record (read
 * only, because most of it is a fact rather than a choice), the fields that are
 * choices, then the project's own notes, links and images. A card rather than a
 * grid, because the house style puts rows in one surface separated by hairlines.
 *
 * Every write on this page is one of four: the record's PATCH (which is also the
 * rename and the promotion), a note's or link's POST/PATCH/DELETE, and an image
 * *entry* — a `group` row with its pictures under it, written as one POST for the
 * note and one raw upload per picture. The latter are rows in the store — the same
 * truth stage and prod read — so a screenshot added here is a screenshot on every
 * instance.
 */
function ProjectDetails({
  project,
  machineByStoreId,
  now,
}: {
  project: DetailProject;
  machineByStoreId: Map<string, { id: string; label: string }>;
  now: number;
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <ProjectFacts project={project} machineByStoreId={machineByStoreId} now={now} />
      <ProjectSettings project={project} machineByStoreId={machineByStoreId} />
      <ProjectNotes project={project} now={now} />
      <ProjectLinks project={project} />
      <ProjectImages project={project} now={now} />
    </div>
  );
}

/**
 * One write on the details tab.
 *
 * The body is read as text before it is parsed: a Cloudflare-fronted gateway
 * answers a request whose origin is down with an HTML page, and `res.json()` on
 * that throws `Unexpected token '<'` — which tells nobody anything. The status
 * and the store's own `detail` are what a person can act on.
 */
async function detailsWrite(path: string, init: RequestInit): Promise<Record<string, unknown> | null> {
  const res = await fetch(path, init);
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const said =
      (typeof body?.detail === 'string' && body.detail) || (typeof body?.error === 'string' && body.error) || '';
    throw new Error(
      said ||
        (body
          ? `${res.status} ${res.statusText}`.trim()
          : `the gateway answered ${res.status} with an HTML page — is the gateway up?`),
    );
  }
  return body;
}

/** A card: a header row with its title and one action, then content. */
function DetailsCard({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex min-h-9 items-center gap-2 border-b border-border/60 px-3">
        <h3 className="text-xs text-foreground">{title}</h3>
        {action ? <div className="ml-auto flex items-center gap-1">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** One label/value row of the read-only record. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-b border-border/60 px-3 py-2 last:border-b-0 sm:flex-row sm:items-baseline sm:gap-3">
      <span className="shrink-0 text-[0.625rem] text-muted-foreground sm:w-28">{label}</span>
      <span className="min-w-0 flex-1 break-words text-xs">{children}</span>
    </div>
  );
}

/** A timestamp as both "how long ago" and, on hover, the moment itself. */
function When({ at, now }: { at: number | null | undefined; now: number }) {
  if (!at) return <span className="text-muted-foreground">—</span>;
  return (
    <span title={new Date(at).toLocaleString()}>
      {ago(at, now)} ago <span className="text-muted-foreground">· {new Date(at).toLocaleDateString()}</span>
    </span>
  );
}

/**
 * The record itself: the facts a person checks rather than edits.
 *
 * Everything here already exists in the store — nothing on this card is a field
 * to fill in. It is the answer to "what is this project, actually": which anchor
 * it has, where the repo is, which machines it belongs to, when it last moved.
 */
function ProjectFacts({
  project,
  machineByStoreId,
  now,
}: {
  project: DetailProject;
  machineByStoreId: Map<string, { id: string; label: string }>;
  now: number;
}) {
  // Where the project *is* — a space on a machine — plus the default machine the
  // policy prefers. `placement.ranked` is the routing answer (for a permissive
  // policy, the whole fleet) and it is the placement card's list, not this one:
  // printing it here said "this project is on four machines" about one checkout.
  const defaultMachines = project.policy?.prefer ?? [];
  const on = machinesOnRecord(project.placement.ranked, defaultMachines, project.workspaces);
  const placed = new Set(project.workspaces.map((workspace) => workspace.machineId));
  const preferred = new Set(defaultMachines.filter((storeId) => on.includes(storeId)));

  return (
    <DetailsCard title="project">
      <Fact label="repo">
        {project.repo ? (
          <a
            href={`https://github.com/${project.repo}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-w-0 items-center gap-1 font-mono text-xs text-primary hover:underline"
          >
            <span className="truncate">{project.repo}</span>
            <ExternalLink aria-hidden="true" size={11} className="shrink-0" />
          </a>
        ) : (
          <span className="text-muted-foreground">
            no repo yet — the checkout on a machine is the only copy ({project.anchor ?? 'workspace'} anchor)
          </span>
        )}
      </Fact>
      <Fact label="branch">
        <span className="font-mono">{project.defaultBranch || '—'}</span>
      </Fact>
      <Fact label="anchor">
        <span className="text-muted-foreground">
          {project.anchor === 'workspace'
            ? 'workspace — the folder is the only copy; promotion makes it a repo project'
            : 'repo — any eligible machine can rebuild it from GitHub'}
        </span>
      </Fact>
      <Fact label="state">
        <span className={cn('dot inline-block', `dot-${project.state === 'archived' ? 'unknown' : 'up'}`)} />{' '}
        {project.state}
      </Fact>
      <Fact label="machines">
        {on.length === 0 ? (
          <span className="text-muted-foreground">
            none — no space yet, and no default machine
          </span>
        ) : (
          <span className="flex min-w-0 flex-wrap gap-1">
            {on.map((storeId) => {
              const here = placed.has(storeId);
              // A chip is a claim, and there are two here: "a checkout is on this
              // machine" and "this is where a session starts by default". Named
              // on the chip, so a default with no space yet does not read as one.
              const label = machineByStoreId.get(storeId)?.label ?? storeId;
              const role = here
                ? preferred.has(storeId)
                  ? 'space here · default machine'
                  : 'space here'
                : 'default machine — no space here yet';
              return (
                <span className={MACHINE_CHIP} key={storeId} title={role}>
                  {label}
                  {here ? null : <span className="text-muted-foreground/70"> · default</span>}
                </span>
              );
            })}
          </span>
        )}
      </Fact>
      <Fact label="needs">
        {project.needs.length > 0 ? (
          <span className="flex min-w-0 flex-wrap gap-1">
            {project.needs.map((need) => (
              <span className={MACHINE_CHIP} key={need}>
                {need}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-muted-foreground">nothing declared</span>
        )}
      </Fact>
      <Fact label="created">
        <When at={project.createdAt} now={now} />
      </Fact>
      <Fact label="last edited">
        <When at={project.updatedAt} now={now} />
      </Fact>
      {/* The id is worth showing once: it is *assigned*, so a reader can see that
          the URL is an address and the name above it is only a label. */}
      <Fact label="id">
        <span className="font-mono text-[0.625rem] text-muted-foreground">{project.id}</span>
      </Fact>
    </DetailsCard>
  );
}

/**
 * The project's own record, as a form.
 *
 * Every field is written through the one PATCH the registry exposes — `repo`
 * promotes a workspace-anchored project, the rest are ordinary edits, and `name`
 * is the label the header's pencil edits too. It is safe to write here because
 * the id is assigned rather than derived: a rename is one column, and the URL,
 * the cards and the sessions keep pointing at this project.
 */
function ProjectSettings({
  project,
  machineByStoreId,
}: {
  project: DetailProject;
  machineByStoreId: Map<string, { id: string; label: string }>;
}) {
  const client = useQueryClient();
  // The header's pencil is the shortcut to this same write; this is where the
  // field lives beside the rest of the record. Follow the truth when it changes
  // (a rename from the header, or someone else's), never the local draft.
  const [name, setName] = useState(project.name);
  useEffect(() => setName(project.name), [project.name]);
  const [repo, setRepo] = useState(project.repo ?? '');
  const [branch, setBranch] = useState(project.defaultBranch ?? 'main');
  // The default machine is the policy's preference, not "whatever ranks first".
  // Prefilling it from `ranked[0]` made every project look like it had chosen a
  // default, and a save then wrote that choice down.
  const [machine, setMachine] = useState(project.policy?.prefer?.[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = repo.trim() !== (project.repo ?? '').trim();

  const save = async (promote: boolean) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body: Record<string, unknown> = {};
      // A repo-anchored project can have its repo corrected; a workspace-anchored
      // one is *promoted* by filling it in. Either way the value travels.
      if (name.trim() && name.trim() !== project.name) body.name = name.trim();
      if (repo.trim() && (promote || dirty)) body.repo = repo.trim();
      if (branch.trim()) body.defaultBranch = branch.trim();
      // Only when the default machine actually changed: writing `prefer` on every
      // save rewrote the policy behind an unrelated rename (and the form does not
      // edit `require`/`forbid`, so they are carried over rather than cleared).
      if (machine !== (project.policy?.prefer?.[0] ?? '')) {
        body.policy = {
          prefer: machine ? [machine] : [],
          require: project.policy?.require ?? [],
          forbid: project.policy?.forbid ?? [],
        };
      }
      await detailsWrite(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      await client.invalidateQueries({ queryKey: ['projects'] });
      // A rename also relabels this project's sessions (the gateway keeps that
      // snapshot), so the list that groups by it must not stay on the old word.
      if (body.name) await client.invalidateQueries({ queryKey: ['sessions'] });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const field = 'min-h-9 w-full rounded-md border border-border bg-background px-2 text-xs';

  return (
    <DetailsCard title="edit project info">
      <form
        className="flex flex-col gap-2.5 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save(false);
        }}
      >
        <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
          name (a label — the id and URL do not change when it does)
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} className={field} />
        </label>
        <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
          repo {project.repo ? '(editable — fixing it here re-points the project)' : '(none yet — filling this in promotes the project)'}
          <input
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
            placeholder="owner/name"
            className={`${field} font-mono`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
          default branch
          <input value={branch} onChange={(event) => setBranch(event.target.value)} className={`${field} font-mono`} />
        </label>
        <label className="flex flex-col gap-1 text-[0.625rem] text-muted-foreground">
          default machine (placement prefers it; empty means any eligible machine)
          <select value={machine} onChange={(event) => setMachine(event.target.value)} className={field}>
            <option value="">any eligible machine</option>
            {[...machineByStoreId.entries()].map(([storeId, row]) => (
              <option key={storeId} value={storeId}>
                {row.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
          >
            {busy ? 'saving…' : 'save'}
          </button>
          {!project.repo && repo.trim() ? (
            <button
              type="button"
              onClick={() => void save(true)}
              disabled={busy}
              className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
              title="record the repo and make this project repo-anchored"
            >
              save and promote
            </button>
          ) : null}
          {saved ? <span className="text-[0.6875rem] text-muted-foreground">saved</span> : null}
        </div>
        {error ? <p className="break-words text-[0.6875rem] text-destructive">{error}</p> : null}
      </form>
    </DetailsCard>
  );
}

/** The one address a project's meta rows live at, whatever their type. */
function metaUrl(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/meta`;
}

function metaRowUrl(projectId: string, rowId: string): string {
  return `${metaUrl(projectId)}/${encodeURIComponent(rowId)}`;
}

/**
 * One type's rows, oldest first — the order the store stores them in.
 *
 * One table, a `type` on each row: a note, a link and a screenshot differ in what
 * they *are*, not in how they are kept, so the cards below are three views of one
 * list rather than three lists that could each be missing something.
 */
function metaOf(project: DetailProject, type: MetaRow['type']): MetaRow[] {
  return (project.meta ?? []).filter((row) => row.type === type);
}

/**
 * The project's notes: a list of them, not one paragraph.
 *
 * A note is a row in the store (`project_meta`, type `note`) like a link or a
 * screenshot is, so a project can have a paragraph saying what it is for, a line
 * about the gotcha found last week, and the log entry an agent left behind — each
 * added, edited and removed on its own. Newest first, because the newest is the
 * one someone is looking for; the markdown is rendered so a pasted log, a
 * checklist or a table is still readable.
 *
 * Editing is a disclosure rather than a modal, and it edits *that row*: a
 * textarea in place with save and cancel, Escape to leave. Adding is a textarea
 * at the top of the list, so the newest note is where the composer is.
 */
function ProjectNotes({ project, now }: { project: DetailProject; now: number }) {
  const client = useQueryClient();
  const notes = [...metaOf(project, 'note')].reverse();
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });

  const add = async () => {
    if (!draft.trim()) return;
    setBusy('new');
    setError(null);
    try {
      await detailsWrite(metaUrl(project.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ type: 'note', label: title.trim() || null, body: draft.trim() }),
      });
      setTitle('');
      setDraft('');
      setComposing(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async (note: MetaRow, body: string) => {
    if (!body.trim()) {
      setError('a note needs something in it');
      return;
    }
    setBusy(note.id);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, note.id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ body: body.trim() }),
      });
      setEditing(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (note: MetaRow) => {
    setBusy(note.id);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, note.id), {
        method: 'DELETE',
        headers: { accept: 'application/json' },
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <DetailsCard
      title={`notes${notes.length > 0 ? ` · ${notes.length}` : ''}`}
      action={
        composing ? null : (
          <button
            type="button"
            onClick={() => {
              setComposing(true);
              setError(null);
            }}
            aria-label="add a note"
            title="add a note"
            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Plus aria-hidden="true" size={14} />
          </button>
        )
      }
    >
      {composing ? (
        <div className="flex flex-col gap-2 border-b border-border/60 p-3">
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="title (optional)"
            maxLength={120}
            aria-label="note title"
            className="min-h-9 w-full rounded-md border border-border bg-background px-2 text-xs"
          />
          <textarea
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setComposing(false);
                setDraft('');
                setTitle('');
                setError(null);
              }
            }}
            rows={5}
            placeholder="what this project is for, what it is not, and what to know before touching it — markdown"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void add()}
              disabled={busy === 'new' || !draft.trim()}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
            >
              {busy === 'new' ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <Check aria-hidden="true" size={13} />
              )}
              {busy === 'new' ? 'saving…' : 'add note'}
            </button>
            <button
              type="button"
              onClick={() => {
                setComposing(false);
                setDraft('');
                setTitle('');
                setError(null);
              }}
              className="inline-flex min-h-9 items-center rounded-md px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              cancel
            </button>
            <span className="ml-auto font-mono text-[0.625rem] text-muted-foreground">{draft.length}</span>
          </div>
        </div>
      ) : null}

      {notes.length === 0 && !composing ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          no notes yet — a paragraph that explains the project, a gotcha, what happened last week. One row each.
        </p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li className="border-b border-border/60 px-3 py-2 last:border-b-0" key={note.id}>
              <div className="flex min-w-0 items-start gap-2">
                <div className="min-w-0 flex-1">
                  {note.label ? (
                    <p className="mb-1 truncate text-xs font-medium" title={note.label}>
                      {note.label}
                    </p>
                  ) : null}
                  {editing === note.id ? (
                    <div className="flex flex-col gap-2">
                      <textarea
                        autoFocus
                        value={editDraft}
                        onChange={(event) => setEditDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault();
                            setEditing(null);
                            setError(null);
                          }
                        }}
                        rows={6}
                        className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void save(note, editDraft)}
                          disabled={busy === note.id}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
                        >
                          {busy === note.id ? (
                            <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                          ) : (
                            <Check aria-hidden="true" size={13} />
                          )}
                          save note
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(null);
                            setError(null);
                          }}
                          className="inline-flex min-h-9 items-center rounded-md px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs">
                      <Markdown>{note.body ?? ''}</Markdown>
                    </div>
                  )}
                </div>
                {editing === note.id ? null : (
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="font-mono text-[0.625rem] text-muted-foreground" title={new Date(note.createdAt ?? 0).toLocaleString()}>
                      {ago(note.createdAt ?? null, now)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(note.id);
                        setEditDraft(note.body ?? '');
                        setError(null);
                      }}
                      aria-label={`edit the note ${note.label ?? ''}`.trim()}
                      title="edit this note"
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Pencil aria-hidden="true" size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(note)}
                      disabled={busy === note.id}
                      aria-label={`remove the note ${note.label ?? ''}`.trim()}
                      title="remove this note"
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      {busy === note.id ? (
                        <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 aria-hidden="true" size={13} />
                      )}
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {error ? <p className="px-3 pb-2 break-words text-[0.6875rem] text-destructive">{error}</p> : null}
    </DetailsCard>
  );
}

/**
 * The project's links: a labelled URL each, added where the list is.
 *
 * A row in the store (`project_meta`, type `link`) like a note is, because a link
 * is often one of several and one text column holding them would be a parser
 * with a UI. The bare-host case is handled by the store: `github.com/owner/repo`
 * becomes an https URL, and a scheme a browser would run is refused there rather
 * than here.
 *
 * A row is editable in place, the same shape as a note: a wrong dashboard is
 * corrected rather than removed and retyped, and the link a person wants to fix
 * is usually the one they can see. `PATCH {label, body}` is the store's own write
 * (`patchMeta`), so the address is normalised there exactly as it is on create —
 * and a label cleared back to empty falls back to the address, which is what a
 * link with no name is shown by.
 */
function ProjectLinks({ project }: { project: DetailProject }) {
  const client = useQueryClient();
  const links = metaOf(project, 'link');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });

  const save = async (link: MetaRow) => {
    const href = editUrl.trim();
    if (!href) {
      setError('a link needs an address');
      return;
    }
    setSaving(link.id);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, link.id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        // No label is the store's own fallback to the address, not an empty row.
        body: JSON.stringify({ label: editLabel.trim() || null, body: href }),
      });
      setEditing(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const add = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await detailsWrite(metaUrl(project.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ type: 'link', label: label.trim() || null, body: url.trim() }),
      });
      setLabel('');
      setUrl('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (linkId: string) => {
    setRemoving(linkId);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, linkId), {
        method: 'DELETE',
        headers: { accept: 'application/json' },
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <DetailsCard title={`links${links.length > 0 ? ` · ${links.length}` : ''}`}>
      {links.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          no links yet — a dashboard, a design doc, the PR that started this
        </p>
      ) : (
        <ul>
          {links.map((link) => {
            const href = link.body ?? '';
            const editingThis = editing === link.id;
            const cancel = () => {
              setEditing(null);
              setError(null);
            };
            return (
              <li
                className="flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-1.5 last:border-b-0"
                key={link.id}
              >
                {editingThis ? (
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center">
                    <input
                      autoFocus
                      value={editLabel}
                      onChange={(event) => setEditLabel(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          cancel();
                        }
                      }}
                      placeholder="label (optional)"
                      maxLength={120}
                      aria-label="link label"
                      className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs sm:w-40"
                    />
                    <input
                      value={editUrl}
                      onChange={(event) => setEditUrl(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          cancel();
                        }
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void save(link);
                        }
                      }}
                      placeholder="github.com/owner/repo"
                      aria-label="link url"
                      className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs"
                    />
                  </div>
                ) : (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={href}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 hover:text-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-sm">
                      <span className="truncate">{link.label ?? href}</span>
                      <ExternalLink aria-hidden="true" size={11} className="shrink-0 text-muted-foreground" />
                    </span>
                    <span className="truncate font-mono text-[0.625rem] text-muted-foreground">{href}</span>
                  </a>
                )}
                <div className="flex shrink-0 items-center gap-1">
                  {editingThis ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void save(link)}
                        disabled={saving === link.id || !editUrl.trim()}
                        aria-label={`save the link ${link.label ?? href}`}
                        title="save this link"
                        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                      >
                        {saving === link.id ? (
                          <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check aria-hidden="true" size={13} />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={cancel}
                        aria-label="cancel editing this link"
                        title="cancel"
                        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <X aria-hidden="true" size={13} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(link.id);
                          setEditLabel(link.label ?? '');
                          setEditUrl(href);
                          setError(null);
                        }}
                        aria-label={`edit the link ${link.label ?? href}`}
                        title="edit this link"
                        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Pencil aria-hidden="true" size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void remove(link.id)}
                        disabled={removing === link.id}
                        aria-label={`remove the link ${link.label ?? href}`}
                        title="remove this link"
                        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                      >
                        {removing === link.id ? (
                          <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 aria-hidden="true" size={13} />
                        )}
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* One form, in the card the list is in: a link is added by the row it
          becomes, and a dialog for two fields is a dialog too many. */}
      <form
        className="flex flex-col gap-1.5 border-t border-border/60 p-3 sm:flex-row sm:items-center"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="label (optional)"
          maxLength={120}
          aria-label="link label"
          className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs sm:w-40"
        />
        <input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="github.com/owner/repo"
          aria-label="link url"
          className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs"
        />
        <button
          type="submit"
          disabled={busy || !url.trim()}
          className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
        >
          {busy ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <Plus aria-hidden="true" size={13} />}
          add link
        </button>
      </form>
      {error ? <p className="px-3 pb-2 break-words text-[0.6875rem] text-destructive">{error}</p> : null}
    </DetailsCard>
  );
}

/**
 * The project's images: a list of *entries*, each a note with its pictures.
 *
 * A screenshot rarely travels alone — a before and an after, one screen at three
 * widths, the error and the log that explains it — so the card is not a grid of
 * loose pictures. Each entry is a `group` row in the store (schema v12) carrying
 * an optional title and a description, and every picture under it names that row
 * in `groupId`. `imageEntries` (`lib/imageEntries.ts`) is the read side of that
 * rule: the entries, newest first, with a lone picture drawn as the entry it is.
 *
 * The add form writes two things in this order: the entry (one JSON `POST`), then
 * its pictures (one raw `image/*` body each, with `?group=`). That order is what
 * makes a refusal honest — a picture that fails leaves the entry on screen with
 * the description that says what it was meant to show, instead of an upload with
 * nowhere to put it — and it is why the picked files live in state until the
 * whole batch is through: a retry re-sends what was chosen rather than asking a
 * person to find the same three files again.
 *
 * The bytes are in the store, so a picture added on stage is a picture prod
 * shows. Each thumbnail is one `<img>` at the row's own `/meta/<id>/data` URL — a
 * day-cached, immutable read — so a re-poll of the project costs no bytes.
 *
 * Tapping a thumbnail opens `ImageViewer`: the picture big, next/prev, and the
 * card's pictures as a strip under it. The gallery is the whole card (not one
 * entry's set), in the order the card draws it, because the question a tap asks
 * is "what does this show" and the answer is often the next picture over. What
 * is on screen is the picture's *id*, not its index: the project is re-read every
 * 30 s, and an index would silently point at a different picture after another
 * tab removed one.
 */
function ProjectImages({ project, now }: { project: DetailProject; now: number }) {
  const client = useQueryClient();
  const entries = imageEntries(project.meta ?? []);
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const url = (imageId: string) => `${metaRowUrl(project.id, imageId)}/data`;
  const gallery = imageGallery(entries);
  const viewingIndex = indexOfImage(gallery, viewing);

  // A picture can leave the card while it is on screen: this tab's own remove,
  // or another tab's, arriving with the next poll. Shut the viewer rather than
  // leave it showing nothing, and keep the state honest so the id cannot reseat
  // itself if a row with it ever came back.
  useEffect(() => {
    if (viewing !== null && viewingIndex < 0) setViewing(null);
  }, [viewing, viewingIndex]);
  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });

  /** One file onto this project, filed under `groupId` (null = a lone picture). */
  const send = async (file: File, groupId: string | null) => {
    await detailsWrite(
      `${metaUrl(project.id)}?name=${encodeURIComponent(file.name)}${groupId ? `&group=${encodeURIComponent(groupId)}` : ''}`,
      {
        method: 'POST',
        // The file's own type, not a form wrapper: the store checks it against a
        // closed set and stores the bytes as they are.
        headers: { 'content-type': file.type || 'application/octet-stream', accept: 'application/json' },
        body: file,
      },
    );
  };

  /** Empty the form. The red line is not cleared here: a failure keeps its words. */
  const closeForm = () => {
    setComposing(false);
    setTitle('');
    setNote('');
    setFiles([]);
  };

  /**
   * The add form: the entry first, then every picture picked with it.
   *
   * A refused entry write leaves the draft and the files in the form — nothing
   * was written, so nothing is lost by keeping them. Once the entry exists,
   * though, the form closes on the way out whether every picture landed or not:
   * the entry is on the page with the note and the pictures that did arrive, and
   * its own `add pictures` control is where the rest goes. Re-sending a batch
   * into a second entry would be a duplicate note and duplicate pictures.
   */
  const add = async () => {
    if (files.length === 0) return;
    const picked = files;
    setUploading('the entry');
    setError(null);
    let groupId: string | null = null;
    try {
      const created = await detailsWrite(metaUrl(project.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ type: 'group', label: title.trim() || null, body: note.trim() }),
      });
      groupId = typeof created?.id === 'string' ? created.id : null;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setUploading(null);
      return;
    }

    closeForm();
    for (const file of picked) {
      setUploading(file.name);
      try {
        await send(file, groupId);
      } catch (err) {
        setError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        // The card shows one picture at a time as it lands — a part-way failure
        // is readable exactly because the ones that arrived are already there.
        await refresh();
      }
    }
    setUploading(null);
  };

  /** More pictures into an entry that already exists. */
  const addTo = async (entry: ImageEntry, picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    setError(null);
    for (const file of Array.from(picked)) {
      setUploading(file.name);
      try {
        await send(file, entry.id);
      } catch (err) {
        setError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        await refresh();
      }
    }
    setUploading(null);
  };

  const save = async (entry: ImageEntry) => {
    setSaving(entry.id);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, entry.id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ label: editTitle.trim() || null, body: editNote.trim() }),
      });
      setEditing(null);
      await refresh();
    } catch (err) {
      // A refusal keeps the fields open with its own words under them: reopening
      // with the text thrown away turns one typo into two.
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  /** One row: a lone picture, or an entry — whose pictures the store takes with it. */
  const remove = async (id: string) => {
    setRemoving(id);
    setError(null);
    try {
      await detailsWrite(metaRowUrl(project.id, id), { method: 'DELETE', headers: { accept: 'application/json' } });
      setConfirming(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(null);
    }
  };

  const pictureCount = entries.reduce((total, entry) => total + entry.images.length, 0);

  /**
   * The list as blocks: a run of pictures with no note is one grid (the shape
   * this card always had — five screenshots must not become five screens), and
   * a described entry is its own row. Order is `imageEntries`' own, so whichever
   * was added last is still first, whichever kind it is.
   */
  const blocks: Array<{ kind: 'lone'; entries: ImageEntry[] } | { kind: 'entry'; entry: ImageEntry }> = [];
  for (const entry of entries) {
    if (entry.group) {
      blocks.push({ kind: 'entry', entry });
      continue;
    }
    const last = blocks.at(-1);
    if (last && last.kind === 'lone') last.entries.push(entry);
    else blocks.push({ kind: 'lone', entries: [entry] });
  }

  return (
    <>
      <DetailsCard
        title={`images${pictureCount > 0 ? ` · ${pictureCount}` : ''}`}
      action={
        composing ? null : (
          <button
            type="button"
            onClick={() => {
              setComposing(true);
              setError(null);
            }}
            aria-label="add images"
            title="add a set of images, with a note"
            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ImagePlus aria-hidden="true" size={14} />
          </button>
        )
      }
    >
      {composing ? (
        <div className="flex flex-col gap-1.5 border-b border-border/60 p-3">
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="title (optional) — login at 420"
            maxLength={120}
            aria-label="image entry title"
            className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs"
          />
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeForm();
                setError(null);
              }
            }}
            rows={3}
            maxLength={IMAGE_NOTE_MAX}
            placeholder="what these show — the error, the screen, the log that explains it"
            aria-label="image entry note"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              title="PNG, JPEG, WebP or GIF, up to 4 MB each"
            >
              <ImagePlus aria-hidden="true" size={13} />
              {files.length === 0 ? 'choose images' : `${files.length} chosen`}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="sr-only"
                onChange={(event) => {
                  setFiles(Array.from(event.target.files ?? []));
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => void add()}
              disabled={uploading !== null || files.length === 0}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <Plus aria-hidden="true" size={13} />
              )}
              {uploading ? `uploading ${uploading}` : 'add entry'}
            </button>
            <button
              type="button"
              onClick={() => {
                closeForm();
                setError(null);
              }}
              className="inline-flex min-h-9 items-center rounded-md px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              cancel
            </button>
            <span className="ml-auto font-mono text-[0.625rem] text-muted-foreground">{note.length}</span>
          </div>
          <p className="text-[0.6875rem] text-muted-foreground">
            one note covers every picture chosen here — the entry can take more later
          </p>
        </div>
      ) : null}

      {entries.length === 0 && !composing ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          no images yet — a screenshot of the thing, so the next person can see it. Add one, or a set with a note.
        </p>
      ) : (
        <ul>
          {blocks.map((block, index) => {
            // Pictures with no note are the grid this card always was: a row per
            // thumbnail would make five screenshots a page of five screens. The
            // run is drawn where it falls in the order, so a described entry
            // added since still reads newest-first above or below it.
            if (block.kind === 'lone')
              return (
                <li className="border-b border-border/60 p-3 last:border-b-0" key={`lone-${index}`}>
                  <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {block.entries.map((entry) => {
                      const image = entry.images[0];
                      if (!image) return null;
                      const label = image.label ?? 'image';
                      return (
                        <li className="group relative min-w-0" key={image.id}>
                          <button
                            type="button"
                            onClick={() => setViewing(image.id)}
                            data-action="open-image"
                            aria-label={`preview the image ${label}`}
                            title={`${label} — open it, and step through the rest`}
                            className="block w-full overflow-hidden rounded-md border border-border"
                          >
                            <img
                              src={url(image.id)}
                              alt={label}
                              loading="lazy"
                              className="h-28 w-full bg-muted/30 object-cover"
                            />
                          </button>
                          <span className="mt-0.5 block truncate font-mono text-[0.625rem] text-muted-foreground" title={label}>
                            {label}
                          </span>
                          <button
                            type="button"
                            onClick={() => void remove(image.id)}
                            disabled={removing === image.id}
                            aria-label={`remove the image ${label}`}
                            title="remove this image"
                            className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded-md bg-background/90 text-muted-foreground opacity-90 hover:text-foreground disabled:opacity-50"
                          >
                            {removing === image.id ? (
                              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                            ) : (
                              <X aria-hidden="true" size={13} />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            const entry = block.entry;
            const editingThis = editing === entry.id;
            const confirmingThis = confirming === entry.id;
            const name = entry.title ?? entry.images[0]?.label ?? 'images';
            return (
              <li className="border-b border-border/60 px-3 py-2 last:border-b-0" key={entry.id}>
                {/* A phone gives the note the whole width and puts the marks under
                    the pictures; a wide screen keeps them on the entry's line. The
                    note is prose, and 220 px of it wrapped to five lines was the
                    first version of this row. */}
                <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-start sm:gap-2">
                  <div className="min-w-0 flex-1">
                    {editingThis ? (
                      <div className="flex flex-col gap-1.5">
                        <input
                          autoFocus
                          value={editTitle}
                          onChange={(event) => setEditTitle(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              setEditing(null);
                              setError(null);
                            }
                          }}
                          placeholder="title (optional)"
                          maxLength={120}
                          aria-label="image entry title"
                          className="min-h-9 min-w-0 rounded-md border border-border bg-background px-2 text-xs"
                        />
                        <textarea
                          value={editNote}
                          onChange={(event) => setEditNote(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              setEditing(null);
                              setError(null);
                            }
                          }}
                          rows={3}
                          maxLength={IMAGE_NOTE_MAX}
                          placeholder="what these show"
                          aria-label="image entry note"
                          className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void save(entry)}
                            disabled={saving === entry.id}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
                          >
                            {saving === entry.id ? (
                              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check aria-hidden="true" size={13} />
                            )}
                            {saving === entry.id ? 'saving…' : 'save entry'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(null);
                              setError(null);
                            }}
                            aria-label="cancel editing this entry"
                            title="cancel"
                            className="inline-flex min-h-9 items-center rounded-md px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {entry.title ? (
                          <p className="mb-1 truncate text-xs font-medium" title={entry.title}>
                            {entry.title}
                          </p>
                        ) : null}
                        {entry.note ? (
                          <div className="text-xs" title={entry.note}>
                            <Markdown>{entry.note}</Markdown>
                          </div>
                        ) : null}
                        {entry.images.length === 0 ? (
                          <p className="mt-1 text-[0.6875rem] text-muted-foreground">
                            no pictures in this entry yet — add some, or remove it
                          </p>
                        ) : (
                          <ul className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                            {entry.images.map((image) => {
                              const label = image.label ?? 'image';
                              return (
                                <li className="group relative min-w-0" key={image.id}>
                                  <button
                                    type="button"
                                    onClick={() => setViewing(image.id)}
                                    data-action="open-image"
                                    aria-label={`preview the image ${label}`}
                                    title={`${label} — open it, and step through the rest`}
                                    className="block w-full overflow-hidden rounded-md border border-border"
                                  >
                                    <img
                                      src={url(image.id)}
                                      alt={label}
                                      loading="lazy"
                                      className="h-28 w-full bg-muted/30 object-cover"
                                    />
                                  </button>
                                  <span
                                    className="mt-0.5 block truncate font-mono text-[0.625rem] text-muted-foreground"
                                    title={label}
                                  >
                                    {label}
                                  </span>
                                  {/* One picture out of a set: removes that row, not the entry. */}
                                  <button
                                    type="button"
                                    onClick={() => void remove(image.id)}
                                    disabled={removing === image.id}
                                    aria-label={`remove the image ${label}`}
                                    title={entry.group ? 'remove this picture from the entry' : 'remove this image'}
                                    className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded-md bg-background/90 text-muted-foreground opacity-90 hover:text-foreground disabled:opacity-50"
                                  >
                                    {removing === image.id ? (
                                      <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <X aria-hidden="true" size={13} />
                                    )}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                  {editingThis ? null : (
                    <div className="flex shrink-0 items-center gap-1 self-end sm:self-start">
                      <span
                        className="font-mono text-[0.625rem] text-muted-foreground"
                        title={new Date(entry.createdAt ?? 0).toLocaleString()}
                      >
                        {ago(entry.createdAt ?? null, now)}
                      </span>
                      {entry.group ? (
                        <>
                          <label
                            className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                            aria-label={`add pictures to ${name}`}
                            title="add pictures to this entry"
                          >
                            <ImagePlus aria-hidden="true" size={13} />
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              multiple
                              className="sr-only"
                              onChange={(event) => {
                                void addTo(entry, event.target.files);
                                // Clear it, or picking the same file twice is not an event.
                                event.target.value = '';
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(entry.id);
                              setEditTitle(entry.title ?? '');
                              setEditNote(entry.note ?? '');
                              setError(null);
                            }}
                            aria-label={`edit the entry ${name}`}
                            title="edit this entry's title and note"
                            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <Pencil aria-hidden="true" size={13} />
                          </button>
                        </>
                      ) : null}
                      {!entry.group ? null : confirmingThis ? (
                        <button
                          type="button"
                          onClick={() => void remove(entry.id)}
                          disabled={removing === entry.id}
                          aria-label={`confirm removing ${name}`}
                          title={
                            entry.group && entry.images.length > 0
                              ? `remove this entry and its ${entry.images.length} picture${entry.images.length === 1 ? '' : 's'}`
                              : 'remove this entry'
                          }
                          className="inline-flex min-h-9 items-center gap-1 rounded-md border border-destructive/50 px-2 text-[0.6875rem] text-destructive hover:bg-destructive/10 disabled:opacity-50"
                        >
                          {removing === entry.id ? (
                            <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 aria-hidden="true" size={12} />
                          )}
                          {entry.group && entry.images.length > 0 ? `remove · ${entry.images.length}` : 'remove'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirming(entry.id)}
                          aria-label={`remove ${name}`}
                          title={entry.group ? 'remove this entry' : 'remove this image'}
                          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Trash2 aria-hidden="true" size={13} />
                        </button>
                      )}
                      {confirmingThis ? (
                        <button
                          type="button"
                          onClick={() => setConfirming(null)}
                          aria-label="keep this entry"
                          title="cancel"
                          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <X aria-hidden="true" size={13} />
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {error ? <p className="px-3 pb-2 break-words text-[0.6875rem] text-destructive">{error}</p> : null}
      </DetailsCard>

      {/* The viewer is a sibling of the card, not a child of a row: it portals
          itself to `body`, and one instance for the card is what lets next/prev
          walk every picture on it. */}
      {viewing !== null && viewingIndex >= 0 ? (
        <ImageViewer
          images={gallery.map((image) => ({ ...image, url: url(image.id) }))}
          index={viewingIndex}
          onIndex={(next) => {
            const picked = gallery[next];
            if (picked) setViewing(picked.id);
          }}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </>
  );
}
