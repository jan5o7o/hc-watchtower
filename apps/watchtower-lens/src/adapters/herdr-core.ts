// herdr-core (`hc`): the preferred supervisor.
//
// This replaces the older `herdr` multiplexer adapter. The shift that matters
// is *who dials whom*: herdr required an SSH hop to each machine and a
// `--machine` profile per hop, while one herdr-core core owns the terminals and
// reaches the other machines itself (`--on mini`, address `mini/t7`). So this
// adapter drives the core's CLI, and machine addressing is a name, not a route.
//
// Seven facts verified against a live hc 0.1.14 core on 2026-10-24 (recorded in
// DESIGN.md → "Recon results"), each of which changes the code below:
//
//   1. `run --bg --json` returns `{ address, name, state, cwd, ... }` once the
//      program is started. `address` is `t7` here and `mini/t7` on an added
//      machine — the one string every later call takes.
//
//   2. `get --json` returns a `Terminal` with `state` (`live` | `finished`),
//      `reason`, and a real `exit_code`. No marker files: the old adapter had to
//      write `$?` into a cache directory because herdr had no exit status. hc
//      does, so that whole mechanism is gone rather than ported.
//
//   3. argv is preserved exactly, as separate arguments — no joining, no
//      quoting for a pane's shell. A single string *is* a shell line, which is
//      how `env K=V` injection below works.
//
//   4. `--no-parent` starts a terminal with `parent: null`, even when the
//      orchestrator itself runs inside an hc terminal. Without it a run started
//      by an agent's terminal dies with that terminal, which is the opposite of
//      durability (D7).
//
//   5. Terminals are children of a *core*, not of the caller: when this process
//      restarts, the run keeps going and `get` still answers. That is what makes
//      a handle safe to store and a pid not.
//
//   6. Errors are `{ error: { kind, message, hint } }` on stderr with a nonzero
//      exit code, and the exit code varies by kind (3 for `not_found`, 1 for
//      `spawn_failed`). Classification therefore reads `kind`, never the code.
//
//   7. `not_found` is not proof of loss. A terminal on a machine the core cannot
//      reach is not on a *connected* machine, and `machine list` reports that
//      per machine. Declaring `lost` there would turn a sleeping laptop into a
//      dead run — the exact error D5 exists to prevent.
//
// Two known limits, both deliberate:
//   * `run` takes no `--env`, so `StartSpec.env` is applied with `env(1)`
//     (`env K=V cmd`). POSIX only; the JSON-RPC `terminal.run` does take env, and
//     that is the path to take if a Windows target ever joins the fleet.
//   * A program whose name equals an hc template name starts the template. Use a
//     path (`./reviewer`) for a program that could collide.
//   * A finished terminal is killed, not removed: the screen is the evidence for
//     why a run ended, and `hc rm` would throw it away.

import type { RunCoordinate, RunStatus, StartSpec, WorkspaceSupervisor } from "../../contract";
import type { ExecTransport } from "../device";

/** An `hc` error, carrying the core's own `kind` for the caller to classify. */
export class HerdrCoreError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly retryable: boolean,
    readonly hint?: string,
  ) {
    super(`hc ${kind}: ${message}`);
    this.name = "HerdrCoreError";
  }
}

/**
 * Evidence that the machine or the core is not there *right now*, as opposed to
 * the request being wrong. Task code sleeps and retries the former and parks
 * the latter with a diagnostic (DESIGN.md D5).
 *
 * Match positively, never by exclusion: `machine_unknown` means "add it to the
 * core" and `needs_update` means "update hc there", and retrying either forever
 * is how a fleet wedges. Anything unrecognised is terminal — parking is
 * visible, an endless retry loop is not.
 */
const RETRYABLE_KIND = new Set(["unavailable", "machine_not_connected"]);
const RETRYABLE_MESSAGE = /connection refused|no route to host|network is unreachable|timed out|broken pipe|connection reset/i;

/** `reason` values that mean the program ended, and how much we can say about it. */
const ENDED_REASON: Record<string, { state: "exited" | "lost"; detail?: string }> = {
  exited: { state: "exited" },
  killed: { state: "exited", detail: "killed" },
  signaled: { state: "exited", detail: "ended by a signal" },
  lost: { state: "lost", detail: "terminal lost" },
  holder_lost: { state: "lost", detail: "the core holding it went away" },
  host_shutdown: { state: "lost", detail: "the machine shut down" },
  server_stop: { state: "lost", detail: "the core stopped" },
  stopped_by_restart: { state: "lost", detail: "nothing ran it after a core restart" },
};

/** Machine states from `machine list` that mean "not here now", not "gone". */
const OFFLINE_MACHINE = new Set(["connecting", "unreachable"]);

interface CoreEnvelope {
  error?: { kind?: string; message?: string; hint?: string };
  [field: string]: unknown;
}

interface RunResult {
  address: string;
  name?: string | null;
  state?: string;
}

interface Terminal {
  address: string;
  state: "live" | "finished" | string;
  name: string | null;
  reason: string | null;
  exit_code: number | null;
  signal: number | null;
  status: { state: string; kind?: string | null; msg?: string } | null;
}

interface ReadResult {
  text: string;
  complete: boolean;
  how: string;
  why?: string | null;
}

interface MachineList {
  machines: Array<{ name: string; state: string }>;
}

export interface HerdrCoreSupervisorOptions {
  bin?: string;
  /**
   * The name this machine has in the core's machine list (`hc machine add`).
   * Null starts terminals on the core's own machine, where no `--on` is
   * meaningful. Set by `createDevice`, which is the only code that knows
   * whether the orchestrator runs on the target machine.
   */
  on?: string | null;
}

export class HerdrCoreSupervisor implements WorkspaceSupervisor {
  readonly kind = "herdr-core" as const;

  /**
   * `core` runs `hc` itself: always the local binary, because the core dials
   * the other machines. It is not the target machine's transport.
   */
  constructor(
    private readonly core: ExecTransport,
    private readonly options: HerdrCoreSupervisorOptions = {},
  ) {}

  async start(spec: StartSpec): Promise<RunCoordinate> {
    if (spec.argv.length === 0) {
      throw new HerdrCoreError("invalid_params", `run ${spec.name} has no argv`, false);
    }

    const name = terminalName(spec.name);
    const result = await this.call<RunResult>([
      "run",
      "--bg",
      "--json",
      // A run is fleet work, not this process's child (fact 4).
      "--no-parent",
      "--name",
      name,
      "--cwd",
      spec.cwd,
      // The label is how an operator finds what we started among their own
      // terminals; `hc ls` shows the user's live work too.
      "--label",
      `watchtower-lens=${name}`,
      ...(this.options.on ? ["--on", this.options.on] : []),
      // argv is passed as argv, not as a shell line (fact 3), and `--` keeps a
      // program or argument that begins with `-` from being read as ours.
      "--",
      ...withEnv(spec.argv, spec.env),
    ]);

    return {
      supervisor: "herdr-core",
      name,
      terminal: qualify(result.address, this.options.on ?? null),
    };
  }

  async status(coordinate: RunCoordinate): Promise<RunStatus> {
    const address = coordinate.terminal;
    if (!address) return { state: "lost", exitCode: null, detail: "no terminal in coordinate" };

    let terminal: Terminal;
    try {
      terminal = await this.call<Terminal>(["get", address, "--json"]);
    } catch (error) {
      if (!(error instanceof HerdrCoreError && error.kind === "not_found")) throw error;
      // A terminal the core cannot see may be a terminal it cannot *reach*:
      // ask why before calling the run lost (fact 7).
      const trouble = await this.machineTrouble(address);
      if (trouble) throw trouble;
      return { state: "lost", exitCode: null, detail: "terminal not found (removed, or the core's state was wiped)" };
    }

    if (terminal.state === "live") {
      // `spawn_pending` is a reason on a live terminal: the holder timed out
      // starting the program but may still start it. That is `starting`, not
      // `running` — a later check must not assume the program is up.
      if (terminal.reason === "spawn_pending") {
        return { state: "starting", exitCode: null, detail: "spawn pending" };
      }
      const blocked = terminal.status?.state === "blocked" ? blockedDetail(terminal.status) : undefined;
      return blocked ? { state: "running", exitCode: null, detail: blocked } : { state: "running", exitCode: null };
    }

    const ended = terminal.reason ? ENDED_REASON[terminal.reason] : undefined;
    if (!ended) {
      // Unknown reason: do not claim an exit code we cannot vouch for. `lost`
      // with the reason in `detail` is visible; a wrong `exited` is not.
      return { state: "lost", exitCode: null, detail: `ended: ${terminal.reason ?? "unknown"}` };
    }
    if (ended.state === "lost") return { state: "lost", exitCode: null, detail: ended.detail };

    const signal = terminal.signal === null ? null : `signal ${terminal.signal}`;
    const detail = signal ?? ended.detail;
    return detail
      ? { state: "exited", exitCode: terminal.exit_code ?? null, detail }
      : { state: "exited", exitCode: terminal.exit_code ?? null };
  }

  async logs(coordinate: RunCoordinate, opts: { tail?: number } = {}): Promise<string> {
    const address = coordinate.terminal;
    if (!address) return "";
    try {
      const result = await this.call<ReadResult>([
        "read",
        address,
        "--json",
        "--lines",
        String(opts.tail ?? 200),
      ]);
      // `complete: false` means "the screen, not the history" (a full-screen
      // program that is still working). Partial is still what it said.
      return result.text;
    } catch (error) {
      if (!(error instanceof HerdrCoreError && error.kind === "not_found")) throw error;
      // A terminal that was removed is not an error for a caller asking what it
      // said. A machine that cannot be reached *is* — see status().
      const trouble = await this.machineTrouble(address);
      if (trouble) throw trouble;
      return "";
    }
  }

  async stop(coordinate: RunCoordinate): Promise<void> {
    const address = coordinate.terminal;
    if (!address) return;
    try {
      // Kill, and leave it finished: `hc rm` would delete the screen that says
      // why it ended. `hc ls` hides finished terminals, so nothing accumulates
      // in the operator's view, and the registry records intent before stopping.
      await this.call<Terminal>(["kill", address, "--json"]);
    } catch (error) {
      if (error instanceof HerdrCoreError && error.kind === "not_found") return;
      throw error;
    }
  }

  attachHint(coordinate: RunCoordinate): string {
    const bin = this.options.bin ?? "hc";
    return coordinate.terminal ? `${bin} attach ${coordinate.terminal}` : `${bin} ls`;
  }

  /**
   * Why a `not_found` may not mean `lost`: returns the error to throw instead,
   * or null when the machine is connected and the terminal is genuinely gone.
   */
  private async machineTrouble(address: string): Promise<HerdrCoreError | null> {
    const slash = address.indexOf("/");
    // No prefix: this core's own machine is answering, so `not_found` is real.
    if (slash <= 0) return null;
    const machine = address.slice(0, slash);

    const list = await this.call<MachineList>(["machine", "list", "--json"]);
    const found = list.machines.find((candidate) => candidate.name === machine);
    if (!found) {
      return new HerdrCoreError(
        "machine_unknown",
        `no machine "${machine}" in this core`,
        false,
        `hc machine add <ssh-target> --name <name> (add --install to copy hc there)`,
      );
    }
    if (found.state === "connected") return null;
    if (found.state === "needs_login") {
      return new HerdrCoreError("needs_login", `machine "${machine}" needs a login`, false, `hc machine login ${machine}`);
    }
    return new HerdrCoreError(
      "machine_not_connected",
      `machine "${machine}" is ${found.state}`,
      OFFLINE_MACHINE.has(found.state),
      found.state === "connecting" ? "it is dialing now; retry" : "hc machine connect " + machine,
    );
  }

  /** Run one hc command and decode its JSON, or throw a classified error. */
  private async call<T>(args: string[]): Promise<T> {
    const result = await this.core.exec([this.options.bin ?? "hc", ...args]);
    const envelope = parseJson(result.stdout) ?? parseJson(result.stderr);

    if (result.code !== 0 || !envelope || envelope.error) {
      const kind = envelope?.error?.kind ?? `exit_${result.code}`;
      const message = envelope?.error?.message ?? (result.stderr.trim() || "no output");
      throw new HerdrCoreError(
        kind,
        message,
        RETRYABLE_KIND.has(kind) || RETRYABLE_MESSAGE.test(message),
        envelope?.error?.hint ?? undefined,
      );
    }
    return envelope as T;
  }
}

/**
 * An hc terminal name: 1-32 of `a-z 0-9 - _`, starting with a letter or digit,
 * and not shaped like a terminal address (`t7`). Our ids are broader, so the
 * mapping is lossy: two run ids can collapse to one name, and the core answers
 * `name_taken` for the second. That is a visible, classified failure — better
 * than a silent overwrite of a live terminal.
 */
export function terminalName(runName: string): string {
  const cleaned = runName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (cleaned === "") return "pw-run";
  if (/^t\d+$/.test(cleaned)) return `pw-${cleaned}`;
  return cleaned;
}

/**
 * `env K=V …` in front of argv, because `hc run` has no `--env` flag. argv stays
 * argv: `env` runs the program itself, so no shell is involved.
 */
function withEnv(argv: string[], env: Record<string, string> | undefined): string[] {
  const pairs = Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`);
  return pairs.length === 0 ? argv : ["env", ...pairs, ...argv];
}

/** The run address is already qualified on a remote machine; make sure of it. */
function qualify(address: string, on: string | null): string {
  if (!on || address.includes("/")) return address;
  return `${on}/${address}`;
}

function blockedDetail(status: { state: string; kind?: string | null; msg?: string }): string {
  const kind = status.kind ? `: ${status.kind}` : "";
  return `blocked${kind} — a person is needed`;
}

function parseJson(text: string): CoreEnvelope | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return JSON.parse(trimmed) as CoreEnvelope;
  } catch {
    return null;
  }
}
