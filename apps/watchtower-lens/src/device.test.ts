import { describe, expect, it } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine } from "../contract";
import { LocalTransport, isTransportFailure } from "./device";

const machine: Machine = {
  id: "vps",
  label: "vps",
  target: "host.example",
  tags: ["linux"],
  supervisor: "tmux",
};

function local() {
  return new LocalTransport(machine);
}

describe("LocalTransport", () => {
  it("runs argv without a shell and keeps the exit code, stdout and stderr apart", async () => {
    const result = await local().exec(["sh", "-c", "printf out; printf err >&2; exit 3"]);
    expect(result).toEqual({ code: 3, stdout: "out", stderr: "err" });
  });

  it("passes cwd and env, because that is what Device.exec promises", async () => {
    // The directory has to be one that really is where it says it is. macOS
    // `/tmp` is a symlink to `/private/tmp` and its TMPDIR lives under `/var`,
    // and sh re-derives PWD physically, so asserting a symlinked path passes on
    // Linux CI and fails on a laptop. What is promised here is that cwd and env
    // reach the child, not that PWD comes back byte for byte.
    const dir = await mkdtemp(join(tmpdir(), "lens-cwd-"));
    try {
      const result = await local().exec(["sh", "-c", 'printf "%s|%s" "$PWD" "$PI_PROBE"'], {
        cwd: dir,
        env: { PI_PROBE: "yes" },
      });
      expect(result.stdout).toBe(`${realpathSync(dir)}|yes`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns 127 instead of throwing when the program does not exist", async () => {
    // Callers already distinguish "the command failed" from "the transport
    // failed"; a spawn error is the former, and an exception here would look
    // like the latter to every caller that catches.
    const result = await local().exec(["/nonexistent/pw-binary"]);
    expect(result.code).toBe(127);
    expect(result.stderr).toContain("pw-binary");
    expect(isTransportFailure(result)).toBe(false);
  });

  it("does not pretend an empty argv is a command", async () => {
    expect((await local().exec([])).code).toBe(127);
  });
});
