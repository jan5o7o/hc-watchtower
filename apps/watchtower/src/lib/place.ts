// Where a session lives, said the way a human points at it.
//
// hc has no workspaces or tabs: a terminal is the unit, and hc gives every
// terminal a name the operator chose (or that the app generated). That name is
// what disambiguates two sessions in the same folder — the old "(tab 2)"
// suffix existed only because the multiplexer numbered tabs.
import type { FleetAgent, FleetMachine } from '../types';

/** The identifying columns a session row or live agent carries. */
export interface PlaceInput {
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
}

/**
 * herdr names panes `<workspace>:p<n>`, which is the only workspace hint for rows
 * adopted before the tab was recorded (older rows carry no workspace_id).
 */
export function workspaceIdFromPane(paneId: string | null): string | null {
  const match = /^(w[^:]+):/.exec(paneId ?? '');
  return match ? match[1] : null;
}

/** The tab a pane sits in, taken from the live fleet tree when the row cannot say. */
function agentFor(machine: FleetMachine | undefined, paneId: string | null): FleetAgent | null {
  if (!machine || !paneId) return null;
  return machine.agents?.find((agent) => agent.pane_id === paneId) ?? null;
}

export function placeLabel(
  machine: FleetMachine | undefined,
  input: PlaceInput,
  agent?: FleetAgent | null,
): string | null {
  const resolvedAgent = agent ?? agentFor(machine, input.pane_id);
  const workspaceId = input.workspace_id ?? resolvedAgent?.workspace_id ?? workspaceIdFromPane(input.pane_id);
  if (!workspaceId) return null;

  // The workspace/tab hierarchy was removed in the machines-view refactor.
  // `workspaces` is always empty; fall back to the raw workspace id.
  return workspaceId;
}
