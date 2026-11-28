// The project list, for anywhere that needs a name rather than a detail page.
//
// One query key (`['projects','nav']`) so the sidebar and a breadcrumb share a
// single fetch: the sidebar is on every tab, and two pollers of the same
// endpoint would be two sources of lag.
import { useQuery } from '@tanstack/react-query';

export interface NavProject {
  id: string;
  name: string;
  state: string;
  /** When the project itself was last edited, from watchtower. */
  updatedAt?: number;
  /** When the project was created, from watchtower. */
  createdAt?: number;
  /** The project's checkouts — a live one is activity in its own right. */
  workspaces?: Array<{
    state?: string | null;
    createdAt?: number | null;
    lastSeenAt?: number | null;
  }>;
}

export function useProjectsNav() {
  return useQuery({
    queryKey: ['projects', 'nav'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/projects', { headers: { accept: 'application/json' }, signal });
      if (!res.ok) return [] as NavProject[];
      const body = (await res.json()) as NavProject[];
      return Array.isArray(body) ? body : ([] as NavProject[]);
    },
    retry: false,
    refetchInterval: 30_000,
  });
}
