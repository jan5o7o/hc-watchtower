// `/api/machines/live` — honest fleet view built on hc's real model.
//
// This replaces the synthetic machine → workspace → tab hierarchy with the
// actual one: machines → terminals. Terminals are the only unit hc knows:
// there is no workspace or tab indirection. The old tree built one workspace
// and one tab per terminal with the same id at every level, which made the
// hierarchy a lie that cost complexity for no signal. This endpoint serves
// the real structure: a machine has a list of terminals, each with its own
// address, agent, status, and an optional link to a gateway session.
import { listMachines, type MachineRow } from '../db';
import {
  listCoreMachines,
  listFleet,
  statusReport,
  type CoreMachine,
  type Terminal,
} from './hc';
import { listSessions, type SessionRecord } from '../sessions/lifecycle';

/** One terminal as seen by the gateway: hc data plus an optional session link. */
export interface LiveTerminal {
  address: string;
  name: string | null;
  /** The program running in the terminal (pi, sh, node). */
  agent: string | null;
  cwd: string | null;
  /** 'live' | 'finished' */
  state: string;
  /** pi's own lifecycle state: idle | working | done | blocked | error | null. */
  status: { state: string; app?: string; kind?: string | null; msg?: string } | null;
  turn: number | null;
  /** When hc created the terminal (epoch ms), for "most recent first". */
  created_ms: number | null;
  /**
   * When the gateway created this terminal's session, if it has one.
   *
   * `hc ls --json` carries no timestamps (only `hc get` does, one call per
   * terminal), so recency comes from the session row — and it has to be
   * `created_at`, not `last_seen`: reconcile touches `last_seen` for every live
   * session, which makes all of them look equally recent.
   */
  session_created_ms: number | null;
  /** Gateway session id when this terminal is tracked, null otherwise. */
  session_id: string | null;
  /** The watchtower project this session belongs to, when tracked. */
  project_id: string | null;
  project_name: string | null;
}

/** A machine in the live fleet view. */
export interface LiveMachine {
  id: string;
  label: string;
  host_kind: string;
  target: string | null;
  reachable: boolean;
  /** Reason for unreachable, never null in that case. */
  error: string | null;
  /** The core's row for this machine. Null when the core has never heard of it. */
  core: {
    state: string;
    version: string | null;
    target: string | null;
    via: boolean;
    temporary: boolean;
  } | null;
  last_seen: number | null;
  /**
   * False for a machine the core dials that has no registry row. It is still a
   * real machine — it just cannot be labelled from `machines.json` yet.
   */
  registry: boolean;
  /**
   * This machine's id in the store (`watchtower_id`), the spelling a project's
   * workspace row uses. Null for a core-only machine, which has no registry row
   * and therefore cannot own a project. The one bridge between the two
   * vocabularies, shipped here so a reader can join a project's space to the
   * machine card without a second read.
   */
  store_id: string | null;
  /**
   * The core's own name for the machine (`--on` takes it, addresses are prefixed
   * with it), or null for the core's own host. Named explicitly rather than
   * inferred from `label`: registering a discovered machine sends this string to
   * the API, and a label is something a person edits.
   */
  core_name: string | null;
  /**
   * `machines.json`'s own note about the machine (when it was added, and how),
   * or null. The registry's one piece of prose about a machine, so the page's
   * details tab — which says what this gateway has on record — is where it is
   * read rather than a file nobody opens.
   */
  notes: string | null;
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

/**
 * Which machine a terminal belongs to, as a registry id rather than hc name.
 *
 * Returns null for the core's own machine (no prefix).
 * Returns the registry machine id for remote machines.
 */
function machineIdFor(
  address: string,
  machineByName: Map<string, MachineRow>,
  localId: string | null,
): string | null {
  const slash = address.indexOf('/');
  // No prefix = the core's own machine, which has no `hc_name` and therefore is
  // not in `machineByName` — it has to be passed in, not looked up, or every
  // local terminal falls through to "belongs to no machine" and disappears.
  if (slash <= 0) return localId;
  return machineByName.get(address.slice(0, slash))?.id ?? null;
}

/** Session record matched to a terminal by pane_id and machine_id. */
function sessionForTerminal(
  address: string,
  machineId: string,
  sessionsByMachine: Map<string, SessionRecord[]>,
): SessionRecord | undefined {
  const candidates = sessionsByMachine.get(machineId) ?? [];
  return candidates.find((s) => s.pane_id === address);
}

/**
 * The whole live fleet: every enabled machine and its terminals, plus core-only
 * machines that have no registry row.
 *
 * One call to hc (`hc ls --all --json`) and one session query produce the full
 * payload. The core machine list (`hc machine ls`) is read separately for the
 * `core_only` section.
 */
export async function machineLivePayload(): Promise<MachineLivePayload> {
  // Live terminals only, matching the sidebar's counts (`/api/fleet` reads the
  // same set). With `--all` this page listed finished terminals the sidebar did
  // not count, so the same machine showed 14t here and 11t there.
  const fleet = await listFleet(false);
  const machines = listMachines();
  const sessions = listSessions();
  const core = await listCoreMachines();

  // Index sessions by machine id for fast lookup.
  const sessionsByMachine = new Map<string, SessionRecord[]>();
  for (const s of sessions) {
    const list = sessionsByMachine.get(s.machine_id) ?? [];
    list.push(s);
    sessionsByMachine.set(s.machine_id, list);
  }

  // Index registry machines by hc_name for mapping terminals to registry rows.
  const machineByName = new Map<string, MachineRow>();
  for (const m of machines) {
    if (m.hc_name) machineByName.set(m.hc_name, m);
  }
  const localId = machines.find((m) => m.enabled === 1 && !m.hc_name)?.id ?? null;

  // Index core machine lines by name.
  const coreByName = new Map<string, CoreMachine>(
    (core.ok ? core.data.machines : []).map((c) => [c.name, c]),
  );

  /**
   * What belongs in the list: machines the core knows, plus a registry row that
   * was *detected before* (it has a `last_seen`) and is merely offline now.
   *
   * A registry row the core has never heard of and that has never been seen is
   * not a machine in this fleet — it is a leftover `machines.json` entry, and
   * listing it with 0 terminals is how the old list went quietly stale.
   */
  const coreNames = new Set((core.ok ? core.data.machines : []).map((c) => c.name));
  const enabledMachines = machines.filter(
    (m) => m.enabled === 1 && (!m.hc_name || coreNames.has(m.hc_name) || m.last_seen !== null),
  );
  const result: LiveMachine[] = [];

  for (const row of enabledMachines) {
    const line = row.hc_name ? coreByName.get(row.hc_name) : undefined;

    if (!fleet.ok) {
      // hc could not be read at all: every machine is unreachable.
      result.push({
        id: row.id,
        label: row.label,
        host_kind: row.host_kind,
        target: row.target,
        reachable: false,
        error: fleet.error,
        core: line ? { state: line.state, version: line.version, target: line.target, via: Boolean(line.via), temporary: Boolean(line.temporary) } : null,
        last_seen: row.last_seen,
        registry: true,
        store_id: row.watchtower_id,
        core_name: row.hc_name,
        notes: row.notes,
        terminal_count: 0,
        terminals: [],
      });
      continue;
    }

    // Not in the core at all: config error.
    if (row.hc_name && !line) {
      result.push({
        id: row.id,
        label: row.label,
        host_kind: row.host_kind,
        target: row.target,
        reachable: false,
        error: `not in the hc core (hc machine add ${row.target ?? '<ssh-target>'} --name ${row.hc_name} --install)`,
        core: null,
        last_seen: row.last_seen,
        registry: true,
        store_id: row.watchtower_id,
        core_name: row.hc_name,
        notes: row.notes,
        terminal_count: 0,
        terminals: [],
      });
      continue;
    }

    if (line && line.state !== 'connected') {
      // Machine exists in core but is not connected.
      const stale = fleet.data.terminals.filter(
        (t) => row.hc_name && machineIdFor(t.address, machineByName, localId) === row.id,
      );
      const terminals: LiveTerminal[] = stale.map((t) => terminalToLive(t, row.id, sessionsByMachine));
      result.push({
        id: row.id,
        label: row.label,
        host_kind: row.host_kind,
        target: row.target,
        reachable: false,
        error: `machine is ${line.state}`,
        core: { state: line.state, version: line.version, target: line.target, via: Boolean(line.via), temporary: Boolean(line.temporary) },
        last_seen: row.last_seen,
        registry: true,
        store_id: row.watchtower_id,
        core_name: row.hc_name,
        notes: row.notes,
        terminal_count: terminals.length,
        terminals,
      });
      continue;
    }

    // Reachable: collect this machine's terminals from the fleet snapshot.
    const machineTerminals = fleet.data.terminals.filter((t) => {
      const mid = machineIdFor(t.address, machineByName, localId);
      return mid === row.id;
    });

    const terminals: LiveTerminal[] = machineTerminals
      .map((t) => terminalToLive(t, row.id, sessionsByMachine))
      // Newest first: the terminal you just opened is the one you came back for,
      // and an address sort buried it under every older one on that machine.
      // Terminals the gateway did not open have no timestamp at all, so they sort
      // after the ones it did, by address.
      .sort((a, b) => {
        const recency = (x: typeof a) => x.session_created_ms ?? x.created_ms ?? 0;
        return recency(b) - recency(a) || a.address.localeCompare(b.address);
      });

    result.push({
      id: row.id,
      label: row.label,
      host_kind: row.host_kind,
      target: row.target,
      reachable: true,
      error: null,
      core: line ? { state: line.state, version: line.version, target: line.target, via: Boolean(line.via), temporary: Boolean(line.temporary) } : null,
      last_seen: Date.now(),
      registry: true,
      store_id: row.watchtower_id,
      core_name: row.hc_name,
      notes: row.notes,
      terminal_count: terminals.length,
      terminals,
    });
  }

  // Core-only machines: hc dials them but this registry has no row. They are
  // listed (they exist) and flagged, so the page can say "register me" instead of
  // hiding a reachable machine behind a banner.
  const coreOnly: CoreOnlyMachine[] = [];
  if (core.ok) {
    const knownNames = new Set(machines.map((m) => m.hc_name).filter(Boolean));
    for (const c of core.data.machines) {
      if (knownNames.has(c.name)) continue;
      coreOnly.push({ name: c.name, state: c.state, version: c.version ?? null });
      const terminals = fleet.ok
        ? fleet.data.terminals
            .filter((t) => t.address.startsWith(`${c.name}/`))
            .map((t) => terminalToLive(t, `core:${c.name}`, sessionsByMachine))
        : [];
      result.push({
        id: `core:${c.name}`,
        label: c.name,
        host_kind: 'hc',
        target: c.target ?? null,
        reachable: c.state === 'connected',
        error: c.state === 'connected' ? null : `machine is ${c.state}`,
        core: { state: c.state, version: c.version, target: c.target, via: Boolean(c.via), temporary: Boolean(c.temporary) },
        last_seen: Date.now(),
        registry: false,
        store_id: null,
        core_name: c.name,
        // No registry row, so there is no registry prose about it either.
        notes: null,
        terminal_count: terminals.length,
        terminals,
      });
    }
  }

  // The core's machines first, in the core's terms; a registry row the core has
  // never heard of is a configuration problem, not a machine, so it sorts last
  // and the view labels it as such. Without this the list was alphabetical and
  // "mini" — which does not exist to hc at all — sat between two real machines.
  // The core's own machine (no hc_name) first — it is the one you are on — then
  // machines the core dials that no row names, because those are the ones asking
  // for a decision (and the register control is on the card), then machines the
  // core dials, then registry rows the core does not know.
  const rank = (m: LiveMachine): number =>
    m.registry === false ? 1 : m.core === null && m.reachable ? 0 : m.core ? 2 : 3;
  result.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));

  return { machines: result, core_only: coreOnly.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Convert an hc Terminal to a LiveTerminal, joining session data. */
function terminalToLive(
  terminal: Terminal,
  machineId: string,
  sessionsByMachine: Map<string, SessionRecord[]>,
): LiveTerminal {
  const session = sessionForTerminal(terminal.address, machineId, sessionsByMachine);
  const status = statusReport(terminal);
  return {
    address: terminal.address,
    name: terminal.name ?? terminal.agent ?? null,
    agent: terminal.agent ?? null,
    cwd: terminal.cwd ?? null,
    state: terminal.state,
    status,
    turn: terminal.turn ?? null,
    created_ms: typeof terminal.created_ms === 'number' ? terminal.created_ms : null,
    session_created_ms: session?.created_at ?? null,
    session_id: session?.id ?? null,
    project_id: session?.project_id ?? null,
    project_name: session?.project_name ?? null,
  };
}