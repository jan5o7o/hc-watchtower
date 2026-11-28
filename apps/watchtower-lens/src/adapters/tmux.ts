// tmux: the fallback supervisor.
//
// Present on nearly every Linux box and on macOS via brew. It can do the four
// things the contract needs — start detached, report alive/dead, capture
// output, kill — and nothing more. That is enough to keep the orchestrator
// working on a machine where hc is not running, or not added to the core.
//
// Everything here runs through Device.exec, so it works identically on a
// remote machine and on localhost.

import type { RunCoordinate, RunStatus, StartSpec, WorkspaceSupervisor } from "../../contract";
import { shellJoin, type ExecTransport } from "../device";

const DEAD_FORMAT = "#{pane_dead} #{pane_dead_status}";

export class TmuxSupervisor implements WorkspaceSupervisor {
  readonly kind = "tmux" as const;

  constructor(private readonly device: ExecTransport) {}

  async start(spec: StartSpec): Promise<RunCoordinate> {
    // `remain-on-exit` keeps the pane (and its exit status) after the process
    // ends, so status() can report how it died instead of "vanished".
    const script = [
      `tmux set-option -g remain-on-exit on >/dev/null 2>&1 || true`,
      `tmux new-session -d -s ${spec.name} -c ${spec.cwd} ${shellJoin(spec.argv)}`,
    ].join("; ");

    const result = await this.device.exec(["sh", "-lc", script], {
      env: spec.env,
      timeoutMs: 30_000,
    });
    if (result.code !== 0) {
      throw new Error(`tmux start failed for ${spec.name} (${spec.cwd}): ${result.stderr.trim()}`);
    }
    return { supervisor: "tmux", name: spec.name, session: spec.name };
  }

  async status(coordinate: RunCoordinate): Promise<RunStatus> {
    const session = coordinate.session ?? coordinate.name;
    const result = await this.device.exec([
      "tmux",
      "list-panes",
      "-t",
      session,
      "-F",
      DEAD_FORMAT,
    ]);
    if (result.code !== 0) {
      // No such session: it was killed, or the machine rebooted under it.
      return { state: "lost", exitCode: null, detail: "tmux session not found" };
    }
    const [dead, exit] = result.stdout.trim().split(/\s+/);
    if (dead === "1") {
      return { state: "exited", exitCode: exit === undefined || exit === "" ? null : Number(exit) };
    }
    return { state: "running", exitCode: null };
  }

  async logs(coordinate: RunCoordinate, opts: { tail?: number } = {}): Promise<string> {
    const session = coordinate.session ?? coordinate.name;
    const lines = opts.tail ?? 200;
    const result = await this.device.exec([
      "tmux",
      "capture-pane",
      "-p",
      "-t",
      session,
      "-S",
      `-${lines}`,
    ]);
    if (result.code !== 0) throw new Error(`tmux capture failed: ${result.stderr.trim()}`);
    return result.stdout;
  }

  async stop(coordinate: RunCoordinate): Promise<void> {
    const session = coordinate.session ?? coordinate.name;
    const result = await this.device.exec(["tmux", "kill-session", "-t", session]);
    // Killing an already-dead session is not an error worth failing a phase on.
    if (result.code !== 0 && !/no server running|can't find session/i.test(result.stderr)) {
      throw new Error(`tmux kill failed: ${result.stderr.trim()}`);
    }
  }

  attachHint(coordinate: RunCoordinate): string {
    const session = coordinate.session ?? coordinate.name;
    return `ssh -t ${this.device.machine.target} -- tmux attach -t ${session}`;
  }
}
