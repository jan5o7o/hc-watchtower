// Which machines answer right now, for anywhere a machine is *chosen*.
//
// A dropdown that lists a machine which cannot be reached is a trap: the start
// fails minutes later, or the session lands nowhere. The page already knows the
// registry; this adds the one bit the registry cannot know — reachability — so
// the option can say `offline` before it is picked.
//
// The query itself is `useLiveMachines` (one key, one shape, shared with the
// machines page). This module is only the mapping from that payload to the map
// a picker wants.
import { useMemo } from 'react';
import { useLiveMachines } from './useLiveMachines';

export interface Liveness {
  reachable: boolean;
  coreState: string | null;
}

/** `null` until the first read lands, so labels do not flash "offline". */
export function useMachineLiveness(): Map<string, Liveness> | null {
  const query = useLiveMachines();

  return useMemo(() => {
    if (!query.data) return null;
    const map = new Map<string, Liveness>();
    for (const machine of query.data.machines) {
      map.set(machine.id, { reachable: machine.reachable, coreState: machine.core?.state ?? null });
    }
    return map;
  }, [query.data]);
}

/**
 * `machine-a · offline` — the suffix only when it is not answering.
 *
 * A machine missing from the live payload counts as offline: that payload only
 * lists machines the core knows or that were seen before, so absence means
 * "nothing answered", which is exactly what the option should say.
 */
export function machineOptionLabel(
  label: string,
  liveness: Map<string, Liveness> | null,
  machineId: string,
): string {
  if (!liveness) return label; // still loading: do not accuse a machine
  const entry = liveness.get(machineId);
  if (entry?.reachable) return label;
  return `${label} · offline${entry?.coreState ? ` (${entry.coreState})` : ''}`;
}
