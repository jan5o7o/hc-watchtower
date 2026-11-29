// Nudges — the deterministic "this project has outgrown its shape" check.
//
// Not an agent and not a watcher: a small set of rules over facts we already
// have, computed only when something is actually unset and only when the
// project is looked at (or gets a second session). An LLM is the wrong tool for
// noticing that a week has passed; it is the right tool for explaining what to
// do about it, which is the custodian's job.
//
// The fast path matters: a project with a repo, a default machine and a
// checkout answers `[]` without touching a machine.
import { storeFetch } from './store';
import { storeBase } from './config';
import { listSessions } from './sessions/lifecycle';
import { runHcText } from './fleet/hc';
import { listMachines } from './db';

export type NudgeAction = 'promote' | 'set-default-machine' | 'restore-checkout';

export interface Nudge {
  id: string;
  /** One sentence, shown as-is on the project page. */
  text: string;
  /** What the page can offer as a button, if anything. */
  action?: NudgeAction;
  /** Machine a `set-default-machine` nudge is about. */
  machineId?: string;
}

interface WatchtowerProject {
  id: string;
  name: string;
  repo: string | null;
  anchor: string;
  defaultBranch: string;
  createdAt: number;
  policy: { prefer: string[]; require: string[]; forbid: string[] };
  workspaces: Array<{ machineId: string; path: string | null; branch: string }>;
}

interface WatchtowerTask {
  id: string;
  state: string;
}

const DAY = 24 * 60 * 60 * 1000;

async function watchtower<T>(path: string): Promise<T | null> {
  try {
    const res = await storeFetch(`${path}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Does the checkout still exist *on the machine that owns it*? */
async function checkoutExists(hcMachine: string | null, path: string): Promise<boolean> {
  const res = await runHcText(
    ['exec', ...(hcMachine ? ['--on', hcMachine] : []), '--', 'sh', '-c', 'test -d "$1" && echo YES || echo NO', 'sh', path],
    10_000,
  );
  return res.ok && res.text.includes('YES');
}

export async function computeNudges(
  projectId: string,
  options: { hcMachineForWorkspace?: (machineId: string) => string | null; now?: number } = {},
): Promise<Nudge[]> {
  const now = options.now ?? Date.now();
  const [project, tasks] = await Promise.all([
    watchtower<WatchtowerProject[]>('/projects'),
    watchtower<WatchtowerTask[]>(`/tasks?project=${encodeURIComponent(projectId)}`),
  ]);
  const row = project?.find((candidate) => candidate.id === projectId);
  if (!row) return [];

  // Nothing unset: a repo, a default machine, a checkout. Nothing to say, and no
  // machine is contacted.
  const repoLess = !row.repo || row.anchor === 'workspace';
  const noDefaultMachine = row.policy.prefer.length === 0;
  if (!repoLess && !noDefaultMachine) return [];

  const sessions = listSessions().filter((session) => session.project_id === projectId);
  const cards = tasks ?? [];
  const age = now - row.createdAt;
  const nudges: Nudge[] = [];

  if (repoLess) {
    const workspace = row.workspaces[0];
    const hcMachine = workspace && options.hcMachineForWorkspace
      ? options.hcMachineForWorkspace(workspace.machineId)
      : null;
    if (workspace?.path && options.hcMachineForWorkspace) {
      const exists = await checkoutExists(hcMachine, workspace.path);
      if (!exists) {
        nudges.push({
          id: 'checkout-missing',
          text: `the anchor is gone: ${workspace.path} does not exist on ${workspace.machineId}. This project has no copy.`,
          action: 'restore-checkout',
        });
      }
    }
    // Evidence that it has outgrown one machine: a second session, a third
    // card, or simply a day of life. A fresh card-less project gets no nagging.
    const evidence = sessions.length >= 2 || cards.length >= 3 || age > DAY;
    if (evidence && nudges.length === 0) {
      const why = sessions.length >= 2
        ? `${sessions.length} sessions`
        : cards.length >= 3
          ? `${cards.length} cards`
          : 'a day old';
      nudges.push({
        id: 'promote',
        text: `${why} and still no repository — create the repo, then promote this project so it can live on more than one machine.`,
        action: 'promote',
      });
    }
  }

  if (!repoLess && noDefaultMachine && sessions.length >= 2 && nudges.length === 0) {
    const machines = [...new Set(sessions.map((session) => session.machine_id))];
    if (machines.length === 1) {
      nudges.push({
        id: 'default-machine',
        text: `every session here runs on ${machines[0]} — make it the default machine.`,
        action: 'set-default-machine',
        machineId: machines[0]!,
      });
    }
  }

  return nudges;
}

/** Registry id → the name the core knows (`null` for the core's own machine). */
export async function machineNames(): Promise<Map<string, string | null>> {
  const names = new Map<string, string | null>();
  for (const machine of listMachines()) names.set(machine.id, machine.hc_name ?? null);
  return names;
}
