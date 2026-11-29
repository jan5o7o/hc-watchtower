// `/api/machines/live` — one query, one shape, for every reader.
//
// This payload has two kinds of reader: the machines page, which renders the
// whole thing (machines → terminals), and `useMachineLiveness`, which needs one
// bit of it (is this machine answering?) for every place a machine is chosen.
// They used to declare the same query key with *different* `queryFn` shapes —
// the page returned `{ machines, core_only }`, the hook returned a bare array —
// and because a react-query cache slot holds whatever the last `queryFn`
// produced, the losing reader got the other one's value:
//
//   - visited machines, then projects → `for (const machine of query.data)`
//     over an object, which is `TypeError: … is not iterable` thrown during
//     render. The shell's catch boundary answers it, so the page reads
//     "Something went wrong!" with no clue where.
//   - visited projects, then machines → `data.machines` on an array, which is
//     `undefined`, so the machines page listed nothing and said so quietly.
//
// So the key belongs to exactly one query, with exactly one shape, exported
// here. A reader maps what it needs off `payload.machines`; nobody re-declares
// the key.
import { useQuery } from '@tanstack/react-query';

/** One terminal as the gateway reports it (`server/fleet/live.ts`). */
export interface LiveTerminal {
  address: string;
  name: string | null;
  agent: string | null;
  cwd: string | null;
  state: string;
  status: { state: string; app?: string; kind?: string | null } | null;
  turn: number | null;
  created_ms: number | null;
  session_created_ms: number | null;
  session_id: string | null;
  project_id: string | null;
  project_name: string | null;
}

/** A machine and its terminals. */
export interface LiveMachine {
  id: string;
  label: string;
  host_kind: string;
  target: string | null;
  reachable: boolean;
  error: string | null;
  /**
   * The core's row for this machine. `target` is how *hc* dials it and `via`
   * says it reaches it through another machine — both different facts from the
   * gateway's own ssh `target`, which is why the details tab names them apart.
   */
  core: {
    state: string;
    version: string | null;
    target?: string | null;
    via?: boolean;
    temporary?: boolean;
  } | null;
  last_seen: number | null;
  /** false when the core dials it but `machines.json` has no row for it. */
  registry: boolean;
  /**
   * The machine's id in the store, or null for a core-only machine. Projects speak
   * this id; a color dot joins the two vocabularies through it.
   */
  store_id: string | null;
  /**
   * The core's own name for the machine (`--on` takes it, addresses are prefixed
   * with it), or null for the core's own host — `label` is a display string a
   * person edits, and registering sends this one.
   */
  core_name: string | null;
  /** `machines.json`'s note about this machine (null when there is none). */
  notes?: string | null;
  terminal_count: number;
  terminals: LiveTerminal[];
}

/** A machine the core dials that this registry does not know about. */
export interface CoreOnlyMachine {
  name: string;
  state: string;
  version: string | null;
}

export interface MachineLivePayload {
  machines: LiveMachine[];
  core_only: CoreOnlyMachine[];
}

export const LIVE_MACHINES_KEY = ['machines', 'live'] as const;

/** Fetch `/api/machines/live` — the real fleet view. */
export async function fetchMachinesLive(signal?: AbortSignal): Promise<MachineLivePayload> {
  const res = await fetch('/api/machines/live', {
    headers: { accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const body = (await res.json()) as Partial<MachineLivePayload> | null;
  // The payload is read here rather than trusted: a gateway that answers a
  // different shape than it promises must not become a render-time crash in
  // whichever consumer happened to mount second (see the note at the top).
  return {
    machines: Array.isArray(body?.machines) ? body.machines : [],
    core_only: Array.isArray(body?.core_only) ? body.core_only : [],
  };
}

/**
 * The live fleet view, shared by the machines page and every machine picker.
 *
 * One interval for both: 15 s is slow enough that a project page does not poll
 * a fleet just to label a dropdown, and quick enough that the machines page's
 * terminals are not stale. Both readers are also invalidated by hand (the
 * page's refresh button, and the fleet stream elsewhere).
 */
export function useLiveMachines() {
  return useQuery({
    queryKey: LIVE_MACHINES_KEY,
    queryFn: ({ signal }) => fetchMachinesLive(signal),
    refetchInterval: 15_000,
    retry: false,
  });
}
