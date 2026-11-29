// The app shell layout — AppShell around a route `<Outlet/>`.
//
// Layout and information architecture follow the kspace (Kargul) shell — a 53 px
// site-wide header above everything, one 240 px navigation column holding the
// sections, and content that scrolls inside its own box. Visual identity stays
// neo's: Base16 themes, the status dots, `font-mono` for identifiers, and the
// smoothui components untouched. (The column used to hold a machine *filter*
// too; it is gone — it set a search param no list ever read.)
//
// With the router migration, this component is no longer a view dispatcher: it
// is the shell that wraps `<Outlet/>`. Route files define which view renders
// inside the Outlet. The shell reads the section and whether the page is a chat
// from the router's *resolved* location (`useRouterState`),
// because the match context belongs to the root route — and because reading
// `window.location` here left the shell one navigation behind.
import { useMemo, useState } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, LogOut, RefreshCw } from 'lucide-react';
import { useLogout } from './hooks/useAuth';
import { AppShell } from './components/shell/AppShell';
import { PiRequired } from './components/shell/PiRequired';
import { useFleet, useHealth, useNow } from './hooks/useFleet';
import { useProjectsNav } from './hooks/useProjects';
import { useSessionsSummary } from './hooks/useSessionsSummary';
import { useFleetStream } from './hooks/useFleetStream';
import { needsPerson, type BoardCardLike } from './lib/board';
import { railProjects, type RailSession } from './lib/navProjects';
import { siteTrail } from './lib/trail';
import { sectionPath } from './lib/nav';

/** A card as the rail needs it: which project owns it, and whether it wants a person. */
interface NavCard extends BoardCardLike {
  projectId?: string;
}

/** Read the current section row from a URL path. */
function tabFromPath(path: string): string {
  if (path.startsWith('/projects')) return 'projects';
  if (path.startsWith('/sessions')) return 'sessions';
  if (path.startsWith('/machines')) return 'machines';
  if (path.startsWith('/fleet')) return 'machines';
  if (path.startsWith('/archive')) return 'archive';
  if (path.startsWith('/gateway')) return 'gateway';
  // `/settings` is the section root and redirects to its first page, so both
  // paths light the `Prompts` row.
  if (path.startsWith('/settings')) return 'prompts';
  return 'projects';
}

/**
 * A route is a "chat route" (needs fill layout) if it has a sessionId path
 * segment: `/sessions/$sessionId` or `/projects/$projectId/sessions/$sessionId`.
 */
function isChatRoute(path: string): boolean {
  const segments = path.split('/').filter(Boolean);
  return segments.length >= 2 && segments[segments.length - 2] === 'sessions';
}

function projectFromPath(path: string): string | null {
  const m = path.match(/^\/projects\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export default function App() {
  const stream = useFleetStream();
  const fleet = useFleet();
  const health = useHealth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const logout = useLogout();

  /**
   * Everything this shell decides — the section, whether the page is a chat —
   * comes from the router's own location, *not* from `window.location`.
   *
   * Reading the URL directly looked safe (the router updates it before rendering)
   * but was not: the root route renders through a memoised element
   * (`MatchInner` memoises `<Comp key>` from options that do not change), so React
   * bails out of re-rendering this component on navigation while `Outlet` — which
   * subscribes to the match store on its own — renders the new route. The result
   * was a shell one navigation behind: closing a chat left the page in `fill`
   * (no padding, no page scroll) until an unrelated query tick re-rendered it,
   * which is the layout jump that took seconds to correct itself.
   *
   * `resolvedLocation`, not `location`: the latter moves when a navigation
   * *starts*, so the shell would switch layouts while the previous page is still
   * on screen. This is the location whose content is rendered.
   */
  const { pathname } = useRouterState({
    select: (s) => s.resolvedLocation ?? s.location,
  });

  const section = tabFromPath(pathname);

  const machines = useMemo(() => fleet.data?.machines ?? [], [fleet.data]);

  const doneCount = useMemo(
    () => machines.flatMap((m) => m.agents ?? []).filter((a) => a.status === 'done').length,
    [machines],
  );

  const [navOpen, setNavOpen] = useState(false);

  const board = useQuery({
    queryKey: ['board', 'all'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/board', { headers: { accept: 'application/json' }, signal });
      if (!res.ok) return [];
      const body = (await res.json()) as { cards?: NavCard[] };
      return Array.isArray(body?.cards) ? body.cards : [];
    },
    retry: false,
    refetchInterval: 15_000,
  });
  // A card counts once the run behind it has stopped. `doing` alone is the old
  // answer, and it was why a finished agent sat invisible on the board.
  const attention = useMemo(() => (board.data ?? []).filter(needsPerson).length, [board.data]);

  const projectList = useProjectsNav();
  // The rail ranks projects by when they were last *used*, and "used" includes
  // their sessions — the same read the projects index makes, so the two lists
  // cannot disagree about which projects are still active.
  const sessionList = useSessionsSummary();
  const activeProjectId = section === 'projects' ? projectFromPath(pathname) : null;
  // One clock for the rail's five-day line: a row does not become stale because
  // a request happened to land, and it must go stale while the page is open.
  const now = useNow(60_000);

  /**
   * The rail lists the projects you are working on, not every project that
   * exists — the projects page is the index, and it has the Stale and Archived
   * tabs for the rest. Membership is `railProjects`, which applies the same
   * `bucketOf` rule the Active tab does: live now, or touched inside five days,
   * and not archived. The project you are looking at always keeps its row, so
   * opening an older one does not make it vanish from under the pointer.
   *
   * `updatedAt` is watchtower's own edit time, not session activity — moving a
   * card does not bump it — which is why the live and attention counts come from
   * the board instead of from that timestamp.
   */
  const navProjects = useMemo(() => {
    const counts = new Map<string, { live: number; attention: number }>();
    for (const card of board.data ?? []) {
      const id = card.projectId;
      if (!id) continue;
      const row = counts.get(id) ?? { live: 0, attention: 0 };
      // A card is either still running or waiting on a person; counting it as
      // both (`doing` + settled) would make the two badges contradict.
      if (needsPerson(card)) row.attention += 1;
      else if (card.state === 'doing') row.live += 1;
      counts.set(id, row);
    }

    const sessionsByProject = new Map<string, RailSession[]>();
    for (const session of sessionList.data ?? []) {
      if (!session.project_id) continue;
      const list = sessionsByProject.get(session.project_id);
      if (list) list.push(session);
      else sessionsByProject.set(session.project_id, [session]);
    }

    return railProjects({
      projects: projectList.data ?? [],
      sessionsByProject,
      counts,
      activeProjectId,
      now,
    });
  }, [projectList.data, sessionList.data, board.data, activeProjectId, now]);

  const streamLabel =
    stream === 'open' ? 'live' : stream === 'connecting' ? 'connecting' : 'polling only';
  /**
   * The site-wide header's trail: where you are, from the URL plus the two names
   * the URL does not carry.
   *
   * Both lookups read the reads the rail already makes — `['projects','nav']` and
   * `['sessions','summary']` — so the header and the rail cannot disagree about
   * what a project or a session is called, and neither adds a request. A name
   * that has not landed yet reads as `project`/`session` (`lib/trail.ts`), never
   * as a raw id.
   */
  const trail = useMemo(
    () =>
      siteTrail(pathname, {
        projectName: (id) => projectList.data?.find((project) => project.id === id)?.name ?? null,
        sessionName: (id) => {
          const session = sessionList.data?.find((row) => row.id === id);
          return session ? (session.title ?? session.agent_name ?? null) : null;
        },
      }),
    [pathname, projectList.data, sessionList.data],
  );
  // One element, two places: the wide rail's footer from `lg` up and the
  // drawer's footer below it.
  const refreshButton = (
    <button
      type="button"
      onClick={() => void queryClient.invalidateQueries()}
      aria-label="refresh"
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <RefreshCw className="h-3.5 w-3.5" />
    </button>
  );
  // Ending a session is a server action as well as a local one: the cookie is
  // dropped by the gateway, so a copy of it is dead everywhere, and the cache is
  // cleared so the next login cannot inherit these rows.
  const logoutButton = (
    <button
      type="button"
      onClick={() => logout.mutate()}
      disabled={logout.isPending}
      aria-label="log out"
      title="log out"
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
    >
      {logout.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
    </button>
  );
  const fill = isChatRoute(pathname);
  // `undefined` (an older gateway that does not report pi yet) is not a warning:
  // only a check that actually failed earns a banner.
  const piProblem = health.data?.pi && !health.data.pi.ok ? health.data.pi : null;
  // Which gateway this is (`WATCHTOWER_INSTANCE`): the same read the gateway page
  // makes, so the header's badge and that page's row cannot disagree. `null` — the
  // fleet's own deployments, and an older gateway that does not answer it — draws
  // no badge at all.
  const instance = health.data?.instance ?? null;
  const build = health.data?.build ?? null;

  return (
    <AppShell
      trail={trail}
      streamState={stream === 'open' ? 'up' : stream === 'connecting' ? 'starting' : 'down'}
      streamLabel={streamLabel}
      instance={instance}
      build={build}
      navOpen={navOpen}
      onNavOpenChange={setNavOpen}
      fill={fill}
      notice={piProblem ? <PiRequired pi={piProblem} /> : null}
      nav={{
        section,
        onSection: (id) => {
          navigate({ to: sectionPath(id) });
          setNavOpen(false);
        },
        doneCount,
        attention,
        projects: navProjects,
        activeProject: activeProjectId,
        onProject: (id) => {
          navigate({ to: `/projects/${encodeURIComponent(id)}` });
          setNavOpen(false);
        },
      }}
      // Refresh and logout share one footer row in *both* placements — the wide
      // rail from `lg` up and the drawer below it — so one node serves both. The
      // stream state and the appearance trigger are the site-wide header's now,
      // which is why they are not here: one place each, at every width.
      utilities={
        <>
          {refreshButton}
          {logoutButton}
        </>
      }
    >
      {/* The active route renders its content here. */}
      <Outlet />
    </AppShell>
  );
}