// The projects the sidebar lists: the active ones, and nothing else.
//
// The rail is navigation, not an index — the projects page is the index, with
// its Active / Stale / Archived tabs. A row up there is a claim that this
// project is somewhere you are working, so the test is exactly the one the
// Active tab uses (`bucketOf` in `./activity`): live right now, or touched
// inside five days, and not archived. A second copy of that rule would be a
// second claim about the same project, which is the whole reason `activity.ts`
// exists.
//
// The project you are looking at always keeps its row: opening a stale or
// archived project must not make it vanish from under the pointer — the row is
// also how you get back to the index that holds it.
//
// Pure, so the rail's membership can be tested without a server or a render.
import {
  bucketOf,
  compareActivity,
  projectActivity,
  type ActivityProject,
  type ActivitySession,
} from './activity';

/** The project row the rail reads: `/api/projects`, narrowed to what it uses. */
export interface RailProject extends ActivityProject {
  id: string;
  name: string;
}

/** A session as the ranking needs it (`useSessionsSummary`). */
export type RailSession = ActivitySession;

/** What the board says about one project: a run in flight, and cards for a person. */
export interface RailCounts {
  live: number;
  attention: number;
}

export interface RailRow {
  id: string;
  name: string;
  /** Cards running right now (the dot). */
  live: number;
  /** Cards in review or blocked (the badge). */
  attention: number;
  /** The project's own edit time, kept for callers that sort by it. */
  updatedAt: number;
}

export interface RailInput {
  projects: RailProject[];
  /** Sessions filed under each project id; absent means "none recorded". */
  sessionsByProject: Map<string, RailSession[]>;
  /** Board counts by project id; absent means "nothing on the board". */
  counts?: Map<string, RailCounts>;
  /** The project whose page is open — it never loses its row. */
  activeProjectId?: string | null;
  now: number;
  /** The rail is the short path, not the index: it caps at this many rows. */
  limit?: number;
}

/**
 * Active projects, newest activity first — the same order the Active tab uses,
 * so a project sits in the same place in both lists.
 */
export function railProjects({
  projects,
  sessionsByProject,
  counts,
  activeProjectId = null,
  now,
  limit = 8,
}: RailInput): RailRow[] {
  return projects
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
    .filter((row) => row.project.id === activeProjectId || row.bucket === 'active')
    .sort(
      (a, b) =>
        compareActivity(a.activity, b.activity) || a.project.name.localeCompare(b.project.name),
    )
    .slice(0, limit)
    .map(({ project, activity }) => ({
      id: project.id,
      name: project.name,
      live: counts?.get(project.id)?.live ?? 0,
      attention: counts?.get(project.id)?.attention ?? 0,
      updatedAt: Math.max(activity.at, project.updatedAt ?? 0),
    }));
}
