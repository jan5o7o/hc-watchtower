// Shared API types — mirror of the JSON contracts served by the Bun gateway.
//
// These are deliberately structural copies of the wire shapes rather than
// imports from `server/`: the browser bundle must not pull server code in, and
// the gateway is allowed to add fields without breaking the UI.

/** Registry host kinds as sent by the API. */
export type HostKind = 'hc' | 'local' | 'offline';

/** herdr agent lifecycle: idle | working | blocked | done | unknown. */
export type AgentStatus = string;

export interface FleetAgent {
  name: string | null;
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  status: string | null;
  session_path: string | null;
  cwd: string | null;
  title: string | null;
}

export interface FleetMachine {
  id: string;
  label: string;
  host_kind: HostKind;
  /** ssh target for remote machines, null for local. */
  target: string | null;
  notes: string | null;
  /** false when the machine could not be read (core disconnected). */
  reachable: boolean;
  /** Reason for `reachable: false`, never null in that case. */
  error: string | null;
  /**
   * The core's own row for this machine (`hc machine ls`). Null when the core
   * has never been told about it — the registry says where it should be, this
   * says where it is.
   */
  core?: {
    state: string;
    version: string | null;
    target: string | null;
    via: boolean;
    temporary: boolean;
  } | null;
  server_version: string | null;
  /** epoch ms */
  last_seen: number | null;
  tab_count: number;
  /** Live pi agents in this machine's terminals, whether this app created them or not. */
  agents?: FleetAgent[];
}

/**
 * A deployment's own name, as `/api/health` reports it: the kind is the word on
 * the header's badge, the detail is what tells two of them apart.
 */
export interface InstanceTag {
  kind: string;
  detail: string | null;
  label: string;
}

export interface Health {
  ok: boolean;
  service: string;
  version: string;
  /**
   * Which gateway answered, when the process was told (`WATCHTOWER_INSTANCE`).
   *
   * Optional on purpose: an older gateway does not answer it, and an absent field
   * means "the fleet's own deployment" — which is exactly what draws no badge.
   * `server/instance.ts` owns the shape and the parsing.
   */
  instance?: InstanceTag | null;
  /** The herdr-core core this gateway reads (one per host). */
  hc: {
    ok: boolean;
    version?: string;
    socket?: string;
    status?: string;
    error?: string;
  };
  /**
   * Whether pi exists on this host — the harness every session runs. Optional:
   * a `dist`-only deploy can reach a gateway that does not answer it yet, and an
   * absent field must mean "unknown", never "missing".
   */
  pi?: {
    ok: boolean;
    path: string | null;
    /** What `pi --version` printed; null when it did not run. */
    version: string | null;
    /** One clause for a dash: why pi is not usable. */
    error: string | null;
    /**
     * `missing` and `broken` are facts (absent, or present but not runnable);
     * `unreachable` means the check itself failed.
     */
    reason: 'missing' | 'broken' | 'unreachable' | null;
    /** The label of this host, as the fleet names it. */
    machine: string | null;
  };
  /**
   * The build serving this instance, read from the release prefix's `.release-id`.
   * `null` in a checkout — there is no release to name — which is why the shell
   * draws nothing rather than an empty chip.
   */
  build?: { commit: string; releasedAt: string } | null;
  db: { path: string | null; machines: number };
  uptimeSec: number;
}

/**
 * A row of the `machine` table as `/api/machines` returns it: the registry as
 * configured, without reading the fleet.
 */
export interface MachineRecord {
  id: string;
  label: string;
  target: string | null;
  session: string | null;
  enabled: number;
  host_kind: HostKind;
  last_seen: number | null;
  server_version: string | null;
  notes: string | null;
}

export interface FleetResult {
  machines: FleetMachine[];
}
