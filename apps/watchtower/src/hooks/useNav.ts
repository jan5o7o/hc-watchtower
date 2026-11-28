// View state that lives in the URL, via TanStack Router for navigation.
//
// The state is read from the *router* (`useRouterState`), never from
// `window.location`. The URL is current, but a component that reads it directly
// only re-renders when something else about it happens to change: React bails
// out of re-rendering a route component whose element was memoised, which is how
// the shell once stayed a navigation behind and a closed chat kept its
// full-width layout for seconds. Subscribing makes the render follow the URL.
//
// Navigation calls `useNavigate()`.
//
// setMany translates:
//   tab               → base path (/projects, /sessions, /fleet, /gateway)
//   project            → /projects/$projectId
//   ptab              → /projects/$projectId/{details,board,sessions,workspaces,custodian}
//   session            → /sessions/$sessionId or
//                        /projects/$projectId/sessions/$sessionId
//   session view       → `?tab=` on a chat route (`files`, `terminal`, `details`;
//                        absent for the transcript, which is the default)
//   compose context    → search params (`ctxProject`, `ctxMachine`, `cwd`)
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useMemo } from 'react';

export interface NavState {
  /** Resolved from the URL path. */
  tab: string;
  session: string | null;
  project: string | null;
  projectName: string | null;
  ctxProject: string | null;
  ctxProjectName: string | null;
  /**
   * The machine the compose form should target, the compose context's third
   * fact beside `ctxProject`/`ctxProjectName`.
   *
   * It used to be `?machine=`, which was *also* the sidebar's machine filter —
   * one param with two meanings, and the filter one did nothing (nothing ever
   * passed it to a list). The filter is gone, so the param is named for the one
   * job it still has: a project's start-session link, which knows the machine
   * the form should open on.
   */
  ctxMachine: string | null;
  cwd: string | null;
  compose: string | null;
  /**
   * Which session the compose form is making: absent/`pi` for a pi agent, or
   * `terminal` for a shell. It travels in the URL with `compose=1` because the
   * form is a different route component from the button that opened it, so
   * local state would be gone by the time the form rendered.
   */
  kind: string | null;
  from: string | null;
  fromProject: string | null;
  fromProjectName: string | null;
  /** 'details' | 'board' | 'sessions' | 'workspaces' | 'custodian' — from the URL path. */
  ptab: string | null;
  /** Whether the current path is a chat route (has a session segment). */
  isChat: boolean;
  /**
   * Which view of the session is showing — `files`, `terminal`, `details` — from
   * `?tab=`. Null on everything but a chat route, and on a chat that names no
   * tab: the transcript is the default, and an address should not have to say
   * it. Distinct from `tab` above, which is the *page* (path-derived, `/sessions`
   * or `/projects`); this one is a panel inside one session.
   */
  sessionTab: string | null;
}

/** Read all state from a URL path and search string. */
function readFromUrl(path: string, search: string): NavState {
  const params = new URLSearchParams(search);

  const get = (key: string): string | null => {
    const v = params.get(key);
    if (!v) return null;
    // TanStack Router JSON-encodes search values, so `compose=1` can arrive as
    // `"1"`. Unwrap it once here rather than making every reader defensive.
    const unquoted = v.length > 1 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
    return unquoted.length > 0 ? unquoted : null;
  };

  const segments = path.split('/').filter(Boolean);

  // Determine tab from the first path segment.
  const first = segments[0] ?? '';
  const rawTab = ['projects', 'sessions', 'machines', 'fleet', 'archive', 'gateway', 'settings'].includes(first)
    ? first
    : 'projects';
  const tab = rawTab === 'fleet' ? 'machines' : rawTab;

  // Extract project id: /projects/$projectId or /projects/$projectId/...
  let project: string | null = null;
  let ptab: string | null = null;
  let session: string | null = null;

  if (tab === 'projects' && segments.length >= 2) {
    project = segments[1];

    if (segments.length >= 3) {
      const third = segments[2];
      // Every tab the page has, in one list: a segment missing here is a route
      // that exists and renders the *Sessions* tab instead — which is exactly
      // what `/projects/<id>/details` did from the day it was added, because the
      // parser was written for the four tabs that came before it.
      if (
        third === 'details' ||
        third === 'board' ||
        third === 'sessions' ||
        third === 'workspaces' ||
        third === 'custodian'
      ) {
        // /projects/$id/details, /board, /sessions, /workspaces or /custodian
        ptab = third;
        // /projects/$id/sessions/$sessionId
        if (segments.length >= 4 && third === 'sessions') {
          session = segments[3];
        }
      }
    }
  } else if (tab === 'sessions') {
    // /sessions or /sessions/$sessionId
    if (segments.length >= 2) {
      session = segments[1];
    }
  }

  // A route is a "chat route" if the second-to-last segment is "sessions"
  // and there is at least one more segment (the session id).
  const isChat = segments.length >= 2 && segments[segments.length - 2] === 'sessions';

  return {
    tab,
    session,
    project,
    projectName: get('projectName'),
    ctxProject: get('ctxProject'),
    ctxProjectName: get('ctxProjectName'),
    ctxMachine: get('ctxMachine'),
    cwd: get('cwd'),
    compose: get('compose'),
    kind: get('kind'),
    from: get('from'),
    fromProject: get('fromProject'),
    fromProjectName: get('fromProjectName'),
    ptab,
    isChat,
    // A tab names a view of a session, so it only means something where there
    // is one: on an index a leftover `?tab=` is dropped rather than carried.
    sessionTab: isChat ? get('tab') : null,
  };
}

export function useNav() {
  const navigate = useNavigate();
  // The *resolved* location: the one whose content is on screen. `location`
  // moves when a navigation starts, which would describe a page nobody is
  // looking at yet.
  const location = useRouterState({ select: (s) => s.resolvedLocation ?? s.location });
  const state = useMemo(
    () => readFromUrl(location.pathname, location.searchStr),
    [location.pathname, location.searchStr],
  );

  /** Build a navigation target from old flat-field API. */
  function buildTarget(fields: Partial<NavState>): {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
  } {
    // Use the caller's value when provided, current state otherwise.
    // `!== undefined` so that an explicit `null` correctly clears a field.
    const f = <K extends keyof NavState>(key: K): NavState[K] =>
      (fields as any)[key] !== undefined ? (fields as any)[key] : (state as any)[key];

    const tab = f('tab');
    const project = f('project');
    const ptab = f('ptab');
    const session = f('session');

    // Collect search params from input, falling back to current state.
    const searchParams: Record<string, string> = {};
    const searchKeys = [
      'projectName', 'ctxProject', 'ctxProjectName', 'ctxMachine',
      'cwd', 'compose', 'kind', 'from', 'fromProject', 'fromProjectName',
    ] as const;
    for (const key of searchKeys) {
      const val = f(key as any);
      if (val !== null && val !== undefined && val !== '') searchParams[key] = String(val);
    }

    // The session's own view (`?tab=files`) travels with a chat target and
    // nowhere else — it is the drawer a link points at, not a page selector.
    const sessionTab = f('sessionTab');

    let to: string;
    const routeParams: Record<string, string> = {};

    if (session) {
      if (project) {
        to = '/projects/$projectId/sessions/$sessionId';
        routeParams.projectId = project;
        routeParams.sessionId = session;
      } else {
        to = '/sessions/$sessionId';
        routeParams.sessionId = session;
      }
    } else if (project) {
      // A project's five tabs map to the route set exactly: the bare index is
      // the Sessions view (`projectTab()` maps a null/unknown ptab to
      // 'sessions'), and Board, Details, Workspaces and Custodian are their own
      // paths. A fresh open with no explicit `ptab` lands on Sessions — the tab
      // bar leads with it — so clicking a project from a list opens where the
      // work is rather than on the details form.
      const resolved = ptab ?? 'sessions';
      routeParams.projectId = project;
      to = `/projects/$projectId/${resolved}`;
    } else if (tab === 'sessions') {
      to = '/sessions';
    } else if (tab === 'machines') {
      to = '/machines';
    } else if (tab === 'gateway') {
      to = '/gateway';
    } else if (tab === 'archive') {
      to = '/archive';
    } else if (tab === 'settings') {
      to = '/settings';
    } else {
      to = '/projects';
    }

    if (session && sessionTab) searchParams.tab = String(sessionTab);

    return { to, params: routeParams, search: searchParams };
  }

  const setTab = (nextTab: string, opts?: { replace?: boolean }) => {
    const target = buildTarget({ tab: nextTab });
    navigate({ ...(target as any), replace: opts?.replace });
  };

  const setSession = (session: string | null, opts?: { replace?: boolean }) => {
    // Opening a session starts on the view its kind asks for: carrying the
    // previous one's `?tab=files` would open a stranger's tree, and that is the
    // one thing a session change must not do (the session panel resets its
    // scroll and its drawer for the same reason).
    const target = buildTarget({ session, sessionTab: null });
    navigate({ ...(target as any), replace: opts?.replace });
  };

  const setMany = (next: Partial<NavState>, opts?: { replace?: boolean }) => {
    const target = buildTarget(next);
    navigate({ ...(target as any), replace: opts?.replace });
  };

  return { ...state, setTab, setSession, setMany };
}