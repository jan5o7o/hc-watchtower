// The site-wide breadcrumb trail: where you are, derived from the URL.
//
// The site header draws one trail on every route, so the trail must not be
// something each view hands upward (a rendered child cannot publish to the
// header above it without a render pass of its own). It is a pure function of
// the path plus two lookups — a project's name and a session's name — because
// those are the only two things the URL does not spell out. `App` owns the
// lookups (it already reads `['projects','nav']` for the rail and
// `['sessions','summary']` for the ranking), which also means the trail and the
// rail can never disagree about what a project is called.
//
// The last crumb is the page you are on and is not a link; every crumb before it
// goes one level up, which is what makes the flat URL scheme legible.
export interface TrailCrumb {
  label: string;
  /** A route path for a real <a>. Absent on the last crumb. */
  to?: string;
  /** Path params when `to` is a parameterized route. */
  params?: Record<string, string>;
}

export interface TrailNames {
  /** The project's name for an id, or null/undefined while it is not known yet. */
  projectName?: (id: string) => string | null | undefined;
  /** The session's name for an id, or null/undefined while it is not known yet. */
  sessionName?: (id: string) => string | null | undefined;
}

/** The settings section's pages, in the words their own headers use. */
const SETTINGS_PAGES: Record<string, string> = {
  prompts: 'Prompt templates',
};

/** The project page's tabs, in the words the tab bar uses (`ProjectDetail`). */
const PROJECT_TABS: Record<string, string> = {
  board: 'Board',
  custodian: 'Custodian logs',
  details: 'Details',
  workspaces: 'Workspaces',
};

/** A placeholder, never a raw id: an id in a breadcrumb is a fact nobody reads. */
const UNKNOWN_PROJECT = 'project';
const UNKNOWN_SESSION = 'session';

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    // A malformed escape is not worth a throw on the header of every page.
    return segment;
  }
}

/**
 * The trail for a pathname. Unknown sections fall back to the projects index
 * rather than to nothing, so the header always says *something* where you are.
 */
export function siteTrail(pathname: string, names: TrailNames = {}): TrailCrumb[] {
  const segments = pathname.split('?')[0].split('#')[0].split('/').filter(Boolean);
  const section = segments[0];

  if (section === 'projects') {
    const projects: TrailCrumb = { label: 'Projects', to: '/projects' };
    if (segments.length < 2) return [projects];

    const projectId = decode(segments[1]);
    const project: TrailCrumb = {
      label: names.projectName?.(projectId) || UNKNOWN_PROJECT,
      to: '/projects/$projectId',
      params: { projectId },
    };
    if (segments.length < 3) return [projects, project];

    if (segments[2] === 'sessions') {
      const sessions: TrailCrumb = {
        label: 'Sessions',
        to: '/projects/$projectId/sessions',
        params: { projectId },
      };
      if (segments.length < 4) return [projects, project, sessions];
      const sessionId = decode(segments[3]);
      return [projects, project, sessions, { label: names.sessionName?.(sessionId) || UNKNOWN_SESSION }];
    }

    const tab = PROJECT_TABS[segments[2]];
    return tab ? [projects, project, { label: tab }] : [projects, project];
  }

  if (section === 'sessions') {
    const sessions: TrailCrumb = { label: 'Sessions', to: '/sessions' };
    if (segments.length < 2) return [sessions];
    const sessionId = decode(segments[1]);
    return [sessions, { label: names.sessionName?.(sessionId) || UNKNOWN_SESSION }];
  }

  // `/fleet` is the old machines URL; it redirects, but a trail is drawn before
  // the redirect lands.
  if (section === 'machines' || section === 'fleet') return [{ label: 'Machines' }];
  if (section === 'archive') return [{ label: 'Archive' }];
  if (section === 'gateway') return [{ label: 'Gateway' }];
  // A settings page is two levels: the section, then the page it lists. `Settings`
  // has no index of its own yet (a bare `/settings` redirects to its first page),
  // so the crumb goes up one level to that root — the rule for every other trail.
  if (section === 'settings') {
    const settings: TrailCrumb = { label: 'Settings', to: '/settings' };
    const page = SETTINGS_PAGES[segments[1] ?? ''];
    return page ? [settings, { label: page }] : [{ label: 'Settings' }];
  }
  return [{ label: 'Projects' }];
}
