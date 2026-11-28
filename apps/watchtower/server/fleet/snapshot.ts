// Layer 2b — fleet reads and reconciliation into the SQLite cache.
//
// hc is authoritative for existence; these rows are a cache. One call,
// `hc ls --all --json`, returns every terminal on every machine the core knows,
// so a fleet refresh is one round trip rather than one per machine. Events
// (`hc events`) are invalidation signals: they trigger that one read, never a
// merge — there is no per-field state here worth maintaining.
//
// The `/api/machines/live` endpoint replaces the old machine → workspace → tab
// hierarchy with the honest one: machines → terminals. hc has no workspaces or
// tabs: a terminal is the only unit. The `/api/fleet` endpoint still builds the
// old shape for sidebar consumers (useFleet) but its workspace/tab arrays are
// empty — those consumers only read machine-level counts and agents.
import { listMachines, markMachineSeen, type MachineRow } from '../db';
import {
  machineFor,
  listFleet,
  listCoreMachines,
  statusOf,
  type CoreMachine,
  type HcMachine,
  type Terminal,
} from './hc';

/** A live program in a terminal. hc's `agent` field is what it sees running. */
export interface FleetAgent {
  name: string | null;
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  status: string | null;
  /** hc's turn counter, and when the status last changed. A board card needs
   *  both to say "running, turn 7" or "finished 4m ago" without a second read. */
  turn: number | null;
  status_ms: number | null;
  /** Why a finished program ended (`killed`) and with what code, if it did. */
  reason: string | null;
  exit_code: number | null;
  /** When the program was created — the closest thing to "when this run began"
   *  for a run this gateway never wrote a session row for. */
  created_ms: number | null;
  /** The pi transcript path, when the gateway has found it. */
  session_path: string | null;
  cwd: string | null;
  title: string | null;
}

export interface FleetMachine {
  id: string;
  label: string;
  host_kind: string;
  target: string | null;
  notes: string | null;
  reachable: boolean;
  error: string | null;
  /** hc reports a line per added machine; null for the core's own machine. */
  forward: { state: string; restarts: number; error?: string } | null;
  /**
   * The core's own row for this machine (`hc machine ls`), or null when the
   * core has never been told about it. `state`/`version` come from there, not
   * from the registry: the registry says where a machine *should* be, the core
   * says where it *is*.
   */
  core: {
    state: string;
    version: string | null;
    target: string | null;
    via: boolean;
    temporary: boolean;
  } | null;
  server_version: string | null;
  last_seen: number | null;
  tab_count: number;
  /** Kept for backward compat; always empty — use `/api/machines/live` instead. */
  agents: FleetAgent[];
}

/** Polled reads share a read for this long; the event stream forces past it. */
const SHARE_MS = 500;

let shared: { at: number; result: Awaited<ReturnType<typeof listFleet>> } | null = null;
let sharedInflight: Promise<Awaited<ReturnType<typeof listFleet>>> | null = null;

/**
 * One fleet read shared by every caller in the same instant.
 *
 * The event stream, /api/fleet and a session reconcile can all want the fleet
 * at once; hc answers in one call, so they all get the same answer instead of
 * racing four identical subprocesses.
 */
async function readFleet(force = false): Promise<Awaited<ReturnType<typeof listFleet>>> {
  if (!force && shared && Date.now() - shared.at < SHARE_MS) return shared.result;
  if (sharedInflight) return sharedInflight;
  sharedInflight = listFleet()
    .then((result) => {
      shared = { at: Date.now(), result };
      return result;
    })
    .finally(() => {
      sharedInflight = null;
    });
  return sharedInflight;
}

function base(machine: MachineRow) {
  return {
    id: machine.id,
    label: machine.label,
    host_kind: machine.host_kind,
    target: machine.target,
    notes: machine.notes,
    server_version: machine.server_version,
    last_seen: machine.last_seen,
    // Filled by fleetTree from `hc machine ls`; every early return keeps this
    // shape so a caller never has to ask whether the field exists.
    core: null as FleetMachine['core'],
  };
}

function agentsFromTerminals(terminals: Terminal[]): FleetAgent[] {
  return terminals.map((terminal) => ({
    name: terminal.name ?? terminal.agent ?? null,
    pane_id: terminal.address,
    tab_id: terminal.address,
    workspace_id: terminal.address,
    status: statusOf(terminal),
    turn: terminal.turn ?? null,
    status_ms: terminal.status_ms ?? null,
    reason: terminal.reason ?? null,
    exit_code: terminal.exit_code ?? null,
    created_ms: terminal.created_ms ?? null,
    session_path: null,
    cwd: terminal.cwd ?? null,
    title: terminal.title?.trim() || terminal.name || null,
  }));
}

/** The terminals that belong to one machine row. */
function terminalsFor(machine: MachineRow, terminals: Terminal[]): Terminal[] {
  return terminals.filter((terminal) => machineFor(terminal) === machine.hc_name);
}

function hcMachineNamed(machines: HcMachine[], name: string | null): HcMachine | undefined {
  if (!name) return undefined;
  return machines.find((candidate) => candidate.name === name);
}

function build(machine: MachineRow, result: Awaited<ReturnType<typeof listFleet>>): FleetMachine {
  if (!result.ok) {
    return {
      ...base(machine),
      reachable: false,
      error: result.error,
      forward: null,
      tab_count: 0,
      agents: [],
    };
  }

  const line = hcMachineNamed(result.data.machines, machine.hc_name);

  // A machine the core has never been told about is not an outage: it is a
  // missing `hc machine add`, and saying that is the difference between a
  // dashboard nobody can fix and one that tells you what to type.
  if (machine.hc_name && !line) {
    return {
      ...base(machine),
      reachable: false,
      error: `not in the hc core (hc machine add ${machine.target ?? '<ssh-target>'} --name ${machine.hc_name} --install)`,
      forward: null,
      tab_count: 0,
      agents: [],
    };
  }

  if (line && line.state !== 'connected') {
    return {
      ...base(machine),
      reachable: false,
      error: `machine is ${line.state}`,
      forward: { state: line.state, restarts: 0 },
      tab_count: 0,
      agents: [],
    };
  }

  const terminals = terminalsFor(machine, result.data.terminals);
  markMachineSeen(machine.id, line?.version ?? machine.server_version ?? null);

  return {
    ...base(machine),
    reachable: true,
    error: null,
    // Only what hc reports. Falling back to the stored value would keep showing
    // a herdr version (0.9.x) for a machine that now answers over hc, which is
    // worse than showing nothing.
    server_version: line?.version ?? null,
    last_seen: Date.now(),
    forward: line ? { state: line.state, restarts: 0 } : null,
    tab_count: terminals.length,
    agents: agentsFromTerminals(terminals),
  };
}

/** Every enabled machine, from one hc call. The event stream calls this. */
export async function refreshAll(): Promise<FleetMachine[]> {
  const result = await readFleet(true);
  return listMachines()
    .filter((machine) => machine.enabled === 1)
    .map((machine) => build(machine, result));
}

/**
 * The whole fleet.
 *
 * Cached for a moment so the SPA's poll and the event-driven refresh coalesce;
 * `force` is for a caller that has just seen an event.
 */
export async function fleetTree(force = false): Promise<FleetMachine[]> {
  const result = await readFleet(force);
  // The core's machine list is a second read, and it can fail on its own (an
  // older hc without `machine ls`). A failed read degrades to `core: null` on
  // every row rather than emptying the fleet.
  //
  // `tab_count` is the terminal count, kept for the sidebar's badge; the real
  // model (machines → terminals, with each terminal's session) is
  // `/api/machines/live`. The name is a leftover of the multiplexer's hierarchy —
  // renaming it is an API change, not a cleanup.
  const core = await listCoreMachines();
  const coreByName = new Map<string, CoreMachine>(
    (core.ok ? core.data.machines : []).map((machine) => [machine.name, machine]),
  );

  // Same visibility rule as /api/machines/live, so the sidebar and the Machines
  // page never disagree: the core's machines, plus a registry row that was seen
  // before and is merely offline. A row the core has never heard of and that has
  // no `last_seen` is a leftover entry, not a machine.
  const coreNames = new Set([...coreByName.keys()]);
  const machines = listMachines().filter(
    (machine) =>
      machine.enabled === 1 &&
      (!machine.hc_name || coreNames.has(machine.hc_name) || machine.last_seen !== null),
  );
  return machines.map((machine) => {
    const value = build(machine, result);
    const line = machine.hc_name ? coreByName.get(machine.hc_name) : undefined;
    if (line) {
      value.core = {
        state: line.state,
        version: line.version,
        target: line.target,
        via: Boolean(line.via),
        temporary: Boolean(line.temporary),
      };
      // The core is the better source for the far side's version: `hc ls` does
      // not report one for every machine, `hc machine ls` does.
      if (!value.server_version && line.version) value.server_version = line.version;
    } else {
      value.core = null;
    }
    return value;
  });
}

/**
 * Core machines with no registry row: the ones this app can see but cannot
 * label, so it says so instead of hiding them.
 */
export async function unregisteredCoreMachines(): Promise<CoreMachine[]> {
  const [core, machines] = [await listCoreMachines(), listMachines()];
  if (!core.ok) return [];
  const known = new Set(machines.map((machine) => machine.hc_name).filter(Boolean));
  return core.data.machines.filter((machine) => !known.has(machine.name));
}
