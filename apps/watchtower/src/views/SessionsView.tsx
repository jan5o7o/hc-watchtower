// Sessions: create a named herdr workspace with a pi agent, and talk to it.
//
// Layout is master–detail from `lg` up (list beside the transcript) and
// list-then-full-screen-chat on phones. Creating a session opens its chat
// immediately, because the session exists to be talked to — making the user
// find it in a list afterwards is a step with no purpose.
import { useMemo, useState, useEffect, useRef } from 'react';
import {
  Archive,
  Box,
  Clock,
  History,
  Loader2,
  MessagesSquare,
  MoreVertical,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useFleet } from '../hooks/useFleet';
import {
  useAdoptSession,
  useCloseSession,
  useResumeSession,
  useCreateSession,
  useReconcileSessions,
  useSessions,
  type SessionRecord,
  type SessionState,
} from '../hooks/useSessions';
import SessionChat from './SessionChat';
import Collapsible from '../components/Collapsible';
import DeleteSessionButton from '../components/DeleteSessionButton';
import TabBar from '../components/TabBar';
import Drawer from '../components/ui/smoothui-drawer';
import AILoader from '../components/ui/ai-loader';
import { placeLabel } from '../lib/place';
import { nameHint } from '../lib/sessionName';
import { useDrawerFocus } from '../lib/useDrawerFocus';
import { STATE_TONE } from '../lib/sessionTone';
import { BUCKET_LABEL } from '../lib/activity';
import {
  isActivityTab,
  partitionSessions,
  SESSION_TABS,
  sessionTabCounts,
  type RankedRow,
  type SessionTab,
} from '../lib/sessionTabs';
import { cn } from '../lib/utils';
import { useNav } from '../hooks/useNav';
import { useWorktrees } from '../hooks/useWorktrees';
import MachineDot from '../components/MachineDot';
import { useMachineColors } from '../hooks/useMachineColors';
import { PageHeader } from '../components/shell/PageHeader';
import { useProjectsNav } from '../hooks/useProjects';
import { lookupDirs, splitDirPath } from '../lib/dirCache';
import { IndexSkeleton } from '../components/Skeletons';

// Every row from `GET /api/sessions` carries the watchtower project it was filed
// under; both fields are null for a direct session. The shared record type has
// not caught up yet, so the view reads them through this alias instead of
// casting at each use.
type SessionRow = SessionRecord & {
  project_id?: string | null;
  project_name?: string | null;
};



const STATE_TEXT: Record<SessionState, string> = {
  pending: 'creating',
  created: 'starting',
  running: 'running',
  failed: 'failed',
  closed: 'closed',
};

const DOT: Record<SessionState, string> = {
  pending: 'starting',
  created: 'starting',
  running: 'up',
  failed: 'down',
  closed: 'unknown',
};

function ago(ms: number | null, now: number): string {
  if (!ms) return 'never';
  const d = Math.max(0, now - ms);
  if (d < 5_000) return 'now';
  if (d < 60_000) return `${Math.floor(d / 1_000)}s`;
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h`;
  return `${Math.floor(d / 86_400_000)}d`;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

// A filled field, not a bordered box: on a card, `bg-muted` gives the row its
// shape without a second rule competing with the card's own border.
const inputClass =
  'min-h-9 w-full rounded-md border border-input bg-muted px-3 text-sm outline-none focus:ring-1 focus:ring-ring';

// The five tabs, with the same icons the shared activity bar uses for the first
// three. `closed` (a record) and `untracked` (a live pane herdr sees that this
// app does not track) are the two this index adds on top of the shared rule.
const TAB_ICON: Record<SessionTab, LucideIcon> = {
  active: Zap,
  stale: Clock,
  archived: Archive,
  closed: History,
  untracked: Box,
};

function tabLabel(id: SessionTab): string {
  if (id === 'closed') return 'Closed';
  if (id === 'untracked') return 'Not tracked';
  return BUCKET_LABEL[id];
}

/** Each tab's hover sentence: what it holds, in the words of the thing it holds. */
const TAB_TITLE: Record<SessionTab, string> = {
  active: 'sessions with activity in the last five days, newest first',
  stale: 'sessions nobody has touched in five days — closed records moved to closed',
  archived: 'sessions put away with their project — they still exist, and can be restored',
  closed: 'sessions that have ended — a record, opened where it sits',
  untracked: 'live panes herdr can see that this app is not tracking yet',
};

interface RowGroup {
  key: string;
  label: string;
  rows: SessionRow[];
  at: number;
}

// Split ranked rows into project groups (newest group first) and the direct
// ones with no project. A group is as recent as its newest session, which is
// the same ordering rule as the rows inside it. Used by both the activity tabs
// and the closed tab, so a closed record groups under its project too.
function groupEntries(entries: RankedRow<SessionRow>[]): { groups: RowGroup[]; direct: SessionRow[] } {
  const groups = new Map<string, RowGroup>();
  const direct: SessionRow[] = [];
  for (const entry of entries) {
    const row = entry.row;
    if (!row.project_id) {
      direct.push(row);
      continue;
    }
    const label = row.project_name ?? row.project_id;
    const existing = groups.get(label);
    if (existing) {
      existing.rows.push(row);
      existing.at = Math.max(existing.at, entry.activity.at);
    } else {
      groups.set(label, { key: label, label, rows: [row], at: entry.activity.at });
    }
  }
  return {
    groups: [...groups.values()].sort((a, b) => b.at - a.at || a.label.localeCompare(b.label)),
    direct,
  };
}

export default function SessionsView() {
  const sessions = useSessions();
  const projects = useProjectsNav();
  const fleet = useFleet();
  const create = useCreateSession();
  const close = useCloseSession();
  const reconcile = useReconcileSessions();
  const adopt = useAdoptSession();
  const resume = useResumeSession();
  const [alert, setAlert] = useState<{ title: string; body: string } | null>(null);
  const [dirs, setDirs] = useState<{ path: string; name: string }[]>([]);
  const [dirIndex, setDirIndex] = useState(-1);
  const [dirsOpen, setDirsOpen] = useState(false);
  const [createFolder, setCreateFolder] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);
  const [pathHint, setPathHint] = useState<string | null>(null);

  const [machineId, setMachineId] = useState('');
  const [name, setName] = useState('');
  // The name hc gets is assigned per session (`wt-<row>-<tag>`), so the form
  // shows the shape rather than pretending to predict it; null while empty.
  const hint = nameHint(name);
  const [cwd, setCwd] = useState('~');
  const [formOpen, setFormOpen] = useState(false);
  // The page's actions live behind one vertical ⋯ (create / cancel, reconcile).
  // Local state because it is a disclosure, not a place — the same rule the
  // project page's header menu follows.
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
  // The project a create was launched from. Kept apart from the URL values so
  // the × on the chip can drop the project while the folder it carried stays.
  const [projectContext, setProjectContext] = useState<{ id: string; name: string | null } | null>(null);
  // The open session lives in the URL, so a refresh keeps you in the same chat
  // and the link can be shared. The names are kept so existing call sites work.
  const nav = useNav();
  const openId = nav.session;
  const setOpenId = nav.setSession;
  const from = nav.from;
  const fromProject = nav.fromProject;
  const fromProjectName = nav.fromProjectName;
  const setMany = nav.setMany;
  const ctxMachineParam = nav.ctxMachine;
  const ctxProject = nav.ctxProject;
  const ctxProjectName = nav.ctxProjectName;
  const cwdParam = nav.cwd;
  const compose = nav.compose;
  /**
   * The project's worktrees, when this form was opened from one.
   *
   * Read only with a project in the URL: a direct session has no worktrees to
   * offer, and a fleet-wide list of every checkout of every project would be a
   * menu nobody could use. The chips set machine + cwd together, because a
   * worktree is a (machine, path) pair — half of it is a session in the wrong
   * place.
   */
  const worktrees = useWorktrees(ctxProject ?? '', Boolean(ctxProject));
  const worktreeChoices = useMemo(
    () => (worktrees.data?.worktrees ?? []).filter((entry) => entry.exists !== false),
    [worktrees.data],
  );


  // The created session straight from the POST response, so the chat appears at
  // once instead of waiting for the list refetch to catch up.
  const [justCreated, setJustCreated] = useState<SessionRecord | null>(null);
  // A chat URL whose session is not in the list gets one extra read before the
  // view says it is gone: a refetch that started before the row was written can
  // land after the navigation, and re-asking is cheaper than a wrong answer.
  const retriedOpen = useRef<string | null>(null);
  // Which of the five tabs is open (see `partitionSessions` below). Local
  // state: it is a view of this page, not a place to link to — the same call
  // the tabs inside a project make.
  const [tab, setTab] = useState<SessionTab>('active');
  /**
   * The project groups a person has shut, by group key.
   *
   * A group is **open unless asked**, which is the opposite default from a
   * machine card: here the rows are the point of the page, and the grouping is
   * the filing around them, so folding is something a reader does to get a long
   * list out of the way — not something every visit has to undo. "Shut" rather
   * than "open" is what makes a group that appears later (a new project's
   * first session) arrive open like the rest.
   *
   * The set lives in the view, keyed by the group's own key, and not in each
   * `Collapsible`: the list is re-derived on every poll, so a self-managed row
   * would be fine only while React kept the same instance — and a caller that
   * ever needs to open one group from elsewhere (the way the machines page opens
   * a card from its banner) cannot ask an uncontrolled row to do it.
   */
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const setGroupOpen = (key: string, open: boolean) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const rows = useMemo<SessionRow[]>(
    () => (sessions.data ?? []) as SessionRow[],
    [sessions.data],
  );

  // Two sections, in the same rhythm as the untracked list below: sessions that
  // belong to a project (grouped, newest activity first) and direct ones. A
  // session with no project id is direct even if a name somehow stuck to it;
  // anything without a name is grouped under its id rather than shown unnamed.
  // Both are derived from `selectedEntries` (see the five-tab bar below) so
  // the tab and the rows cannot disagree. Declared there, because
  // `selectedEntries` is what they read.


  const machines = (fleet.data?.machines ?? []).filter((m) => m.reachable);
  // Labels are read from the fleet tree — workspaces and tabs — so a row can say
  // "(tab 2)" instead of the same label twice. Unreachable machines are kept
  // for the lookup: their cached workspaces still name a session's place.
  const machineById = useMemo(
    () => new Map((fleet.data?.machines ?? []).map((machine) => [machine.id, machine])),
    [fleet.data],
  );
  // The same palette the machines page and the project surfaces draw: a row's
  // machine has one colour, whichever page names it, and a machine this gateway
  // cannot see gets no dot rather than an invented one.
  const colors = useMachineColors();
  // Live pi sessions herdr can see that this app has not been told about: a
  // session started by hand in herdr is still readable, because herdr reports
  // its transcript path. Only sessions with a path can be opened.
  const trackedPaths = useMemo(() => new Set(rows.map((r) => r.session_path).filter(Boolean)), [rows]);
  // The alert sheet is a third user of the vendored drawer, and it opened with
  // focus on `<body>` like the other two: the trigger is a row in the untracked
  // list, so the first Tab after it opened walked the list behind the overlay.
  // Same caller-side fix as the model picker — see `useDrawerFocus`.
  const alertFocusRef = useDrawerFocus<HTMLDivElement>(alert !== null);

  const discoverable = useMemo(
    () =>
      machines.flatMap((machine) =>
        (machine.agents ?? [])
          // Path-less agents are listed too, on purpose: they are the sessions
          // that cannot be read (no pi integration on that machine), and hiding
          // them left the reader wondering where the session went.
          .filter((agent) => !agent.session_path || !trackedPaths.has(agent.session_path))
          .map((agent) => ({ machine, agent, viewable: Boolean(agent.session_path) })),
      ),
    [machines, trackedPaths],
  );
  // Whether every row in that list belongs to the same machine. It was the same
  // word on all 24 rows, and repeating it pushed the part that actually tells two
  // rows apart — the tab — off the end of a 108px line.
  const oneMachine = new Set(discoverable.map((row) => row.machine.id)).size === 1;
  // Clears or sets several URL parameters in a single write. `replace` by
  // default: these steps are housekeeping (a consumed prefill, a dropped
  // project), not a place the reader would want the back button to return to.
  // The Projects view sends `compose=1` with the project, its folder and its
  // gateway machine. Applied once per distinct set of values, so edits to the
  // fields survive a re-render while a fresh link still wins over them.
  const prefillKey = compose === '1' ? JSON.stringify([ctxProject, ctxProjectName, cwdParam]) : null;
  const appliedPrefill = useRef<string | null>(null);
  useEffect(() => {
    if (prefillKey === null) {
      appliedPrefill.current = null;
      return;
    }
    if (appliedPrefill.current === prefillKey) return;
    appliedPrefill.current = prefillKey;
    setFormOpen(true);
    setProjectContext(ctxProject ? { id: ctxProject, name: ctxProjectName } : null);
    if (cwdParam) setCwd(cwdParam);
  }, [prefillKey, ctxProject, ctxProjectName, cwdParam]);

  // The machine list arrives after the URL does, so a prefilled machine is
  // picked up in a second pass — and only if this app actually knows that id.
  // Applied once per prefill, so a machine the reader picks by hand is not
  // overridden by the fleet refetching underneath them.
  //
  // `ctxMachine` is the *compose form's* target, not a filter: the project list's
  // start-session link knows which machine the project lives on and says so. It
  // is cleared wherever `compose` is (a leftover would open the next form aimed
  // at a machine nobody chose).
  const appliedMachineFor = useRef<string | null>(null);
  useEffect(() => {
    if (compose !== '1' || !ctxMachineParam || prefillKey === null) return;
    if (appliedMachineFor.current === prefillKey) return;
    if (!machines.some((m) => m.id === ctxMachineParam)) return;
    appliedMachineFor.current = prefillKey;
    setMachineId(ctxMachineParam);
  }, [compose, ctxMachineParam, machines, prefillKey]);

  // New session here means a *direct* one: no project context, and none of the
  // prefill parameters left in the URL to open the form pointed at a project
  // the reader has just left.
  const startDirect = () => {
    if (formOpen && projectContext === null) {
      setFormOpen(false);
      return;
    }
    setProjectContext(null);
    setCwd('~');
    appliedPrefill.current = null;
    appliedMachineFor.current = null;
    setMany(
      { ctxProject: null, ctxProjectName: null, ctxMachine: null, cwd: null, compose: null },
      { replace: true },
    );
    setFormOpen(true);
  };

  // The × on the chip turns this create into a direct session. The folder stays:
  // it is still where the reader wants to work, it just is not filed anywhere.
  const clearProject = () => {
    setProjectContext(null);
    appliedPrefill.current = JSON.stringify([null, null, cwdParam]);
    setMany({ project: null, projectName: null }, { replace: true });
  };

  // Deliberately looked up in the *unfiltered* list: a deep link carries both a
  // session and a machine, and if they disagree the session is what the reader
  // asked for, so it must open rather than silently render an empty panel.
  /**
   * Closing a chat goes back where it was opened: the project page when you came
   * from one, otherwise the list. Clearing `from` matters — a leftover `from`
   * would send the *next* chat back to a project you left long ago.
   */
  const closeChat = () => {
    if (from === 'project' && fromProject) {
      setMany({
        tab: 'projects',
        project: fromProject,
        projectName: fromProjectName,
        session: null,
        from: null,
        fromProject: null,
        fromProjectName: null,
      });
      return;
    }
    setOpenId(null);
  };

  const open = openId
    ? (sessions.data ?? []).find((s) => s.id === openId) ?? (justCreated?.id === openId ? justCreated : null)
    : null;
  useEffect(() => {
    if (!openId || open || sessions.isFetching) return;
    if (retriedOpen.current === openId) return;
    retriedOpen.current = openId;
    // Not in the dependency list: react-query's `refetch` is stable, and
    // including the query object here would re-run the effect on every render.
    void sessions.refetch();
  }, [openId, open, sessions.isFetching]);
  const now = Date.now();
  const live = rows.filter((s) => s.state === 'running' || s.state === 'pending' || s.state === 'created').length;

  /**
   * The same three tabs as the projects page, from the same five-day rule
   * (`lib/activity.ts`).
   *
   * A session's own last activity says active or stale; **a session of an
   * archived project is archived**, because archiving is a property of the
   * project and this list has no flag of its own. That is also why the archived
   * tab is not empty in practice: it is where the sessions of everything you put
   * away end up, instead of cluttering the list you actually work from.
   */
  const projectStateById = useMemo(
    () => new Map((projects.data ?? []).map((project) => [project.id, project.state])),
    [projects.data],
  );
  // Partition the tracked rows into the activity list (non-closed) and the
  // closed list — the two halves of the five-tab bar. The activity list drives
  // the three activity tabs; closed is the home of every closed record.
  const { activity: ranked, closed: closedRanked } = useMemo(
    () => partitionSessions(rows, projectStateById, now),
    [rows, now, projectStateById],
  );
  // Counts only after the read lands — a `0` while the list is in flight is a
  // claim about the world that has not been checked yet.
  const counts: Record<SessionTab, number> | null = sessions.isPending
    ? null
    : sessionTabCounts({ activity: ranked, closed: closedRanked }, discoverable.length);
  // Which rows this tab shows. The three activity tabs read the ranked
  // non-closed list; `closed` reads the closed half; `untracked` has no rows of
  // its own — its list is the full-screen untracked panes below.
  const selectedEntries = useMemo(() => {
    if (tab === 'closed') return closedRanked;
    if (tab === 'untracked') return [];
    return ranked.filter((entry) => entry.bucket === tab);
  }, [tab, ranked, closedRanked]);
  const { groups: projectGroups, direct: directRows } = useMemo(() => groupEntries(selectedEntries), [selectedEntries]);

  // Directory suggestions: debounced because each keystroke is an ssh round trip
  // on a remote machine, and empty results are normal while a path is half-typed.
  useEffect(() => {
    if (!dirsOpen || !machineId) return;
    // Only the *directory* is fetched, once per TTL; prefixes are filtered from
    // memory, so typing back over a path costs nothing.
    const { dir, prefix } = splitDirPath(cwd);
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void lookupDirs(machineId, dir)
        .then(({ entries }) => {
          if (cancelled) return;
          const matching = entries.filter((entry) => entry.name.startsWith(prefix));
          setDirs(matching);
          setDirIndex(matching.length > 0 ? 0 : -1);
        })
        .catch(() => {
          if (!cancelled) setDirs([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [cwd, machineId, dirsOpen]);

  const acceptDir = (suggestion: { path: string } | undefined) => {
    if (!suggestion) return;
    setCwd(suggestion.path.endsWith('/') ? suggestion.path : `${suggestion.path}/`);
    setDirsOpen(false);
    setDirs([]);
  };

  const adoptOne = (
    machineId: string,
    agent: { session_path: string | null; pane_id: string; name: string | null; title: string | null },
  ) => {
    if (!agent.session_path) {
      setAlert({
        title: 'No log to read',
        body: 'This pane does not report a pi transcript path, which means the pi integration is not installed on that machine. The session is only visible in herdr.',
      });
      return;
    }
    adopt.mutate(
      {
        machineId,
        sessionPath: agent.session_path,
        paneId: agent.pane_id,
        agentName: agent.name,
        title: agent.title ?? agent.name,
      },
      {
        onSuccess: (result) => {
          if (result.ok && result.session) {
            setOpenId(result.session.id);
            return;
          }
          setAlert({
            title: 'That log is not readable',
            body:
              result.error ??
              'The transcript file is gone or the machine cannot be read right now. Open the session in herdr to see it.',
          });
        },
      },
    );
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!machineId || !name.trim() || create.isPending) return;

    // Resolve the folder first: the field accepts `~` and half-typed paths, and
    // the session should start where the reader pointed, not wherever the
    // workspace command happens to resolve it.
    setPathError(null);
    let resolved = cwd;
    try {
      const res = await fetch('/api/dirs/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ machineId, path: cwd, create: createFolder }),
      });
      const check = (await res.json()) as { ok: boolean; resolved?: string; exists?: boolean; error?: string };
      if (!check.ok) {
        setPathError(check.error ?? 'that folder could not be checked');
        return;
      }
      if (!check.exists) {
        const label = machines.find((m) => m.id === machineId)?.label ?? machineId;
        setPathError(`${cwd} does not exist on ${label} — tick “create the folder” or pick another.`);
        return;
      }
      if (check.resolved) resolved = check.resolved;
    } catch {
      setPathError('could not reach that machine to check the folder');
      return;
    }

    // `projectId` and `projectName` are what file the session under a project;
    // a direct session sends neither key, which the server reads as no project.
    const payload: { machineId: string; name: string; cwd: string; projectId?: string; projectName?: string } = {
      machineId,
      name: name.trim(),
      cwd: resolved,
    };
    if (projectContext) {
      payload.projectId = projectContext.id;
      payload.projectName = projectContext.name ?? '';
    }

    create.mutate(payload, {
      onSuccess: (result) => {
        if (!result.ok || !result.session) return;
        setName('');
        setCwd('');
        setFormOpen(false);
        setProjectContext(null);
        // Straight into the conversation: the session exists to be talked to.
        setJustCreated(result.session);
        // **One** navigation. This used to be `setOpenId` followed by a second
        // `setMany` that cleared the prefill — and that second call built its
        // target from the URL of the render that had no session yet, so it
        // dropped the session again and the reader got the index for the length
        // of a router commit. The session travels in the same write as the
        // cleared prefill, so there is no window in which the URL says "list".
        setMany(
          {
            session: result.session.id,
            compose: null,
            project: null,
            projectName: null,
            cwd: null,
            ctxMachine: null,
          },
          { replace: true },
        );
      },
    });
  };

  // One row, used by both sections. The project chip is redundant with the group
  // label on purpose: at a glance the grouping should still read while the eye
  // is running down the list rather than across the headings.
  const renderRow = (session: SessionRow) => {
    const active = session.id === openId;
    const machine = machineById.get(session.machine_id);
    const machineLabel = machine?.label ?? session.machine_id;
    const place = placeLabel(machine, session);
    const projectLabel = session.project_id ? (session.project_name ?? session.project_id) : null;
    return (
      <li key={session.id} className={cn('border-b border-border/60 last:border-b-0', active && 'bg-accent/60')}>
        <div className="flex items-center gap-1 pr-1.5">
          <button
            type="button"
            onClick={() => setOpenId(session.id)}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 text-left"
          >
            <span className={cn('dot', `dot-${DOT[session.state]}`)} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-1.5">
                <span className="truncate text-sm">{session.title ?? session.agent_name}</span>
                <span className="ml-auto shrink-0 font-mono text-[0.625rem] text-muted-foreground">
                  {ago(session.last_seen, now)}
                </span>
              </span>
              <span className="mt-0.5 flex items-center gap-1.5">
                <span
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-[0.625rem] font-medium',
                    STATE_TONE[session.state],
                  )}
                >
                  {STATE_TEXT[session.state]}
                </span>
                {projectLabel ? (
                  <span
                    title={projectLabel}
                    className="max-w-24 shrink-0 truncate rounded-full border border-border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground"
                  >
                    {projectLabel}
                  </span>
                ) : null}
                {/* The checkout it was created in, when that was a worktree. The
                    gateway resolves it from the cwd, so a session is tagged even
                    when nobody picked it from a list. */}
                {session.worktree_branch ? (
                  <span
                    title={`created in the worktree ${session.worktree_branch}`}
                    className="max-w-24 shrink-0 truncate rounded-full border border-brand/50 px-1.5 py-0.5 font-mono text-[0.625rem] text-foreground"
                  >
                    {session.worktree_branch}
                  </span>
                ) : null}
                {/* Identity before the name: the row's first dot is the
                    session's state, so the machine's own colour sits beside the
                    machine it belongs to rather than leading the row as a
                    second state mark. */}
                <span className="flex min-w-0 items-center gap-1 font-mono text-[0.625rem] text-muted-foreground">
                  <MachineDot color={colors.colorFor(session.machine_id)} label={machineLabel} />
                  <span className="min-w-0 truncate">
                    {session.machine_id}
                    {place ? ` · ${place}` : ''}
                  </span>
                </span>
              </span>
            </span>
          </button>
          {session.state === 'closed' && session.session_path ? (
            <button
              type="button"
              title="reopen this session on its machine and continue it"
              onClick={() =>
                resume.mutate(session.id, {
                  onSuccess: (result) => {
                    if (result.ok && result.session) {
                      setOpenId(result.session.id);
                      return;
                    }
                    setAlert({
                      title: 'Could not resume that session',
                      body: result.error ?? 'The transcript is no longer available on its machine.',
                    });
                  },
                })
              }
              disabled={resume.isPending}
              aria-label={`resume ${session.agent_name}`}
              className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          ) : null}
          {session.state === 'failed' ? (
            /* A failed row's answer is not "terminate": there is no process to
               stop and no transcript to keep, so closing it would convert a
               dead row into a closed *record* (`reconcile` never rewrites one).
               The bin is the one action that leaves the list as it should be. */
            <DeleteSessionButton
              sessionId={session.id}
              name={session.title ?? session.agent_name ?? 'this session'}
              onRefused={(message) =>
                setAlert({ title: 'Could not remove that session', body: message })
              }
            />
          ) : session.state !== 'closed' ? (
            <button
              type="button"
              title="terminate this session: kills the program in herdr-core and removes the terminal"
              onClick={() => close.mutate(session.id)}
              disabled={close.isPending}
              aria-label={`terminate ${session.agent_name}`}
              className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
            >
              {/* `Power`, the same glyph the chat's terminate button draws, at the
                  size the row's other marks use. It was a bare square (⏹), which
                  in a list of identical rows read as an unticked checkbox rather
                  than as anything to do with ending a session: the row's only
                  icon, and it said nothing. */}
              <Power className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </li>
    );
  };

  // An open session owns the content panel. The old split (72 px list + chat)
  // made the chat a detail of the list; project-centric means the chat *is* the
  // place, and the list is the index you see when nothing is open.
  if (open) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* A flex column, not a plain block with `flex-1`: below `lg` the chat is
            `fixed` and its own height comes from the viewport, but from `lg` up it
            is `flex-1 min-h-0` — and a block parent has no definite height to
            resolve that against, so the panel grew to its content instead. The
            transcript then could not scroll (`clientHeight` = `scrollHeight`) and
            the composer sat below the clipped panel: no scrollbar, no way to
            reach the box you type in. */}
        <div className="flex min-h-0 flex-1 flex-col">
          <SessionChat
            session={open}
            onClose={closeChat}
            onOpenProject={(id, projectName) =>
              // `session: null` on purpose: the project page is a different place,
              // and a leftover `?session=` would reopen the chat on the way back.
              setMany({ tab: 'projects', project: id, projectName, session: null })
            }
          />
        </div>
      </div>
    );
  }

  // A chat URL whose session the list does not resolve yet. Two causes, one
  // answer: the row is in flight (a create started by another view, before the
  // refetch that carries it), or the session really is not on this gateway.
  // Rendering the index here is what made creating a session flash the whole
  // session list — the chat is what the URL says, so hold the panel and show a
  // loader, and only admit to "not found" once the list has settled and a
  // repeated read still comes back empty.
  if (openId) {
    const searching = sessions.isPending || sessions.isFetching;
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 px-6 text-center">
        {searching ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">opening the session…</p>
          </>
        ) : (
          <>
            <p className="text-sm">that session is not on this gateway</p>
            <p className="mt-1 max-w-xs text-xs text-muted-foreground">
              Another watchtower instance created it, or its row was removed. Its terminal may still be running
              in hc.
            </p>
            <button
              type="button"
              onClick={() => setOpenId(null)}
              className="mt-2 inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              back to sessions
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <div className="min-w-0">
        {/* The title keeps this row at every width (`sameRow`): below `lg` the
            page's actions are one 36 px ⋯, and the project page's heading
            already puts it on the title's row — a phone line spent on a ⋯ is a
            line taken from the list. */}
        <PageHeader
          title="Sessions"
          subtitle={live > 0 ? `${live} live · create a session, or read the ones that are open` : 'create a session, or read the ones that are open'}
          rightClassName="flex items-center gap-0.5"
          sameRow
        >
          {/* From `lg` up: the two controls the page has always shown. Below
              `lg` they collapse into one vertical ⋯ — the same rule, at the same
              width, as the project page's heading, so "where are a page's
              actions" is one answer in the app rather than two. A phone's own
              420 px line cannot spend it on a labelled button beside a title. */}
          <button
            type="button"
            onClick={startDirect}
            aria-expanded={formOpen}
            title={
              formOpen && projectContext === null
                ? 'close the form'
                : 'create a direct session, outside any project'
            }
            className={cn(
              'hidden min-h-9 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors lg:inline-flex',
              formOpen && projectContext === null
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {formOpen && projectContext === null ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {formOpen && projectContext === null ? 'cancel' : 'new session'}
          </button>
          <button
            type="button"
            title="re-read the machines and settle sessions whose panes are gone"
            onClick={() => reconcile.mutate()}
            disabled={reconcile.isPending}
            aria-label="reconcile sessions"
            className="hidden min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 lg:inline-flex"
          >
            {reconcile.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </button>

          {/* Below `lg`: the same two answers in one ⋯, in the title's own row
              (`sameRow`), where the project page's heading puts its own. */}
          <div className="relative shrink-0 lg:hidden" ref={actionsRef}>
            <button
              type="button"
              onClick={() => setActionsOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={actionsOpen}
              aria-label="sessions actions"
              title="new session, or re-read the machines"
              className={cn(
                'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
                actionsOpen && 'bg-accent text-foreground',
              )}
            >
              <MoreVertical aria-hidden="true" size={15} />
            </button>
            {actionsOpen ? (
              /* `popover`, opaque: the menu overlays the page it is on, and it
                 is right-aligned because the trigger sits at the row's end. */
              <div
                role="menu"
                aria-label="sessions actions"
                className="absolute right-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-lg border border-border bg-popover"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionsOpen(false);
                    startDirect();
                  }}
                  className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60"
                >
                  <span className="flex items-center gap-1.5 text-xs text-foreground">
                    {formOpen && projectContext === null ? (
                      <X aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                    ) : (
                      <Plus aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                    {formOpen && projectContext === null ? 'cancel' : 'new session'}
                  </span>
                  <span className="text-[0.625rem] text-muted-foreground">
                    {formOpen && projectContext === null
                      ? 'close the form without creating anything'
                      : 'a direct session, outside any project'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  title="re-read the machines and settle sessions whose panes are gone"
                  onClick={() => {
                    setActionsOpen(false);
                    reconcile.mutate();
                  }}
                  disabled={reconcile.isPending}
                  className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent/60 disabled:opacity-50"
                >
                  <span className="flex items-center gap-1.5 text-xs text-foreground">
                    {reconcile.isPending ? (
                      <Loader2 aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />
                    ) : (
                      <RefreshCw aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                    reconcile sessions
                  </span>
                  <span className="text-[0.625rem] text-muted-foreground">
                    re-read the machines and settle sessions whose panes are gone
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        </PageHeader>

        {formOpen && (
          <form onSubmit={submit} className="fade-in relative mb-3 flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3">
            {/* The project this create came from. The × drops it, which makes the
                session direct, without discarding the folder it prefilled. */}
            {projectContext ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">project</span>
                <span className="inline-flex min-h-7 min-w-0 items-center gap-1 rounded-full border border-border bg-muted py-0.5 pl-2 pr-0.5 text-xs">
                  <span className="truncate" title={projectContext.name ?? projectContext.id}>
                    {projectContext.name ?? projectContext.id}
                  </span>
                  <button
                    type="button"
                    onClick={clearProject}
                    title="make this a direct session, not filed under the project"
                    aria-label="clear the project and create a direct session"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              </div>
            ) : null}
            {/* A native `select`, not the vendored searchable dropdown.
                The dropdown keeps its selection in its own state and has no
                controlled prop, so a machine picked *for* the form — the compose
                context's `ctxMachine`, a project's start-session link, a worktree
                row's session button — left the trigger reading `machine`: the
                request went to the right host while the form said it had none.
                The list is 2–4 machines, so a select is also the honest control
                (and the card start form and the worktree form already use one). */}
            <Field label="machine">
              <select
                value={machineId}
                onChange={(e) => setMachineId(e.target.value)}
                disabled={machines.length === 0}
                className="min-h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
              >
                <option value="" disabled>
                  {fleet.isPending ? 'loading…' : machines.length === 0 ? 'no reachable machines' : 'pick a machine'}
                </option>
                {machines.map((machine) => (
                  <option key={machine.id} value={machine.id}>
                    {machine.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="name">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="refactor auth"
                className={inputClass}
                autoFocus
              />
              {/* A phrase is what belongs here — the session's title. hc is given
                  an assigned identifier instead (`wt-<row>-<tag>`, see
                  `server/sessions/name.ts`), and saying its shape while the box is
                  filled is what keeps the field from reading as a silent rewrite. */}
              {hint ? (
                <span className="truncate font-mono text-[0.625rem] text-muted-foreground/70">
                  terminal name · {hint}
                </span>
              ) : null}
            </Field>
            {/* The project's worktrees, one tap each: the field below takes a path,
                and a path to a checkout nobody can spell on a phone is the reason
                this exists. Only when the form knows its project — a direct
                session has no worktrees of its own to offer. */}
            {ctxProject && worktreeChoices.length > 0 ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <span className="text-[0.625rem] text-muted-foreground">worktree</span>
                {worktreeChoices.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => {
                      setMachineId(entry.machine_id);
                      setCwd(entry.path);
                      setPathHint(`→ ${entry.path}`);
                    }}
                    title={`${entry.path}${entry.branch ? ` · branch ${entry.branch}` : ''}`}
                    aria-pressed={cwd === entry.path}
                    data-action="pick-worktree"
                    className={cn(
                      'max-w-full min-h-7 shrink-0 truncate rounded-full border px-2 text-[0.625rem]',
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
            <Field label="working directory">
              {/* Starts at the home directory and lists folders as you type, so the
                  common case is one keystroke rather than typing a path from memory
                  on a phone keyboard. */}
              <div className="relative">
                <input
                  value={cwd}
                  onChange={(e) => {
                    setCwd(e.target.value);
                    setDirsOpen(true);
                  }}
                  onFocus={() => setDirsOpen(true)}
                  onBlur={() => {
                    window.setTimeout(() => setDirsOpen(false), 150);
                    // Check on blur so a missing folder is visible before the form
                    // is committed, and so the resolved path can be shown shortened
                    // — the only way a Termux home path is readable at all.
                    void fetch('/api/dirs/check', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ machineId, path: cwd, create: false }),
                    })
                      .then((res) => res.json())
                      .then((check: { ok: boolean; exists?: boolean; display?: string }) => {
                        setPathHint(check.ok && check.exists ? `→ ${check.display ?? cwd}` : null);
                      })
                      .catch(() => setPathHint(null));
                  }}
                  onKeyDown={(event) => {
                    // Terminal semantics: the arrows *start* suggesting rather than
                    // doing nothing until a list happens to be open, and Tab opens
                    // the completions instead of only accepting one.
                    const suggest = () => setDirsOpen(true);
                    const hasList = dirsOpen && dirs.length > 0;

                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      if (!hasList) {
                        suggest();
                        return;
                      }
                      setDirIndex((i) =>
                        event.key === 'ArrowDown'
                          ? (i < 0 ? 0 : (i + 1) % dirs.length)
                          : (i <= 0 ? dirs.length - 1 : i - 1),
                      );
                      return;
                    }

                    if (event.key === 'Tab') {
                      // Tab is always completion: open the list, or take the match.
                      event.preventDefault();
                      if (hasList) acceptDir(dirs[dirIndex]);
                      else suggest();
                      return;
                    }

                    if (event.key === 'Enter') {
                      // Only intercept Enter when it would accept a folder; an
                      // empty list must still submit the form.
                      if (hasList) {
                        event.preventDefault();
                        acceptDir(dirs[dirIndex]);
                      }
                      return;
                    }

                    if (event.key === 'Escape') setDirsOpen(false);
                  }}
                  placeholder="~"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'font-mono')}
                />
              </div>

              <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={createFolder}
                  onChange={(event) => setCreateFolder(event.target.checked)}
                  className="h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                />
                create the folder if it does not exist
              </label>

              {pathHint ? (
                <p className="mt-1 truncate font-mono text-[0.625rem] text-muted-foreground">{pathHint}</p>
              ) : null}
              {pathError ? <p className="mt-1 text-xs text-destructive">{pathError}</p> : null}
            </Field>
            <button
              type="submit"
              disabled={create.isPending || !machineId || !name.trim()}
              className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {create.isPending ? 'creating…' : 'create'}
            </button>
            {create.isPending && (
              // The create itself is a machine call — workspace, then pi, then the
              // session path — and it takes seconds on a remote. Nothing is
              // cancellable here, so this is progress without a cancel control.
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <AILoader variant="dots" />
                <span>creating a workspace and starting pi — a few seconds on a remote machine</span>
              </div>
            )}
            {create.data && !create.data.ok && <p className="text-xs text-destructive">{create.data.error}</p>}
            {/* A request that never reached the gateway has no body to report, so
                the mutation's own error is surfaced rather than swallowed. */}
            {create.isError && (
              <p className="text-xs text-destructive">
                could not reach the gateway: {(create.error as Error)?.message ?? 'unknown error'}
              </p>
            )}

            {/* The suggestion list hangs off the *card*, not off the input.

                Adjacent to the input it covered this form's own bottom rows —
                the "create the folder" checkbox and the **create** button,
                314–506px against a button at 344–384px — and a click aimed at
                create landed on a suggestion row instead. Those rows are inert
                on purpose (so a touch that starts anywhere else scrolls the
                list), so the click was swallowed and the form did nothing at
                all: no error, no request, just a create button that never
                fires. Anchoring it below the card puts the overlay over the
                session list, where covering something costs nothing, and the
                form's controls stay visible and clickable while it is open. */}
            {dirsOpen && dirs.length > 0 ? (
              <ul className="absolute left-3 right-3 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-md border border-border bg-popover py-1 shadow-lg">
                {dirs.map((suggestion, position) => (
                  // Only the name is tappable. The row itself is inert so a
                  // touch that starts anywhere else scrolls the list, which a
                  // row-wide pointerdown handler (and its preventDefault)
                  // made impossible on a phone.
                  <li
                    key={suggestion.path}
                    className={cn(
                      'flex min-h-9 items-center gap-2 px-1',
                      position === dirIndex ? 'bg-accent text-accent-foreground' : '',
                    )}
                  >
                    <button
                      type="button"
                      // `mousedown` is prevented so a *mouse* click does not
                      // blur the input; `click` still waits for a gesture to
                      // finish, so a scroll never selects anything.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => acceptDir(suggestion)}
                      className="min-w-0 truncate rounded-md px-1.5 py-1 text-left font-mono text-xs"
                    >
                      {suggestion.name}
                    </button>
                    <span className="pointer-events-none ml-auto shrink-0 pr-1 text-[0.625rem] text-muted-foreground">
                      {suggestion.path.replace(/^.*\//, '…/')}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </form>
        )}

        {/* The five tabs. The first three are the projects page's own rule; the
            last two are this index's: closed records and untracked panes. Above
            the list so the rows underneath are what it filters. The row is
            `TabBar`, shared with the projects index, the project page and the
            session chat, so it is 36 px here and there and scrolls rather than
            wraps on a phone at a large text size. */}
        {rows.length > 0 || sessions.isPending || discoverable.length > 0 ? (
          <TabBar
            label="which sessions"
            className="mb-3"
            value={tab}
            onChange={(id) => setTab(id as SessionTab)}
            items={SESSION_TABS.map((id) => ({
              id,
              label: tabLabel(id),
              icon: TAB_ICON[id],
              // The count only after the read lands — see `counts`.
              count: counts?.[id] ?? null,
              title: TAB_TITLE[id],
            }))}
          />
        ) : null}

        {tab === 'untracked' ? (
          // The Not Tracked tab is the exclusive home of the untracked list — a
          // live pane is the most active thing on the page, and there is no
          // project to archive it under. It is no longer shown inside Active.
          discoverable.length === 0 ? (
            <ul className="overflow-hidden rounded-lg border border-border bg-card">
              <li className="px-4 py-8 text-center">
                <Box className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
                <p className="text-sm">No untracked panes.</p>
                <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
                  Every pane herdr can see is tracked here. A session you start by hand in herdr appears on this tab
                  until it is adopted.
                </p>
              </li>
            </ul>
          ) : (
            <div className="min-w-0">
              <h3 className="mb-2 text-xs text-muted-foreground">live in herdr · not tracked</h3>
              <ul className="overflow-hidden rounded-lg border border-border bg-card">
                {discoverable.map(({ machine, agent, viewable }) => (
                  // Keyed by pane, not by transcript path. The list deliberately
                  // includes agents that report *no* path (they are the ones that
                  // cannot be read), so a session_path key collapsed every one of
                  // them on a machine into the same `local:null` — React logged a
                  // duplicate-key error on every render (78-105 times per page
                  // load with six such panes on this Mac) and is then free to
                  // reuse a row, which makes a row's own "open" action land on a
                  // different pane than the one it shows.
                  <li className="border-b border-border/60 last:border-b-0" key={`${machine.id}:${agent.pane_id}`}>
                    <button
                      type="button"
                      onClick={() => adoptOne(machine.id, agent)}
                      disabled={adopt.isPending}
                      className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-accent/50 disabled:opacity-60"
                    >
                      <span className={cn('dot', `dot-${agent.status === 'working' ? 'starting' : agent.status === 'idle' ? 'up' : 'unknown'}`)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">
                          {agent.title ?? agent.name ?? agent.pane_id}
                          {/* The tab belongs on the first line: `π - home` appeared three
                              times in this list, distinguished only by a 10px mono line
                              that ran out of room. */}
                          <span className="text-muted-foreground">
                            {' · '}
                            {placeLabel(machine, agent, agent) ?? agent.pane_id}
                          </span>
                        </span>
                        {/* The Not Tracked tab is the same index, so a pane row
                            that names its machine wears that machine's colour
                            too. The row's first dot is the pane's state; this
                            one sits with the machine it identifies. One machine
                            is not named here at all, so it gets no dot either:
                            a colour with nothing to distinguish would be
                            decoration. */}
                        <span className="flex min-w-0 items-center gap-1 font-mono text-[0.625rem] text-muted-foreground">
                          {oneMachine ? null : (
                            <>
                              <MachineDot color={colors.colorFor(machine.id)} label={machine.label} />
                              <span className="shrink-0">{machine.label} ·</span>
                            </>
                          )}
                          <span className="truncate">
                            {agent.status ?? 'unknown'} · started outside the app{viewable ? '' : ' · no transcript path'}
                          </span>
                        </span>
                      </span>
                      <span className="shrink-0 text-[0.625rem] text-muted-foreground">
                        {/* `view in herdr` promised the opposite of what happens: these
                            are the rows whose log cannot be read, so the click opens a
                            sheet that explains why. Ask the question it answers. */}
                        {adopt.isPending ? 'opening…' : viewable ? 'view' : 'why?'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-xs text-muted-foreground">
                Clicking one reads its log and tracks it; a pane whose log pi never
                recorded explains why instead. Nothing here creates a workspace or
                disturbs the pane.
              </p>
            </div>
          )
        ) : sessions.isPending ? (
          /* The rows the list is about to show, under the tab bar they belong to:
             the same two-line index row the projects page draws — a dot, a title,
             and the pills and machine underneath. */
          <IndexSkeleton label="reading the sessions…" rows={4} />
        ) : rows.length === 0 && isActivityTab(tab) ? (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            <li className="px-4 py-8 text-center">
              <MessagesSquare className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
              <p className="text-sm">No sessions yet.</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Start one with <span className="font-medium">new session</span> — it creates a named workspace and a
                pi agent inside it.
              </p>
            </li>
          </ul>
        ) : selectedEntries.length === 0 ? (
          /* An empty tab is a claim about the world, so it says which claim, and
             points at where the sessions it does not show have gone. */
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            <li className="px-4 py-8 text-center">
              <p className="text-sm">
                {isActivityTab(tab)
                  ? tab === 'active'
                    ? 'No active sessions.'
                    : tab === 'stale'
                      ? 'No stale sessions.'
                      : 'No archived sessions.'
                  : 'No closed sessions.'}
              </p>
              <p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">
                {tab === 'active'
                  ? 'Nothing has been seen in the last five days; those sessions are under stale.'
                  : tab === 'stale'
                    ? 'Every session has been seen inside five days.'
                    : tab === 'archived'
                      ? 'Sessions filed under an archived project land here — a session cannot be archived on its own.'
                      : 'Sessions you close — the power button in the list, or the same one in a chat — land here as a record.'}
              </p>
            </li>
          </ul>
        ) : (
          <>
            {/* Project sessions first: they are the ones the reader came from
                the store for, and the folder they belong to is the group. */}
            {projectGroups.length > 0 && (
              <div className="min-w-0">
                <h3 className="mb-2 text-xs text-muted-foreground">Projects</h3>
                <div className="flex flex-col gap-3">
                  {projectGroups.map((group) => (
                    <div key={group.key} className="min-w-0">
                      {/* The project's name is the list's disclosure. It was a
                          `<p>` — a heading with no control in it — so a project
                          holding thirty sessions could only be got out of the
                          way by scrolling past it. The chevron goes on the
                          left like every other disclosure in the app, and the
                          count stays on the row so a shut group still says how
                          many sessions it is holding. */}
                      <Collapsible
                        className="min-w-0"
                        // 36 px — the house row height, shared with the machine
                        // cards and the nav.
                        rowClassName="min-h-9 px-2.5 py-1"
                        label={
                          <span
                            title={group.label}
                            className="truncate text-[0.6875rem] font-medium text-foreground/80"
                          >
                            {group.label}
                          </span>
                        }
                        onOpenChange={(open) => setGroupOpen(group.key, open)}
                        open={!collapsedGroups.has(group.key)}
                        trailing={
                          <span
                            title={`${group.rows.length} ${group.rows.length === 1 ? 'session' : 'sessions'} in this project`}
                            className="shrink-0 font-mono text-[0.625rem] tabular-nums text-muted-foreground"
                          >
                            {group.rows.length}
                          </span>
                        }
                      >
                        <ul className="overflow-hidden rounded-lg border border-border bg-card">
                          {group.rows.map(renderRow)}
                        </ul>
                      </Collapsible>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {directRows.length > 0 && (
              <div className={cn('min-w-0', projectGroups.length > 0 && 'mt-4')}>
                <h3 className="mb-2 text-xs text-muted-foreground">Direct</h3>
                <ul className="overflow-hidden rounded-lg border border-border bg-card">
                  {directRows.map(renderRow)}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      <Drawer
        open={alert !== null}
        onOpenChange={(open) => { if (!open) setAlert(null); }}
        side="bottom"
        title={alert?.title ?? ''}
        description={alert?.body}
      >
        <div ref={alertFocusRef} className="flex flex-col gap-2 px-1 pb-2">
          <p className="text-xs text-muted-foreground">
            Sessions are read from the pi transcript on the machine that ran them. Once that file is gone, the log
            cannot be reconstructed — herdr is the only place it may still be on screen.
          </p>
          <button
            type="button"
            onClick={() => setAlert(null)}
            className="inline-flex min-h-10 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
          >
            got it
          </button>
        </div>
      </Drawer>
    </div>
  );
}
