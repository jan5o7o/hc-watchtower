// Which machines a project is *on*, not which machines it *may* go to.
//
// `placement.ranked` answers a routing question: every machine the policy would
// accept. That list is long for a project with a permissive policy (four of them
// here), and printing it under a project's name said "this is where the project
// is" about machines nothing has ever run on. The header wants the machines in
// play — a workspace row, or a session that was actually started there — and the
// full ranked list belongs in the workspaces tab, beside the folder you would
// open a shell in.
//
// Two id spaces meet here and only one is a bug waiting to happen: workspaces and
// `placement` speak *watchtower* ids (`vps`, `machine-a`), sessions speak *gateway*
// ids (`local`, `pop`). `watchtower_id` on the machine list is the only bridge,
// so the caller passes the lookup rather than a pre-joined set.

export function machinesInUse(
  ranked: readonly string[],
  workspaces: ReadonlyArray<{ machineId: string }>,
  sessionMachineIds: Iterable<string>,
  gatewayIdFor: (storeId: string) => string | undefined,
): string[] {
  const placed = new Set(workspaces.map((workspace) => workspace.machineId));
  const used = new Set(sessionMachineIds);
  return ranked.filter((storeId) => {
    if (placed.has(storeId)) return true;
    const gatewayId = gatewayIdFor(storeId);
    return gatewayId !== undefined && used.has(gatewayId);
  });
}

/**
 * The machines a project's *record* names, for the details tab.
 *
 * Two facts, and neither is "every machine the policy would accept": where the
 * project has a space (a workspace row — the folder it lives in), and which
 * machine the policy prefers (the edit form's *default machine*). `ranked` alone
 * is a routing answer: for a permissive policy it is the whole fleet, and the
 * details tab used to print all four as though the project were on each of them.
 *
 * A preferred machine is kept only while it is ranked — one the policy now
 * forbids (or that lost a required tag) cannot be where work starts, so listing
 * it would be a claim the store would refuse. A placed machine is kept even when
 * it is no longer eligible: the project really is on that disk, and the
 * placement card below is where "and it may not go there any more" is said.
 *
 * Ranked order first (it is the operator's preference order, so a default leads),
 * then any placed machine the ranking does not mention. No repeats.
 */
export function machinesOnRecord(
  ranked: readonly string[],
  prefer: readonly string[],
  workspaces: ReadonlyArray<{ machineId: string }>,
): string[] {
  const placed = new Set(workspaces.map((workspace) => workspace.machineId));
  const preferred = new Set(prefer);
  const on = ranked.filter((storeId) => placed.has(storeId) || preferred.has(storeId));
  for (const storeId of placed) {
    if (!on.includes(storeId)) on.push(storeId);
  }
  return on;
}
