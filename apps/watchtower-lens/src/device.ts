// Devices: what the orchestrator is allowed to assume about a machine.
//
// Two capabilities, deliberately separate:
//
//   Device.exec        — run a short command. Needs nothing but SSH. Every
//                        machine has this; it is never allowed to be missing.
//   Device.supervisor  — own a long-lived process and report on it later.
//                        Pluggable: herdr-core is preferred, tmux is the fallback.
//
// Durability logic must never reach past this interface, which is what keeps
// the supervisor replaceable without touching the task graph (DESIGN.md D3).

import type {
  Machine,
  RunCoordinate,
  RunStatus,
  StartSpec,
  WorkspaceSupervisor,
} from "../contract";

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Device {
  readonly machine: Machine;
  exec(argv: string[], opts?: ExecOptions): Promise<ExecResult>;
  readonly supervisor: WorkspaceSupervisor;
}

/** SSH transport only. Compose it with a supervisor in adapters/index.ts. */
export interface ExecTransport {
  readonly machine: Machine;
  exec(argv: string[], opts?: ExecOptions): Promise<ExecResult>;
}

/** Quote one word for POSIX sh. */
export function shq(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

export function shellJoin(argv: string[]): string {
  return argv.map(shq).join(" ");
}

/**
 * A machine reached over SSH. No agent to install, no daemon to keep alive:
 * this half works when the supervisor is down, asleep, or mid-update.
 */
export class SshDevice implements ExecTransport {
  constructor(
    readonly machine: Machine,
    private readonly options: { sshBin?: string; connectTimeoutSec?: number } = {},
  ) {}

  async exec(argv: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const remote = [
      opts.cwd ? `cd ${shq(opts.cwd)}` : null,
      opts.env
        ? Object.entries(opts.env)
            .map(([k, v]) => `export ${k}=${shq(v)}`)
            .join("; ")
        : null,
      `exec ${shellJoin(argv)}`,
    ]
      .filter(Boolean)
      .join(" && ");

    const ssh = this.options.sshBin ?? "ssh";
    const timeout = `${this.options.connectTimeoutSec ?? 10}`;
    const proc = Bun.spawn(
      [ssh, "-o", `ConnectTimeout=${timeout}`, "-o", "BatchMode=yes", this.machine.target, "--", remote],
      { stdout: "pipe", stderr: "pipe", timeout: opts.timeoutMs },
    );

    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    // 255 is ssh's own "connection failed" — a *retryable* class of failure,
    // distinct from a command that exited 255. The orchestrator needs that
    // distinction to decide sleep-vs-park (DESIGN.md D5).
    return { code, stdout, stderr };
  }
}

/** Exit code meaning "the transport failed", not "the command failed". */
export function isTransportFailure(result: ExecResult): boolean {
  return result.code === 255 || /^ssh: /m.test(result.stderr);
}

/**
 * The same contract, on the machine this process runs on. Used for `exec` on
 * the orchestrator's own machine (an SSH hop to itself is a dependency on an
 * SSH server and its keys, for no gain) and for the hc core channel, which is
 * by definition local: herdr-core dials the other machines itself.
 *
 * A missing binary is a 127, not an exception: callers of `exec` already
 * distinguish "the command failed" from "the transport failed", and a spawn
 * error is the former (`isTransportFailure` is about SSH).
 */
export class LocalTransport implements ExecTransport {
  constructor(readonly machine: Machine) {}

  async exec(argv: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const [program, ...args] = argv;
    if (program === undefined) return { code: 127, stdout: "", stderr: "empty argv" };

    let proc: Bun.ReadableSubprocess;
    try {
      proc = Bun.spawn([program, ...args], {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        stdout: "pipe",
        stderr: "pipe",
        timeout: opts.timeoutMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { code: 127, stdout: "", stderr: `spawn ${program}: ${message}` };
    }

    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  }
}
