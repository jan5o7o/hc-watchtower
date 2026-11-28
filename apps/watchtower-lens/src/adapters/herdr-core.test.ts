import { describe, expect, it } from "bun:test";
import type { Machine } from "../../contract";
import type { ExecResult, ExecTransport } from "../device";
import {
  HerdrCoreError,
  HerdrCoreSupervisor,
  terminalName,
  type HerdrCoreSupervisorOptions,
} from "./herdr-core";

const machine: Machine = {
  id: "mini",
  label: "mini",
  target: "machine-c",
  tags: ["apple"],
  supervisor: "herdr-core",
  hcMachine: "mini",
};

function makeSupervisor(exec: ExecTransport["exec"], options: HerdrCoreSupervisorOptions = {}) {
  const transport: ExecTransport = { machine, exec };
  return new HerdrCoreSupervisor(transport, options);
}

interface Answer {
  /** Matched against the hc subcommand and its first argument. */
  match: string;
  result?: unknown;
  error?: { kind: string; message: string; hint?: string };
  code?: number;
}

interface Call {
  argv: string[];
}

/**
 * A transport that answers by matching the hc command and records argv. Errors
 * go to stderr with a nonzero exit code, exactly as hc does (fact 6).
 */
function fakeTransport(answers: Answer[]) {
  const calls: Call[] = [];
  const exec = async (argv: string[]): Promise<ExecResult> => {
    calls.push({ argv });
    const key = argv.slice(1, 3).join(" ");
    const answer = answers.find((candidate) => key.startsWith(candidate.match));
    if (!answer) throw new Error(`unexpected hc call: ${key}`);
    if (answer.error) {
      return { code: answer.code ?? 1, stdout: "", stderr: JSON.stringify({ error: answer.error }) };
    }
    return { code: answer.code ?? 0, stdout: JSON.stringify(answer.result), stderr: "" };
  };
  return { exec, calls };
}

const coordinate = { supervisor: "herdr-core" as const, name: "pw-1", terminal: "t3" };

describe("HerdrCoreSupervisor.start", () => {
  it("starts one background terminal with no parent and passes argv unjoined", async () => {
    const transport = fakeTransport([{ match: "run --bg", result: { address: "t3", name: "pw-1", state: "live" } }]);
    const supervisor = makeSupervisor(transport.exec);

    const started = await supervisor.start({
      name: "pw-1",
      cwd: "/srv/etch",
      argv: ["bun", "run", "dev server"],
    });

    expect(started).toEqual({ supervisor: "herdr-core", name: "pw-1", terminal: "t3" });
    expect(transport.calls[0]!.argv).toEqual([
      "hc",
      "run", "--bg", "--json", "--no-parent",
      "--name", "pw-1",
      "--cwd", "/srv/etch",
      "--label", "watchtower-lens=pw-1",
      "--", "bun", "run", "dev server",
    ]);
  });

  it("addresses an added machine with --on and keeps the qualified address", async () => {
    const transport = fakeTransport([{ match: "run --bg", result: { address: "mini/t7", state: "live" } }]);
    const supervisor = makeSupervisor(transport.exec, { on: "mini" });

    const started = await supervisor.start({ name: "pw-1", cwd: "/srv/etch", argv: ["bun", "test"] });

    expect(started.terminal).toBe("mini/t7");
    const argv = transport.calls[0]!.argv;
    expect(argv.slice(argv.indexOf("--on"), argv.indexOf("--on") + 2)).toEqual(["--on", "mini"]);
  });

  it("qualifies a bare address when the core answers one for --on", async () => {
    const transport = fakeTransport([{ match: "run --bg", result: { address: "t9", state: "live" } }]);
    const supervisor = makeSupervisor(transport.exec, { on: "mini" });
    const started = await supervisor.start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] });
    expect(started.terminal).toBe("mini/t9");
  });

  it("applies env with env(1), since run has no --env", async () => {
    const transport = fakeTransport([{ match: "run --bg", result: { address: "t3", state: "live" } }]);
    const supervisor = makeSupervisor(transport.exec);
    await supervisor.start({ name: "pw-1", cwd: "/srv/etch", argv: ["bun", "dev"], env: { PORT: "3000" } });

    const argv = transport.calls[0]!.argv;
    expect(argv.slice(argv.indexOf("--") + 1)).toEqual(["env", "PORT=3000", "bun", "dev"]);
  });

  it("rejects an empty argv before calling hc", async () => {
    const transport = fakeTransport([]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor.start({ name: "pw-1", cwd: "/", argv: [] }).catch((e: unknown) => e)) as HerdrCoreError;
    expect(error).toBeInstanceOf(HerdrCoreError);
    expect(error.kind).toBe("invalid_params");
    expect(transport.calls).toHaveLength(0);
  });

  it("treats a taken name as terminal: it means another live terminal owns it", async () => {
    const transport = fakeTransport([
      { match: "run --bg", error: { kind: "name_taken", message: "pw-1 is live" } },
    ]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.kind).toBe("name_taken");
    expect(error.retryable).toBe(false);
  });

  it("treats a spawn failure as terminal and keeps the core's hint", async () => {
    const transport = fakeTransport([
      { match: "run --bg", error: { kind: "spawn_failed", message: "cannot start", hint: "check the program name and cwd" } },
    ]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["nope"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(false);
    expect(error.hint).toBe("check the program name and cwd");
  });

  it("treats unavailable as retryable: the core is up, the machine is not", async () => {
    const transport = fakeTransport([{ match: "run --bg", error: { kind: "unavailable", message: "machine busy" } }]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(true);
  });

  it("treats needs_update as terminal: that machine needs a newer hc", async () => {
    const transport = fakeTransport([{ match: "run --bg", error: { kind: "needs_update", message: "generation 1" } }]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(false);
  });

  it("reads retryability from a transport-shaped message when the kind is unknown", async () => {
    const transport = fakeTransport([{ match: "run --bg", error: { kind: "io", message: "connection refused" } }]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(true);
  });

  it("treats an unrecognised error as terminal, not endlessly retryable", async () => {
    const transport = fakeTransport([{ match: "run --bg", error: { kind: "config", message: "bad config" } }]);
    const supervisor = makeSupervisor(transport.exec);
    const error = (await supervisor
      .start({ name: "pw-1", cwd: "/srv/etch", argv: ["true"] })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(false);
  });
});

describe("HerdrCoreSupervisor.status", () => {
  const terminal = (patch: Partial<Record<string, unknown>>) => ({
    address: "t3",
    name: "pw-1",
    state: "live",
    reason: null,
    exit_code: null,
    signal: null,
    status: null,
    ...patch,
  });

  it("reports running while the terminal is live", async () => {
    const transport = fakeTransport([{ match: "get t3", result: terminal({}) }]);
    expect(await makeSupervisor(transport.exec).status(coordinate)).toEqual({ state: "running", exitCode: null });
  });

  it("surfaces an agent that is blocked on a person, without inventing a state", async () => {
    const transport = fakeTransport([
      { match: "get t3", result: terminal({ status: { state: "blocked", kind: "permission", msg: "allow?" } }) },
    ]);
    const status = await makeSupervisor(transport.exec).status(coordinate);
    expect(status.state).toBe("running");
    expect(status.detail).toContain("blocked: permission");
  });

  it("reports starting while the holder is still spawning", async () => {
    const transport = fakeTransport([{ match: "get t3", result: terminal({ reason: "spawn_pending" }) }]);
    expect((await makeSupervisor(transport.exec).status(coordinate)).state).toBe("starting");
  });

  it("reports the exit code the old herdr adapter could only fake", async () => {
    const transport = fakeTransport([
      { match: "get t3", result: terminal({ state: "finished", reason: "exited", exit_code: 7 }) },
    ]);
    expect(await makeSupervisor(transport.exec).status(coordinate)).toEqual({ state: "exited", exitCode: 7 });
  });

  it("does not call a killed program an exit", async () => {
    const transport = fakeTransport([
      { match: "get t3", result: terminal({ state: "finished", reason: "killed", exit_code: null }) },
    ]);
    const status = await makeSupervisor(transport.exec).status(coordinate);
    expect(status).toMatchObject({ state: "exited", exitCode: null });
    expect(status.detail).toBe("killed");
  });

  it("says signal, not exit code, when a signal ended it", async () => {
    const transport = fakeTransport([
      { match: "get t3", result: terminal({ state: "finished", reason: "signaled", signal: 9 }) },
    ]);
    const status = await makeSupervisor(transport.exec).status(coordinate);
    expect(status).toMatchObject({ state: "exited", exitCode: null });
    expect(status.detail).toBe("signal 9");
  });

  it("reports lost when the machine shut down under it", async () => {
    const transport = fakeTransport([
      { match: "get mini/t3", result: terminal({ state: "finished", reason: "host_shutdown" }) },
    ]);
    const status = await makeSupervisor(transport.exec).status({ ...coordinate, terminal: "mini/t3" });
    expect(status.state).toBe("lost");
    expect(status.detail).toContain("shut down");
  });

  it("does not claim an exit for a reason it does not know", async () => {
    const transport = fakeTransport([
      { match: "get t3", result: terminal({ state: "finished", reason: "something_new" }) },
    ]);
    const status = await makeSupervisor(transport.exec).status(coordinate);
    expect(status.state).toBe("lost");
    expect(status.detail).toContain("something_new");
  });

  it("reports lost for a terminal that is gone from this core's own machine", async () => {
    const transport = fakeTransport([{ match: "get t3", error: { kind: "not_found", message: "no terminal" } }]);
    const status = await makeSupervisor(transport.exec).status(coordinate);
    expect(status.state).toBe("lost");
    expect(status.detail).toContain("not found");
  });

  it("throws retryable instead of lost when the machine it lives on is offline", async () => {
    const transport = fakeTransport([
      { match: "get mini/t3", error: { kind: "not_found", message: "no terminal" } },
      { match: "machine list", result: { machines: [{ name: "mini", state: "unreachable" }] } },
    ]);
    const error = (await makeSupervisor(transport.exec)
      .status({ ...coordinate, terminal: "mini/t3" })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error).toBeInstanceOf(HerdrCoreError);
    expect(error.kind).toBe("machine_not_connected");
    expect(error.retryable).toBe(true);
  });

  it("still reports lost when the machine is connected and the terminal is genuinely gone", async () => {
    const transport = fakeTransport([
      { match: "get mini/t3", error: { kind: "not_found", message: "no terminal" } },
      { match: "machine list", result: { machines: [{ name: "mini", state: "connected" }] } },
    ]);
    const status = await makeSupervisor(transport.exec).status({ ...coordinate, terminal: "mini/t3" });
    expect(status.state).toBe("lost");
  });

  it("parks a machine that was never added to the core", async () => {
    const transport = fakeTransport([
      { match: "get mini/t3", error: { kind: "not_found", message: "no terminal" } },
      { match: "machine list", result: { machines: [] } },
    ]);
    const error = (await makeSupervisor(transport.exec)
      .status({ ...coordinate, terminal: "mini/t3" })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.kind).toBe("machine_unknown");
    expect(error.retryable).toBe(false);
    expect(error.hint).toContain("hc machine add");
  });

  it("sends the operator to log in rather than retrying forever", async () => {
    const transport = fakeTransport([
      { match: "get mini/t3", error: { kind: "not_found", message: "no terminal" } },
      { match: "machine list", result: { machines: [{ name: "mini", state: "needs_login" }] } },
    ]);
    const error = (await makeSupervisor(transport.exec)
      .status({ ...coordinate, terminal: "mini/t3" })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.kind).toBe("needs_login");
    expect(error.retryable).toBe(false);
  });

  it("returns lost for a coordinate that never got a terminal", async () => {
    const transport = fakeTransport([]);
    const status = await makeSupervisor(transport.exec).status({ supervisor: "herdr-core", name: "pw-1" });
    expect(status.state).toBe("lost");
    expect(transport.calls).toHaveLength(0);
  });
});

describe("HerdrCoreSupervisor.logs and stop", () => {
  it("returns the screen and history the core read", async () => {
    const transport = fakeTransport([{ match: "read t3", result: { text: "hello\nworld", complete: true, how: "history" } }]);
    expect(await makeSupervisor(transport.exec).logs(coordinate, { tail: 50 })).toBe("hello\nworld");
    expect(transport.calls[0]!.argv).toEqual(["hc", "read", "t3", "--json", "--lines", "50"]);
  });

  it("returns empty logs for a terminal that was removed, not an error", async () => {
    const transport = fakeTransport([{ match: "read t3", error: { kind: "not_found", message: "gone" } }]);
    expect(await makeSupervisor(transport.exec).logs(coordinate)).toBe("");
  });

  it("refuses to report a sleeping machine as having said nothing", async () => {
    const transport = fakeTransport([
      { match: "read mini/t3", error: { kind: "not_found", message: "gone" } },
      { match: "machine list", result: { machines: [{ name: "mini", state: "unreachable" }] } },
    ]);
    const error = (await makeSupervisor(transport.exec)
      .logs({ ...coordinate, terminal: "mini/t3" })
      .catch((e: unknown) => e)) as HerdrCoreError;
    expect(error.retryable).toBe(true);
  });

  it("kills to stop, and leaves the finished terminal as evidence", async () => {
    const transport = fakeTransport([
      { match: "kill t3", result: { address: "t3", state: "finished", reason: "killed" } },
    ]);
    await makeSupervisor(transport.exec).stop(coordinate);
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.argv).toEqual(["hc", "kill", "t3", "--json"]);
  });

  it("treats an already-removed terminal as stopped", async () => {
    const transport = fakeTransport([{ match: "kill t3", error: { kind: "not_found", message: "gone" } }]);
    await makeSupervisor(transport.exec).stop(coordinate);
  });

  it("gives a human the attach command for the address it stored", () => {
    const transport = fakeTransport([]);
    expect(makeSupervisor(transport.exec).attachHint(coordinate)).toBe("hc attach t3");
    expect(makeSupervisor(transport.exec).attachHint({ supervisor: "herdr-core", name: "x" })).toBe("hc ls");
  });
});

describe("terminalName", () => {
  it("maps our ids into hc's 1-32 [a-z0-9_-] space", () => {
    expect(terminalName("pw-01J8Y2")).toBe("pw-01j8y2");
    expect(terminalName("pw_run:1/a")).toBe("pw_run-1-a");
    expect(terminalName("--leading--")).toBe("leading");
    expect(terminalName("x".repeat(40))).toHaveLength(32);
  });

  it("keeps a name from looking like a terminal address", () => {
    expect(terminalName("t7")).toBe("pw-t7");
    expect(terminalName("T7")).toBe("pw-t7");
  });

  it("never returns an empty name", () => {
    expect(terminalName("!!!")).toBe("pw-run");
  });
});
